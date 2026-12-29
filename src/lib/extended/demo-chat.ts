import type { Request, Response } from 'express';
import { openAiApiKey } from '../ai/openai-env';
import type { Message, Station } from './model';
import { generateMoment } from './prompts';

const opening = 'The rain stopped. I’m having milk tea near the stupa; the whole alley smells of wet bricks.';
const minute = 60_000;
let windowEnds = 0;
let requests = 0;
const requestsByAddress = new Map<string,number>();

function sameOrigin(req: Request) {
  try {
    const origin = new URL(req.get('origin') || '');
    return (origin.protocol==='https:' || origin.protocol==='http:') && origin.host===req.get('host');
  } catch { return false; }
}

function allowRequest(req: Request) {
  const now=Date.now();
  if(now>=windowEnds) {
    windowEnds=now+minute;
    requests=0;
    requestsByAddress.clear();
  }
  const address=(process.env.VERCEL ? req.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() : req.ip) || 'unknown';
  const count=requestsByAddress.get(address) || 0;
  if(count>=8 || requests>=90) return false;
  requests++;
  requestsByAddress.set(address,count+1);
  return true;
}

const textPart = (value: unknown, limit: number) =>
  typeof value==='string' ? Array.from(value.trim().slice(0,limit*2)).slice(0,limit).join('') : '';

export async function demoChat(req: Request, res: Response) {
  if(!sameOrigin(req)) return res.status(403).json({error:'Use the demo chat on the Extended page.'});
  const { action, text, note, history }=req.body || {};
  const isNote=action==='note';
  const content=textPart(isNote?note:text,isNote?850:400);
  if((action!=='chat'&&!isNote)||!content) return res.status(400).json({error:'Write a message first.'});
  if(!openAiApiKey()) return res.status(503).json({error:'AI is unavailable. Please try again later.'});
  if(!allowRequest(req)) {
    res.set('Retry-After',String(Math.max(1,Math.ceil((windowEnds-Date.now())/1000))));
    return res.status(429).json({error:'Wait a moment before sending another message.'});
  }
  const now=Date.now();
  const station: Station={
    id:'kathmandu-demo',owner:'demo',member:'Parallel self',name:'Kathmandu',country:'Nepal',
    timezone:'Asia/Kathmandu',lat:27.7172,lon:85.324,origin:[121.5654,25.033],arrived:now-45*minute,
  };
  const message=(kind: Message['kind'], text: string, index: number):Message=>({
    id:String(index),kind,text,owner:'demo',member:kind==='ai'?'Parallel self':'Traveler',
    channel:'demo',station:station.id,created:now,
  });
  const prior=Array.isArray(history) ? history.slice(-8).flatMap((item,index)=>{
    const body=textPart(item?.text,400);
    return body && (item?.kind==='human'||item?.kind==='ai') ? [message(item.kind,body,index+1)] : [];
  }) : [];
  try {
    const result=await generateMoment({
      locale:'en',
      station,kind:action,channel:'demo',
      history:[message('ai',opening,0),...prior],
      source:message('human',isNote?'I just wrote my arrival note.':content,prior.length+1),
      currentLandingNote:isNote ? content : textPart(note,850)||undefined,
    });
    return res.json({text:result.text});
  } catch(err) {
    console.warn('[extended/demo] reply unavailable', (err as {status?:number}).status || 'local');
    return res.status(503).json({error:'No AI reply received. Please retry.'});
  }
}
