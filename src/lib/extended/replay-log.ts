import { getNotionClient, readCheckbox, readDate, readFirstFileUrl, readSelect, readText, readTitle, wDate, wSelect, wText, wTitle } from '../notion/client';
import { activities, type Scene } from './model';

export const replayLogTitle = 'P4｜Extended 試聊紀錄';
export const replayPictureProperty = 'AI 照片';
export const replayLogProperties = {
  '旅程': { title:{} },
  '時間': { date:{} },
  '類型': { select:{options:[{name:'對話',color:'blue'},{name:'主動分享',color:'purple'}]} },
  '你的訊息': { rich_text:{} },
  '分身回覆': { rich_text:{} },
  [replayPictureProperty]: { files:{} },
  '照片請求': { checkbox:{} },
  '航班索引': { rich_text:{} },
  '訊息索引': { rich_text:{} },
  '場景': { rich_text:{} },
} as const;

export type ReplayLogEntry = {
  id: string;
  key: string;
  flight: string;
  place: string;
  created: number;
  proactive: boolean;
  message: string;
  reply: string;
  wantsPicture: boolean;
  scene?: Scene;
  note?: { kind:'current'|'none' }|{ kind:'previous';arrived:number };
  picture?: string;
};

export function replayLogId() {
  return process.env.P4_REPLAY_LOG_DATABASE_ID?.trim() || '';
}

const normalize = (id: string) => id.replaceAll('-','').toLowerCase();

function readContext(text: string): Pick<ReplayLogEntry,'scene'|'note'> {
  try {
    const {scene,note}=JSON.parse(text) as Pick<ReplayLogEntry,'scene'|'note'>;
    const result: Pick<ReplayLogEntry,'scene'|'note'>={};
    if (note?.kind==='current' || note?.kind==='none' || (note?.kind==='previous' && Number.isFinite(note.arrived))) result.note=note;
    if (scene && activities.includes(scene.activity) && ['location','object','action','light'].every(key=>
      typeof scene[key as keyof Scene]==='string' && scene[key as keyof Scene].length>0)) result.scene=scene;
    return result;
  } catch { /* This row has no saved visual scene. */ }
  return {};
}

function entryFromPage(value: unknown, flight?: string): ReplayLogEntry | null {
  const page=value as {id:string;parent?:{database_id?:string};properties?:Record<string,unknown>};
  const {properties:props}=page;
  if (!props || normalize(page.parent?.database_id||'')!==normalize(replayLogId())) return null;
  const storedFlight=readText(props,'航班索引');
  if (!/^[a-f0-9]{64}$/.test(storedFlight) || (flight && storedFlight!==flight)) return null;
  const created=Date.parse(readDate(props,'時間')||'');
  const key=readText(props,'訊息索引');
  const reply=readText(props,'分身回覆');
  if (!key || !reply || !Number.isFinite(created)) return null;
  return {
    id:page.id,key,created,reply,flight:storedFlight,place:readTitle(props,'旅程').replace(/ · (?:對話|主動分享)$/u,''),
    proactive:readSelect(props,'類型')==='主動分享',
    message:readText(props,'你的訊息'),
    wantsPicture:readCheckbox(props,'照片請求'),
    ...readContext(readText(props,'場景')),
    picture:readFirstFileUrl(props,replayPictureProperty),
  };
}

export async function readReplayLog(limit?: number, key?: string) {
  const entries=new Map<string,ReplayLogEntry>();
  let cursor: string|undefined;
  do {
    const data=await getNotionClient().databases.query({
      database_id:replayLogId(),page_size:limit||100,start_cursor:cursor,
      ...(key ? {filter:{property:'訊息索引',rich_text:{equals:key}}} : {}),
      sorts:[{property:'時間',direction:'descending'}],
    });
    for (const row of data.results) {
      const entry=entryFromPage(row);
      if (entry && !entries.has(entry.key)) entries.set(entry.key,entry);
    }
    cursor=data.next_cursor||undefined;
  } while (!limit && cursor);
  return [...entries.values()].reverse();
}

export async function getReplayLogEntry(id: unknown, flight?: string) {
  if (typeof id!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null;
  return entryFromPage(await getNotionClient().pages.retrieve({page_id:id}),flight);
}

export async function writeReplayLog(entry: Omit<ReplayLogEntry,'id'|'picture'>) {
  const page=await getNotionClient().pages.create({
    parent:{database_id:replayLogId()},
    properties:{
      '旅程':wTitle(entry.place+(entry.proactive?' · 主動分享':' · 對話')),
      '時間':wDate(new Date(entry.created).toISOString()),
      '類型':wSelect(entry.proactive?'主動分享':'對話'),
      '你的訊息':wText(entry.message),
      '分身回覆':wText(entry.reply),
      '照片請求':{checkbox:entry.wantsPicture},
      '航班索引':wText(entry.flight),
      '訊息索引':wText(entry.key),
      '場景':wText(JSON.stringify({scene:entry.scene,note:entry.note})),
    },
  });
  return {...entry,id:page.id};
}
