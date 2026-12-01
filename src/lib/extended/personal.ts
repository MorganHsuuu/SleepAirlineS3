import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import { CITIES } from '../../data/cities';
import { openAiApiKey } from '../ai/openai-env';
import { loadPreviousArrivalStory } from '../flight/arrival-story';
import { TERMINAL_001_ROSTER } from '../flight/tracking';
import { getNotionClient, isNotionConfigured, readFirstFileUrl } from '../notion/client';
import { getArchivedLandingScenery } from '../notion/landscape-images';
import { parseFlight } from '../notion/flights';
import { attachFileUploadToProperty, uploadImageToNotion } from '../notion/notion-file-upload';
import { findPassenger } from '../pairing/notion-store';
import { type Message, type Station } from './model';
import { generateMoment, generatePicture, localClock, replayPlaceName } from './prompts';
import { demoChat } from './demo-chat';
import { getReplayLogEntry, readReplayLog, replayLogId, replayPictureProperty, writeReplayLog, type ReplayLogEntry } from './replay-log';

const router = Router();
const cookieName = 'sa_extended_personal';
const cookieAge = 7 * 86400_000;
const blockLabel = 'Sleep Airline Extended';
const noteLabel = 'Sleep Airline · Extended 降落筆記\n';
const photoLabel = 'Sleep Airline Extended photo: ';
const blockVersion = '2025-09-03';

type Identity = { passengerId: string; alias: string };
type TextPart = { plain_text?: string; text?: { content?: string } };
type Props = Record<string, { type?: string; rich_text?: TextPart[] }>;
type Landing = NonNullable<Awaited<ReturnType<typeof getLanding>>>;
const journeyPageSize = 6;
type Entry = { key: string; messages: Message[] };

function hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
function signingKey() { return process.env.EXTENDED_SESSION_SECRET || process.env.PAIRING_SIGNING_SECRET || ''; }
function signature(value: string) { return createHmac('sha256', signingKey()).update('sa-extended-personal/v1:').update(value).digest('hex'); }
function equal(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
function isReady() { return isNotionConfigured() && Boolean(process.env.NOTION_DASHBOARD_DB_ID) && signingKey().length >= 32; }
function validId(id: unknown): id is string { return typeof id === 'string' && /^PAX-[A-Z0-9]{8,36}$/i.test(id); }
function verifiedIdentity(req: Request): Identity | null {
  const raw = (req.get('cookie') || '').split(/;\s*/).find((p) => p.startsWith(cookieName + '='))?.slice(cookieName.length+1) || '';
  const [payload, mac, extra] = raw.slice(0, 1024).split('.');
  if (!isReady() || !payload || !mac || extra || !equal(signature(payload),mac)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
    if (validId(data.passengerId) && typeof data.alias==='string' && Number.isFinite(data.exp) && data.exp > Date.now()) {
      return { passengerId: data.passengerId, alias: data.alias };
    }
  } catch { /* malformed session */ }
  return null;
}
async function login(passengerId: string, code: string): Promise<Identity | null> {
  const digest = hash(code);
  try {
    const list: Array<Identity & { codeHash: string }> = JSON.parse(process.env.EXTENDED_MEMBERS_JSON || '[]');
    const invite = list.find((x) => x?.passengerId===passengerId && typeof x.codeHash==='string' && equal(x.codeHash,digest));
    if (invite) return { passengerId, alias: String(invite.alias || '').trim().slice(0,40) };
  } catch { /* pairing is still available */ }
  if (!process.env.NOTION_PAIRING_DB_ID || !process.env.NOTION_PARENT_PAGE_ID) return null;
  const passenger = await findPassenger(passengerId);
  return passenger && equal(passenger.recoveryHash,digest) ? { passengerId,alias:passenger.displayName } : null;
}

const plain = (values?: TextPart[]) => (values || []).map((p) => p.plain_text ?? p.text?.content ?? '').join('');
const rich = (text: string) => (text.match(/[\s\S]{1,900}/gu) || []).map((content) => ({ type:'text' as const, text:{content} }));
const clean = (text: unknown, max: number) => typeof text==='string' ? Array.from(text.trim()).slice(0,max).join('') : '';

async function getLanding(user: Identity) {
  const notion = getNotionClient();
  const result = await notion.databases.query({
    database_id: process.env.NOTION_DASHBOARD_DB_ID!,
    filter:{and:[
      {property:'Passenger ID',rich_text:{equals:user.passengerId}},
      {property:'Status',select:{equals:'landed'}},
    ]},
    sorts:[{property:'Landing Time',direction:'descending'}],
    page_size:1,
  });
  const journey = ownJourney(result.results[0],user);
  return journey?.station ? { ...journey,station:journey.station } : null;
}

function ownJourney(value: unknown, user: Identity) {
  const record = value as { properties?: Props } | undefined;
  if (!record?.properties) return null;
  const f = parseFlight(record as unknown as Record<string,unknown>);
  const arrived=Date.parse(f.landingTime || '');
  if(f.passengerId!==user.passengerId || f.status!=='landed' || !f.flightId || !f.notionId || !Number.isFinite(arrived)) return null;
  const lat=f.arrivalLatitude, lon=f.arrivalLongitude;
  const hasCoords=lat!=null && lon!=null && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat)<=90 && Math.abs(lon)<=180;
  const match=hasCoords && CITIES.find((c) => Math.abs(c.latitude-lat)<.025 && Math.abs(c.longitude-lon)<.025);
  const [city,country='']=(f.arrivalLocation || '').split(/[,，]/).map((part) => part.trim());
  const label={
    name:(match && match.displayName.split(',')[0]) || city || '降落紀錄',
    country:(match && match.displayName.split(',').at(1)?.trim()) || country,
    timezone:(match && match.timezone) || null,
    arrived,
  };
  const station: Station|null=hasCoords ? {
    id:signature(f.flightId).slice(0,24), owner:'you', member:'平行的自己',
    ...label, lat, lon, origin:[f.departureLongitude,f.departureLatitude],
  } : null;
  return {flight:f, station, label, legacyNote:plain(record.properties['Immigration Note']?.rich_text),
    image:readFirstFileUrl(record.properties,'Files & media')};
}

function journeyReference(user: Identity, page: string) {
  return page+'.'+signature('journey:'+user.passengerId+':'+page).slice(0,32);
}
function photoSource(url: string | undefined) {
  if(!url) return undefined;
  try { return new URL(url).protocol==='https:' ? url : undefined; } catch { return undefined; }
}
function journeyCard(journey: NonNullable<ReturnType<typeof ownJourney>>,user: Identity) {
  const reference=journeyReference(user,journey.flight.notionId);
  return {
    ...journey.label,reference,stationId:journey.station?.id || null,
    photo:photoSource(journey.image) || '/api/extended/personal/landing-photo?ref='+encodeURIComponent(reference),
  };
}

async function resolveJourney(user: Identity, reference: unknown) {
  if(typeof reference!=='string' || !/^[a-zA-Z0-9-]{1,80}\.[a-f0-9]{32}$/.test(reference)) return null;
  const page=reference.split('.')[0];
  if(!equal(reference,journeyReference(user,page))) return null;
  const record=await getNotionClient().pages.retrieve({page_id:page});
  return ownJourney(record,user);
}

async function notesAndHistory(pageId: string, legacyNote = '') {
  const entries = new Map<string, Entry>();
  const photos = new Map<string,string>();
  let noteId: string | undefined;
  let note = legacyNote;
  let cursor: string | undefined;
  do {
    const page = await getNotionClient().blocks.children.list({ block_id:pageId, page_size:100, start_cursor:cursor });
    for (const block of page.results) {
      if ('quote' in block) {
        const text = plain(block.quote.rich_text);
        if (text.startsWith(noteLabel)) { noteId=block.id;note=text.slice(noteLabel.length); }
      }
      if ('code' in block && plain(block.code.caption)===blockLabel) {
        try {
          const entry = JSON.parse(plain(block.code.rich_text)) as Entry;
          if (typeof entry.key==='string' && Array.isArray(entry.messages) && !entries.has(entry.key)) entries.set(entry.key,entry);
        } catch { /* a manually edited block is not a turn */ }
      }
      if ('image' in block && block.image.type==='file') {
        const label=plain(block.image.caption);
        if (label.startsWith(photoLabel)) photos.set(label.slice(photoLabel.length),block.image.file.url);
      }
    }
    cursor = page.next_cursor || undefined;
  } while (cursor);
  return { entries, photos, note, noteId, messages:[...entries.values()].flatMap((ent) => ent.messages) };
}
function history(landing: Landing) {
  return notesAndHistory(landing.flight.notionId,landing.legacyNote);
}

async function previousNote(landing: Landing): Promise<string | undefined> {
  const {flight}=landing;
  const previous=await getNotionClient().databases.query({
    database_id:process.env.NOTION_DASHBOARD_DB_ID!,
    page_size:4,
    sorts:[{property:'Landing Time',direction:'descending'}],
    filter:{and:[
      {property:'Passenger ID',rich_text:{equals:flight.passengerId}},
      {property:'Status',select:{equals:'landed'}},
      {property:'Landing Time',date:{before:flight.takeoffTime}},
    ]},
  });
  for(const page of previous.results) {
    if (!('properties' in page)) continue;
    const props=page.properties as Props;
    if(plain(props['Passenger ID']?.rich_text)!==flight.passengerId || page.id===flight.notionId) continue;
    const saved=await notesAndHistory(page.id,plain(props['Immigration Note']?.rich_text));
    if(saved.note.trim()) return clean(saved.note,850);
  }
  return (await loadPreviousArrivalStory(flight))?.text;
}

function publicHistory(data: Awaited<ReturnType<typeof history>>) {
  return data.messages.slice(-60).map(({ id,kind,text,created,scene,noteMessage }) => ({
    id,kind,text,created,noteMessage,photo:data.photos.get(id),sceneAvailable:Boolean(scene),
  }));
}

async function appendTurn(landing: Landing, entry: Entry) {
  await getNotionClient().blocks.children.append({block_id:landing.flight.notionId,children:[{
    object:'block',type:'code',code:{language:'plain text',caption:rich(blockLabel),rich_text:rich(JSON.stringify(entry))},
  }]});
}

router.use((req,res,next) => {
  res.set('Cache-Control','private, no-store');
  if (req.method==='POST' && !req.is('application/json')) return res.status(415).json({error:'此操作需要 JSON。'});
  return next();
});

router.get('/status',(req,res) => res.json({ available:isReady(), authenticated:Boolean(verifiedIdentity(req)), ai:Boolean(openAiApiKey()) }));
router.post('/session',async (req,res) => {
  if (!isReady()) return res.status(503).json({error:'這個環境還沒連接 V3，你可以先試玩示範。'});
  const {passenger,code}=req.body || {};
  if (!validId(passenger) || typeof code!=='string' || code.trim().length<24 || code.length>128) {
    return res.status(401).json({error:'旅客編號或登入碼不符。'});
  }
  try {
    const user=await login(passenger.trim().toUpperCase(),code.trim());
    if (!user) return res.status(401).json({error:'旅客編號或登入碼不符。'});
    const payload=Buffer.from(JSON.stringify({...user,exp:Date.now()+cookieAge})).toString('base64url');
    res.cookie(cookieName,payload+'.'+signature(payload),{path:'/api/extended/personal',httpOnly:true,sameSite:'strict',secure:Boolean(process.env.VERCEL),maxAge:cookieAge});
    return res.json({ok:true});
  } catch { return res.status(503).json({error:'暫時無法連接旅程，請稍後再試。'}); }
});
router.post('/demo-chat',demoChat);
router.post('/logout',(_req,res) => res.clearCookie(cookieName,{path:'/api/extended/personal'}).json({ok:true}));
router.use((req,res,next) => {
  const user=verifiedIdentity(req);
  if(!user) return res.status(401).json({error:'請先連接你的旅程。'});
  res.locals.user=user;
  return next();
});

router.get('/state',async (_req,res) => {
  try {
    const landing=await getLanding(res.locals.user);
    if (!landing) return res.json({station:null,note:'',canNote:false,ai:Boolean(openAiApiKey()),messages:[]});
    const data=await history(landing);
    return res.json({station:landing.station,note:data.note,canNote:true,ai:Boolean(openAiApiKey()),messages:publicHistory(data)});
  } catch { return res.status(502).json({error:'暫時讀不到你的旅程，請稍後再試。'}); }
});

router.get('/journeys',async (req,res) => {
  const user=res.locals.user as Identity;
  const cursor=req.query.cursor;
  if (cursor!==undefined && (typeof cursor!=='string' || !/^[a-zA-Z0-9-]{1,100}$/.test(cursor))) {
    return res.status(400).json({error:'讀取日期的連結已失效。'});
  }
  try {
    const result=await getNotionClient().databases.query({
      database_id:process.env.NOTION_DASHBOARD_DB_ID!,
      ...(cursor ? { start_cursor:cursor } : {}),
      filter:{and:[
        {property:'Passenger ID',rich_text:{equals:user.passengerId}},
        {property:'Status',select:{equals:'landed'}},
        {property:'Landing Time',date:{is_not_empty:true}},
      ]},
      sorts:[{property:'Landing Time',direction:'descending'}],
      page_size:journeyPageSize,
    });
    const items=result.results.flatMap((page)=>{
      const journey=ownJourney(page,user);
      return journey?[journeyCard(journey,user)]:[];
    });
    return res.json({items,next:result.next_cursor || null});
  } catch { return res.status(502).json({error:'暫時讀不到過去的航班，請稍後再試。'}); }
});

router.get('/journey',async (req,res) => {
  try {
    const user=res.locals.user as Identity;
    const journey=await resolveJourney(user,req.query.ref);
    if(!journey) return res.status(404).json({error:'找不到這趟旅程。'});
    const data=await notesAndHistory(journey.flight.notionId,journey.legacyNote);
    return res.json({
      item:journeyCard(journey,user),station:journey.station, note:data.note,messages:publicHistory(data),
    });
  } catch { return res.status(502).json({error:'暫時無法打開這趟旅程。'}); }
});

router.get('/landing-photo',async (req,res) => {
  try {
    const user=res.locals.user as Identity;
    const journey=await resolveJourney(user,req.query.ref);
    if(!journey) return res.sendStatus(404);
    const attached=photoSource(journey.image);
    if(attached) return res.redirect(attached);
    const image=await getArchivedLandingScenery(journey.flight.flightId);
    if(!image || image.flightId!==journey.flight.flightId || (image.passengerId && image.passengerId!==user.passengerId)) return res.sendStatus(404);
    const url=photoSource(image.imageUrl);
    if(url) return res.redirect(url);
    const data=/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image.imageUrl || '');
    if(data && data[2].length<=6_000_000) return res.type(data[1]).send(Buffer.from(data[2],'base64'));
    return res.sendStatus(404);
  } catch { return res.sendStatus(502); }
});

router.post('/note',async (req,res) => {
  const note=clean(req.body?.note,1200);
  if (typeof req.body?.note!=='string') return res.status(400).json({error:'請輸入筆記。'});
  try {
    const landing=await getLanding(res.locals.user);
    if (!landing || landing.station.id!==req.body.station) return res.status(409).json({error:'降落紀錄更新了，請重新整理。'});
    const saved=await history(landing);
    if (typeof req.body.previous!=='string' || (req.body.previous!==saved.note && note!==saved.note)) {
      return res.status(409).json({error:'筆記已在別處更新，請重新載入後再儲存。'});
    }
    // Keep the new diary under its own flight page. The legacy tracking feed exposes
    // the Immigration Note field, so a private Extended note must use a separate block.
    if(note!==saved.note) {
      const quote={rich_text:rich(noteLabel+note)};
      const client=getNotionClient();
      if(saved.noteId) await client.blocks.update({block_id:saved.noteId,quote});
      else await client.blocks.children.append({block_id:landing.flight.notionId,children:[{object:'block',type:'quote',quote}]});
    }
    return res.json({note,saved:true,ai:Boolean(openAiApiKey())});
  } catch { return res.status(503).json({error:'筆記沒能儲存，請再試一次。'}); }
});

router.post('/turn',async (req,res) => {
  const { action,key,station }=req.body || {};
  if (!['greeting','chat','note'].includes(action) || typeof key!=='string' || !/^[a-f0-9-]{36}$/.test(key)) {
    return res.status(400).json({error:'無法辨識這則訊息。'});
  }
  const text=clean(req.body?.text,400);
  if (action==='chat'&&!text) return res.status(400).json({error:'請先寫下訊息。'});
  try {
    const landing=await getLanding(res.locals.user);
    if (!landing || landing.station.id!==station) return res.status(409).json({error:'降落紀錄更新了，請重新整理。'});
    const data=await history(landing);
    const entryKey=action==='greeting'?'greeting':action==='note'?'note-'+hash(data.note):key;
    if(data.entries.has(entryKey) || (action==='greeting' && data.messages.length)) return res.json({messages:publicHistory(data)});
    if(action==='note' && !data.note) return res.json({messages:publicHistory(data)});
    if(data.messages.filter((m) => m.kind==='ai' && Date.now()-m.created<60_000).length>=5) {
      return res.status(429).json({error:'訊息送得有點快，請稍後再試。'});
    }
    if (!openAiApiKey()) return res.status(503).json({error:'現在無法連接 AI。'});
    const author=(kind:Message['kind'], body:string):Message=>({
      id:key+'-'+kind,kind,text:body,created:Date.now(),member:kind==='ai'?'平行的自己':'你',
      channel:'you',owner:'you',station,
    });
    const source=action==='chat'?author('human',text):action==='note'?{ ...author('human','我剛寫好這次的降落筆記。'), noteMessage:true }:undefined;
    const previous=data.note ? undefined : await previousNote(landing).catch(()=>undefined);
    const output=await generateMoment({
      station:landing.station,kind:action,channel:'you',history:data.messages,source,
      currentLandingNote:clean(data.note,850)||undefined,previousLandingNote:previous,
    });
    const reply={...author('ai',output.text),scene:output.scene,replyTo:source?.id};
    const entry={ key:entryKey,messages:source?[source,reply]:[reply] };
    await appendTurn(landing,entry);
    data.messages.push(...entry.messages);
    return res.json({messages:publicHistory(data)});
  } catch (err) {
    console.warn('[extended/personal] turn failed', (err as {status?:number}).status || 'local');
    return res.status(503).json({error:'這則回覆沒能送達，請再試一次。'});
  }
});

router.post('/photo',async (req,res) => {
  if (!openAiApiKey()) return res.status(503).json({error:'現在無法生成照片。'});
  try {
    const landing=await getLanding(res.locals.user);
    if (!landing || landing.station.id!==req.body?.station) return res.status(409).json({error:'降落紀錄更新了，請重新整理。'});
    const data=await history(landing);
    const moment=data.messages.find((m) => m.kind==='ai' && m.scene && m.id===req.body?.id);
    if (!moment) return res.status(404).json({error:'找不到可生成照片的訊息。'});
    if (data.photos.has(moment.id)) return res.json({messages:publicHistory(data)});
    if(data.photos.size>=4) return res.status(429).json({error:'這段旅程已保存四張照片。'});
    const jpg=await generatePicture(landing.station,moment);
    const upload=await uploadImageToNotion(Buffer.from(jpg,'base64'),'extended-'+moment.id+'.jpg','image/jpeg');
    const response=await fetch(`https://api.notion.com/v1/blocks/${landing.flight.notionId}/children`,{
      method:'PATCH',headers:{Authorization:`Bearer ${process.env.NOTION_API_KEY}`,'Notion-Version':blockVersion,'Content-Type':'application/json'},
      body:JSON.stringify({children:[{object:'block',type:'image',image:{type:'file_upload',file_upload:{id:upload},caption:rich(photoLabel+moment.id)}}]}),
    });
    if(!response.ok) throw new Error('Notion photo attachment failed');
    return res.json({messages:publicHistory(await history(landing))});
  } catch { return res.status(503).json({error:'照片沒能儲存，請稍後再試。'}); }
});
export default router;

// This route is enabled only on a dedicated Vercel deployment whose generated URL requires Vercel Authentication.
export const replayExtendedRoutes = Router();

replayExtendedRoutes.use((req,res,next) => {
  res.set({ 'Cache-Control':'private, no-store', 'Referrer-Policy':'no-referrer', 'X-Robots-Tag':'noindex, nofollow' });
  const deploymentHost=process.env.VERCEL_URL;
  if (process.env.P4_REPLAY_PREVIEW!=='1' || !deploymentHost?.endsWith('.vercel.app') || req.get('host')!==deploymentHost) {
    return res.status(404).json({error:'這個網址沒有開放 P4 回放。'});
  }
  if (req.method==='POST' && (req.get('origin')!==`https://${deploymentHost}` || !req.is('application/json'))) {
    return res.status(403).json({error:'請從這個回放頁面送出訊息。'});
  }
  const participant=TERMINAL_001_ROSTER.find(row=>row.name==='P4');
  if (!participant || !isReady()) return res.status(503).json({error:'暫時無法連接 Notion 航班。'});
  if (!replayLogId()) return res.status(503).json({error:'這個部署尚未連接 Notion 試聊紀錄。'});
  res.locals.replayUser={passengerId:participant.passengerId,alias:'P4'} satisfies Identity;
  return next();
});

async function replayLandings(user: Identity) {
  const journeys: Array<NonNullable<ReturnType<typeof ownJourney>>>=[];
  let cursor: string|undefined;
  do {
    const page=await getNotionClient().databases.query({
      database_id:process.env.NOTION_DASHBOARD_DB_ID!, start_cursor:cursor, page_size:100,
      filter:{and:[
        {property:'Passenger ID',rich_text:{equals:user.passengerId}},
        {property:'Status',select:{equals:'landed'}},
        {property:'Landing Time',date:{is_not_empty:true}},
      ]},
      sorts:[{property:'Landing Time',direction:'descending'}],
    });
    for (const row of page.results) {
      const journey=ownJourney(row,user);
      if (journey) journeys.push(journey);
    }
    cursor=page.next_cursor||undefined;
  } while (cursor);
  return journeys;
}

function replayMapItem(journey: NonNullable<ReturnType<typeof ownJourney>>, user: Identity) {
  const {flight,station,label}=journey;
  const id=journeyReference(user,flight.notionId);
  return {...label,id,place:replayPlaceName(label.name,label.country,label.timezone),lat:station?.lat,lon:station?.lon,origin:station?.origin,
    photo:'/api/extended/replay/photo?ref='+encodeURIComponent(id),
  };
}

replayExtendedRoutes.get('/flights',async (_req,res) => {
  const user=res.locals.replayUser as Identity;
  try {
    const journeys=await replayLandings(user);
    return res.json({items:journeys.map(journey=>replayMapItem(journey,user)),ai:Boolean(openAiApiKey()),serverTime:Date.now()});
  } catch { return res.status(502).json({error:'暫時讀不到 P4 的航班。'}); }
});

function replayPhotoUrl(value: string|undefined) {
  if (!value) return null;
  try {
    const url=new URL(value);
    return url.protocol==='https:' && !url.username && !url.password &&
      /(^|\.)(notion\.so|notionusercontent\.com|amazonaws\.com|blob\.core\.windows\.net)$/i.test(url.hostname) ? url : null;
  } catch { return null; }
}

async function downloadReplayPhoto(image: URL) {
  const limit=4_000_000;
  const result=await fetch(image,{redirect:'error',signal:AbortSignal.timeout(10_000)});
  const mime=result.headers.get('content-type')?.split(';')[0];
  if (!result.ok || !result.body || !mime || !['image/jpeg','image/png','image/webp'].includes(mime) ||
      Number(result.headers.get('content-length'))>limit) {
    await result.body?.cancel();
    return null;
  }
  const reader=result.body.getReader();
  const chunks: Buffer[]=[];
  let size=0;
  for (;;) {
    const {value,done}=await reader.read();
    if (done) break;
    size+=value.byteLength;
    if (size>limit) { await reader.cancel();return null; }
    chunks.push(Buffer.from(value));
  }
  return { mime,bytes:Buffer.concat(chunks,size) };
}

replayExtendedRoutes.get('/photo',async (req,res) => {
  const user=res.locals.replayUser as Identity;
  try {
    const journey=await resolveJourney(user,req.query.ref);
    if (!journey) return res.sendStatus(404);
    let image=replayPhotoUrl(journey.image);
    if (!image) {
      const archived=await getArchivedLandingScenery(journey.flight.flightId).catch(()=>null);
      if (archived?.flightId===journey.flight.flightId && (!archived.passengerId || archived.passengerId===user.passengerId)) {
        image=replayPhotoUrl(archived.imageUrl);
      }
    }
    if (!image) return res.sendStatus(404);
    const photo=await downloadReplayPhoto(image);
    return photo ? res.set('X-Content-Type-Options','nosniff').type(photo.mime).send(photo.bytes) : res.sendStatus(404);
  } catch { return res.sendStatus(502); }
});

async function earlierReplayNote(landing: Landing) {
  let cursor: string|undefined;
  do {
    const page=await getNotionClient().databases.query({
      database_id:process.env.NOTION_DASHBOARD_DB_ID!,start_cursor:cursor,page_size:20,
      sorts:[{property:'Landing Time',direction:'descending'}],
      filter:{and:[
        {property:'Passenger ID',rich_text:{equals:landing.flight.passengerId}},
        {property:'Status',select:{equals:'landed'}},
        {property:'Landing Time',date:{before:new Date(landing.label.arrived).toISOString()}},
      ]},
    });
    for (const row of page.results) {
      if (!('properties' in row)) continue;
      const flight=parseFlight(row as unknown as Record<string,unknown>);
      if (flight.passengerId!==landing.flight.passengerId || flight.notionId===landing.flight.notionId) continue;
      const data=await notesAndHistory(row.id,plain((row.properties as Props)['Immigration Note']?.rich_text));
      if (data.note.trim()) return {text:data.note,arrived:Date.parse(flight.landingTime||'')};
    }
    cursor=page.next_cursor||undefined;
  } while(cursor);
}

function privateNoteContext(value: string) {
  return clean(value,850).replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\bPAX-[a-z0-9]+\b|(?:\+886[-\s]?)?09\d{2}[-\s]?\d{3}[-\s]?\d{3}\b/gi,'〔已省略〕');
}

const replayFlightKey = (pageId: string) => hash('p4-replay:'+pageId);
const pendingReplayTurns = new Map<string,Promise<ReplayLogEntry>>();
const pendingReplayPictures = new Map<string,Promise<Buffer>>();

function replayTurnData(entry: ReplayLogEntry, flight?: string) {
  return {
    recordId:entry.id, message:entry.message, text:entry.reply, created:entry.created, proactive:entry.proactive,
    pictureRequested:entry.wantsPicture, pictureAvailable:Boolean(entry.scene && flight),
    place:entry.place,flight,
    ...(entry.picture ? {picture:'/api/extended/replay/saved-picture?'+new URLSearchParams({id:entry.id})} : {}),
  };
}

replayExtendedRoutes.get('/history',async (_req,res) => {
  try {
    const user=res.locals.replayUser as Identity;
    const [entries,journeys]=await Promise.all([readReplayLog(),replayLandings(user)]);
    const refs=new Map(journeys.map(({flight})=>[replayFlightKey(flight.notionId),journeyReference(user,flight.notionId)]));
    return res.json({entries:entries.map(entry=>replayTurnData(entry,refs.get(entry.flight)))});
  } catch { return res.status(502).json({error:'暫時讀不到 Notion 的試聊紀錄。'}); }
});

replayExtendedRoutes.get('/saved-picture',async (req,res) => {
  try {
    const entry=await getReplayLogEntry(req.query.id);
    const url=replayPhotoUrl(entry?.picture);
    const photo=url ? await downloadReplayPhoto(url) : null;
    return photo ? res.set('X-Content-Type-Options','nosniff').type(photo.mime).send(photo.bytes) : res.sendStatus(404);
  } catch { return res.sendStatus(502); }
});

function requestsReplayPicture(text: string) {
  const wants=/(?:拍|傳|发|發|分享|生成|生|給我|看看|想看).{0,12}(?:照片|相片|图片|圖片|張圖|張照)|拍照|傳圖|發圖|生圖/u;
  const declines=/(?:不要|不用|不必|先別|別|不想).{0,8}(?:拍|傳|发|發|分享|生成|生|給我|看).{0,12}(?:照|圖|图|片)/u;
  return wants.test(text) && !declines.test(text);
}

replayExtendedRoutes.post('/chat',async (req,res) => {
  const update=req.body?.mode==='update';
  const text=clean(req.body?.message,400);
  const {key}=req.body || {};
  if (!text && !update) return res.status(400).json({error:'請先寫一句訊息。'});
  if (typeof key!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)) {
    return res.status(400).json({error:'這則訊息的識別碼錯誤，請重新載入試聊。'});
  }
  if (!openAiApiKey()) return res.status(503).json({error:'這個部署沒有啟用 AI。'});
  try {
    const user=res.locals.replayUser as Identity;
    const landing=await getLanding(user);
    if (!landing) return res.status(404).json({error:'目前沒有可聊天的降落地點。'});
    if (update && !localClock(landing.station.timezone,Date.now())) {
      return res.status(409).json({error:'這一站的當地時間尚未確認。'});
    }
    const flightKey=replayFlightKey(landing.flight.notionId);
    const lock=key;
    let pending=pendingReplayTurns.get(lock);
    if (!pending) {
      const pictureRequested=update ? req.body?.includePicture===true : requestsReplayPicture(text);
      pending=saveReplayTurn(landing,flightKey,key,text,update,pictureRequested);
      pendingReplayTurns.set(lock,pending);
    }
    try {
      const entry=await pending;
      const current=replayMapItem(landing,user);
      let ref: string|undefined=current.id;
      if (entry.flight!==flightKey) {
        const original=(await replayLandings(user)).find(({flight})=>replayFlightKey(flight.notionId)===entry.flight);
        ref=original && journeyReference(user,original.flight.notionId);
      }
      return res.json({...replayTurnData(entry,ref),current,serverTime:Date.now()});
    }
    finally { if (pendingReplayTurns.get(lock)===pending) pendingReplayTurns.delete(lock); }
  } catch { return res.status(502).json({error:update?'暫時沒有存下新的旅程近況。':'這則訊息未能完成並存入 Notion，請重試。'}); }
});

async function saveReplayTurn(landing: Landing, flightKey: string, key: string, text: string, update: boolean, pictureRequested: boolean) {
  const [saved]=await readReplayLog(1,key);
  if (saved) return saved;
  const [entries,landingData]=await Promise.all([readReplayLog(8),history(landing)]);
  const current=privateNoteContext(landingData.note);
  const previous=current ? undefined : await earlierReplayNote(landing);
  const author=(kind: Message['kind'],body: string,id: string,created: number): Message=>({
    id,kind,text:body,member:kind==='ai'?'P4 的平行自己':'你',
    channel:'you',owner:'you',station:landing.station.id,created,
  });
  const turns=entries.flatMap(entry=>{
    const context={station:entry.flight===flightKey?landing.station.id:entry.flight,destination:entry.place};
    const reply={...author('ai',entry.reply,entry.key+'-ai',entry.created),...context,scene:entry.scene};
    return entry.message ? [{...author('human',entry.message,entry.key+'-you',entry.created),...context},reply] : [reply];
  });
  const input={
    station:landing.station,kind:update?'update':'chat',channel:'you',history:turns,
    source:update ? undefined : author('human',text,key+'-you',Date.now()),
    replay:true,pictureRequested,currentLandingNote:current||undefined,previousLandingNote:previous && privateNoteContext(previous.text),
  };
  let output=await generateMoment(input);
  const last=entries.at(-1)?.reply;
  if (output.text===last && (update || /現在.*(?:做|幹)|近況|怎麼樣/u.test(text))) {
    output=await generateMoment({...input,avoidRepeat:last});
  }
  const scene=output.scene || (pictureRequested ? turns.findLast(turn=>turn.station===landing.station.id && turn.scene)?.scene : undefined);
  const place=replayPlaceName(landing.station.name,landing.station.country,landing.station.timezone);
  return writeReplayLog({flight:flightKey,place,key,created:Date.now(),proactive:update,message:update?'':text,
    reply:output.text,wantsPicture:pictureRequested,scene,
    note:current ? {kind:'current'} : previous ? {kind:'previous',arrived:previous.arrived} : {kind:'none'},
  });
}

replayExtendedRoutes.post('/picture',async (req,res) => {
  const {flight,recordId}=req.body || {};
  try {
    const journey=await resolveJourney(res.locals.replayUser,flight);
    if (!journey?.station) return res.status(404).json({error:'找不到這張照片的航班。'});
    const entry=await getReplayLogEntry(recordId,replayFlightKey(journey.flight.notionId));
    if (!entry?.wantsPicture || !entry.scene) return res.status(400).json({error:'找不到這則照片請求。'});
    const saved=replayPhotoUrl(entry.picture);
    if (saved) {
      const photo=await downloadReplayPhoto(saved);
      if (!photo) return res.status(502).json({error:'暫時無法讀取這張 Notion 照片。'});
      return res.set('X-Content-Type-Options','nosniff').type(photo.mime).send(photo.bytes);
    }
    if (!openAiApiKey()) return res.status(503).json({error:'這個部署沒有啟用 AI。'});
    let pending=pendingReplayPictures.get(entry.id);
    if (!pending) {
      pending=saveReplayPicture(journey.station,entry);
      pendingReplayPictures.set(entry.id,pending);
    }
    try { return res.set('X-Content-Type-Options','nosniff').type('jpeg').send(await pending); }
    finally { if (pendingReplayPictures.get(entry.id)===pending) pendingReplayPictures.delete(entry.id); }
  } catch (error) {
    console.warn('[extended/replay] picture failed',(error as {status?:number}).status || 'local');
    return res.status(502).json({error:'這張照片還沒存進 Notion，可以再試一次。'});
  }
});

async function saveReplayPicture(station: Station, entry: ReplayLogEntry) {
  const photo=Buffer.from(await generatePicture(station,{scene:entry.scene}),'base64');
  if (photo.length>4_000_000 || photo[0]!==255 || photo[1]!==216 || photo[2]!==255) {
    throw new Error('Invalid replay picture');
  }
  const filename='extended-replay-'+entry.id+'.jpg';
  const upload=await uploadImageToNotion(photo,filename,'image/jpeg');
  await attachFileUploadToProperty(entry.id,replayPictureProperty,upload,filename);
  return photo;
}
