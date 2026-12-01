import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import { CITIES } from '../../data/cities';
import { openAiApiKey } from '../ai/openai-env';
import { loadPreviousArrivalStory } from '../flight/arrival-story';
import { getNotionClient, isNotionConfigured, readFirstFileUrl } from '../notion/client';
import { getArchivedLandingScenery } from '../notion/landscape-images';
import { parseFlight } from '../notion/flights';
import { uploadImageToNotion } from '../notion/notion-file-upload';
import { findPassenger } from '../pairing/notion-store';
import { type Message, type Station } from './model';
import { generateMoment, generatePicture, replayPlaceName } from './prompts';
import { demoChat } from './demo-chat';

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
    lat:journey.station?.lat,lon:journey.station?.lon,origin:journey.station?.origin,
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

function publicHistory(data: Awaited<ReturnType<typeof history>>, all=false) {
  const messages=all?data.messages:data.messages.slice(-60);
  return messages.map(({ id,kind,text,created,scene,noteMessage,proactive,pictureRequested }) => ({
    id,kind,text,created,noteMessage,proactive,pictureRequested,photo:data.photos.get(id),sceneAvailable:Boolean(scene),
  }));
}

async function landingPage(user: Identity, pageSize: number, cursor?: string, before?: string) {
  const page=await getNotionClient().databases.query({
    database_id:process.env.NOTION_DASHBOARD_DB_ID!,
    start_cursor:cursor,page_size:pageSize,
    filter:{and:[
      {property:'Passenger ID',rich_text:{equals:user.passengerId}},
      {property:'Status',select:{equals:'landed'}},
      {property:'Landing Time',date:before?{before}:{is_not_empty:true}},
    ]},
    sorts:[{property:'Landing Time',direction:'descending'}],
  });
  const journeys=page.results.map(record=>ownJourney(record,user)).filter(journey=>journey!==null);
  return {journeys,next:page.next_cursor || null};
}

async function earlierDialogue(user: Identity, landing: Landing, currentCount: number) {
  if (currentCount>=14 || !landing.flight.landingTime) return [];
  const {journeys}=await landingPage(user,4,undefined,landing.flight.landingTime);
  const messages: Message[]=[];
  for (const journey of journeys) {
    if (journey.label.arrived>=landing.label.arrived) continue;
    const data=await notesAndHistory(journey.flight.notionId);
    const destination=replayPlaceName(journey.label.name,journey.label.country,journey.label.timezone);
    messages.unshift(...data.messages.slice(-14).map(message=>({...message,destination})));
    if (messages.length+currentCount>=14) break;
  }
  return messages;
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

router.get('/flights',async (_req,res) => {
  const user=res.locals.user as Identity;
  try {
    const items=[];
    let cursor: string|undefined;
    do {
      const {journeys,next}=await landingPage(user,100,cursor);
      for (const journey of journeys) {
        const card=journeyCard(journey,user);
        items.push({...card,id:card.stationId || card.reference,
          place:replayPlaceName(card.name,card.country,card.timezone),
          photo:'/api/extended/personal/landing-photo?ref='+encodeURIComponent(card.reference)});
      }
      cursor=next||undefined;
    } while (cursor);
    return res.json({items,ai:Boolean(openAiApiKey()),serverTime:Date.now()});
  } catch { return res.status(502).json({error:'暫時讀不到航跡，請再試一次。'}); }
});

router.get('/history',async (req,res) => {
  const cursor=req.query.cursor;
  if (cursor!==undefined && (typeof cursor!=='string' || !/^[a-zA-Z0-9-]{1,100}$/.test(cursor))) {
    return res.status(400).json({error:'對話紀錄的連結已失效。'});
  }
  try {
    const {journeys,next}=await landingPage(res.locals.user,journeyPageSize,cursor);
    const groups=[];
    for (const journey of journeys) {
      const {name,country,timezone}=journey.label;
      const data=await notesAndHistory(journey.flight.notionId);
      groups.push({station:journey.station?.id,place:replayPlaceName(name,country,timezone),messages:publicHistory(data,true)});
    }
    return res.json({groups,next});
  } catch { return res.status(502).json({error:'暫時讀不到對話紀錄，請再試一次。'}); }
});

router.get('/journeys',async (req,res) => {
  const user=res.locals.user as Identity;
  const cursor=req.query.cursor;
  if (cursor!==undefined && (typeof cursor!=='string' || !/^[a-zA-Z0-9-]{1,100}$/.test(cursor))) {
    return res.status(400).json({error:'讀取日期的連結已失效。'});
  }
  try {
    const {journeys,next}=await landingPage(user,journeyPageSize,cursor);
    return res.json({items:journeys.map(journey=>journeyCard(journey,user)),next});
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
  if (!['greeting','chat','note','update'].includes(action) || typeof key!=='string' || !/^[a-f0-9-]{36}$/.test(key)) {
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
    if(action==='update' && data.messages.some(m=>m.kind==='ai' && Date.now()-m.created<(m.proactive?9*60_000:75_000))) {
      return res.json({messages:publicHistory(data)});
    }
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
    const pictureRequested=(action==='chat' || action==='update') && req.body?.pictureRequested===true;
    const earlier=await earlierDialogue(res.locals.user,landing,data.messages.length).catch(()=>[]);
    const output=await generateMoment({
      station:landing.station,kind:action,channel:'you',history:[...earlier,...data.messages],source,
      currentLandingNote:clean(data.note,850)||undefined,previousLandingNote:previous,
      replay:true,pictureRequested,
    });
    const reply={...author('ai',output.text),scene:output.scene,replyTo:source?.id,proactive:action==='update',pictureRequested};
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
