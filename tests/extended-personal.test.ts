import assert from 'node:assert/strict';
import { randomUUID, scryptSync } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import OpenAI from 'openai';
import routes from '../src/lib/extended/personal';
import { getNotionClient } from '../src/lib/notion/client';
import { generateMoment, generatePicture, replayLocationMismatch } from '../src/lib/extended/prompts';
import type { Message, Station } from '../src/lib/extended/model';

test('personal diary and archived journeys stay scoped to the signed-in traveler', async (t) => {
  const passengerId='PAX-TESTPERSONAL';
  const otherPassenger='PAX-OTHERTRAVELER';
  const name='測試旅人';
  const researcherPassword='test-research-only';
  const salt='0123456789abcdef0123456789abcdef';
  Object.assign(process.env,{
    NOTION_API_KEY:'mock-notion',NOTION_DASHBOARD_DB_ID:'mock-flight-log',SLEEP_AIRLINE_DATA_MODE:'live',
    OPENAI_API_KEY:'mock-openai',EXTENDED_SESSION_SECRET:'mock-personal-secret-at-least-32-characters',
    EXTENDED_RESEARCHER_PASSWORD_HASH:salt+':'+scryptSync(researcherPassword,salt,32).toString('hex'),
  });
  const notion=getNotionClient();
  const text=(plain_text:string)=>({rich_text:[{plain_text}]});
  const date=(at:string)=>({date:{start:at}});
  const page={
    id:'mock-landing-page',properties:{
      'Passenger ID':text(passengerId),'Name':text(name),'Flight ID':text('mock-flight'),
      'Status':{select:{name:'landed'}},'Takeoff Time':date('2026-11-26T10:00:00Z'),
      'Landing Time':date('2026-11-27T02:00:00Z'),'Arrival Location':text('Ubud, Indonesia'),
      'Arrival Longitude':{number:115.2654},'Arrival Latitude':{number:-8.5098},
      'Departure Longitude':{number:121.5},'Departure Latitude':{number:25},
      'Immigration Note':{type:'rich_text',...text('原本的筆記')},
      'Files & media':{files:[{type:'file',file:{url:'https://images.example/landing.jpg'}}]},
    },
  };
  const blocks: Array<Record<string, unknown>>=[];
  const past={
    id:'mock-previous-page',properties:{...page.properties,
      'Flight ID':text('old-flight'),'Landing Time':date('2026-11-25T02:00:00Z'),
      'Arrival Latitude':{number:null},'Immigration Note':text('舊航班筆記'),
    },
  };
  const unrelated={...past,id:'someone-else',properties:{...past.properties,'Passenger ID':text('PAX-NOTTHEOWNER')}};
  t.mock.method(notion.databases,'query',async (args:{page_size:number;start_cursor?:string;filter?:{property?:string;and?:Array<{property:string;rich_text?:{equals?:string}}>}})=>{
    if (args.filter?.property==='Passenger ID') {
      return args.start_cursor ? {
        results:[past,{...page,properties:{...page.properties,'Passenger ID':text(otherPassenger),'Name':text('另一位旅客')}}],next_cursor:null,
      } : {results:[page,{...page,properties:{...page.properties,'Name':text('舊姓名')}}],next_cursor:'roster-next'};
    }
    if (args.page_size===1 && !args.filter?.and?.some(term=>term.property==='Status')) {
      const id=args.filter?.and?.find(term=>term.property==='Passenger ID')?.rich_text?.equals;
      if (id===otherPassenger) return {results:[{...page,properties:{...page.properties,'Passenger ID':text(otherPassenger),'Name':text('另一位旅客')}}],next_cursor:null};
      if (id!==passengerId) return {results:[],next_cursor:null};
    }
    if(args.page_size===6) return args.start_cursor
      ? {results:[past,unrelated],next_cursor:null}
      : {results:[page],next_cursor:'test-cursor'};
    return {results:[page],next_cursor:null};
  });
  t.mock.method(notion.pages,'retrieve',async ({page_id}:{page_id:string}) =>
    page_id===page.id?page:past);
  t.mock.method(notion.blocks.children,'list',async ({block_id}:{block_id:string})=>{
    assert([page.id,past.id].includes(block_id));
    return {results:block_id===page.id?blocks:[],next_cursor:null};
  });
  t.mock.method(notion.blocks.children,'append',async ({block_id,children}:{block_id:string;children:Array<Record<string,unknown>>})=>{
    assert.equal(block_id,page.id);
    for(const child of children) blocks.push({id:randomUUID(),...child});
    return {results:blocks,next_cursor:null};
  });
  t.mock.method(notion.pages,'update',async ()=>assert.fail('Do not write new notes into public tracking fields'));
  const calls: Array<{currentLandingNote:string;previous:Array<{text:string}>;replyTo:{text:string}}> = [];
  t.mock.method(OpenAI.prototype,'post',async (_path:string,opts:{body:{messages:Array<{content:string}>}})=>{
    calls.push(JSON.parse(opts.body.messages[1].content));
    return {choices:[{message:{content:JSON.stringify({
      text:'想休息的話就慢一點吧。我在烏布的茶店推開窗，冰檸檬茶還沒喝完。',
      scene:{activity:'coffee',location:'錄入的茶店',object:'冰檸檬茶',action:'坐在窗前',light:'午後光'},
    })}}]};
  });
  const app=express();
  app.use(express.json());app.use('/api/extended/personal',routes);
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await new Promise<void>((resolve,reject)=>server.once('listening',resolve).once('error',reject));
  const address=server.address();
  if(!address||typeof address==='string') throw new Error('test port unavailable');
  const base=`http://127.0.0.1:${address.port}/api/extended/personal`;
  let cookie: string | undefined;
  function call(endpoint:string,body?:unknown) {
    return fetch(base+endpoint,{
      method:body===undefined?'GET':'POST',redirect:'manual',
      headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},
      body:body===undefined?undefined:JSON.stringify(body),
    });
  }
  assert.equal((await call('/state')).status,401);
  assert.equal((await call('/flights')).status,401);
  assert.equal((await call('/history')).status,401);
  assert.equal((await call('/researcher/passengers')).status,401);
  assert.equal((await call('/session',{passenger:passengerId,name:'不同的名字'})).status,401);
  const login=await call('/session',{passenger:passengerId,name});
  assert.equal(login.status,200);
  cookie=login.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await call('/researcher/passengers')).status,401);
  type ResponseState = {station:{id:string;timezone:string};note:string;messages:Array<{text:string;kind:string}>};
  const start=await (await call('/state')).json() as ResponseState;
  assert.equal(start.station.timezone,'Asia/Makassar');
  assert.equal(start.note,'原本的筆記');
  type Timeline={items:Array<{reference:string;stationId:string|null;photo:string}>;next:string|null};
  const timeline=await (await call('/journeys')).json() as Timeline;
  assert.equal(timeline.items.length,1);
  assert.equal(timeline.next,'test-cursor');
  assert.equal(timeline.items[0].photo,'https://images.example/landing.jpg');
  assert.doesNotMatch(JSON.stringify(timeline),/原本的筆記|PAX-TESTPERSONAL/);
  const older=await (await call('/journeys?cursor='+timeline.next)).json() as Timeline;
  assert.equal(older.items.length,1);
  assert.equal(older.items[0].stationId,null);
  const ref=older.items[0].reference;
  const flightList=await (await call('/flights')).json() as Timeline;
  assert.equal(flightList.items.length,1);
  assert.match(flightList.items[0].photo,/^\/api\/extended\/personal\/landing-photo\?ref=/);
  const olderChat=await (await call('/history?cursor=test-cursor')).json() as {groups:Array<{reference:string;note:{text:string;created:number}}>};
  assert.equal(olderChat.groups.length,1);
  assert.deepEqual(olderChat.groups[0],{
    reference:ref,place:'Ubud・Indonesia',note:{text:'舊航班筆記',created:Date.parse('2026-11-25T02:00:00Z')},messages:[],
  });
  const otherLogin=await call('/session',{passenger:otherPassenger,name:'另一位旅客'});
  assert.equal(otherLogin.status,200);
  const previousCookie=cookie;
  cookie=otherLogin.headers.get('set-cookie')!.split(';')[0];
  assert.deepEqual((await (await call('/flights')).json() as Timeline).items,[]);
  assert.deepEqual((await (await call('/history')).json() as {groups:unknown[]}).groups,[]);
  assert.equal((await call('/landing-photo?ref='+ref)).status,404);
  cookie=previousCookie;
  assert.equal((await call('/researcher/select',{passenger:passengerId})).status,401);
  assert.equal((await call('/researcher/session',{password:'wrong-password'})).status,401);
  const researchLogin=await call('/researcher/session',{password:researcherPassword});
  assert.equal(researchLogin.status,200);
  cookie=researchLogin.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await call('/flights')).status,401);
  const list=await (await call('/researcher/passengers')).json() as {passengers:Array<{id:string;name:string}>};
  assert.equal(list.passengers.length,2);
  assert.deepEqual(list.passengers.find(row=>row.id===passengerId),{id:passengerId,name});
  assert.deepEqual(list.passengers.find(row=>row.id===otherPassenger),{id:otherPassenger,name:'另一位旅客'});
  const selection=await call('/researcher/select',{passenger:passengerId});
  assert.equal(selection.status,200);
  cookie=selection.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await call('/flights')).status,200);
  assert.equal((await call('/note',{note:'唯讀測試'})).status,403);
  assert.equal((await call('/turn',{action:'chat'})).status,403);
  assert.equal((await call('/photo',{id:'test'})).status,403);
  cookie=previousCookie;
  const archive=await (await call('/journey?ref='+ref)).json() as ResponseState;
  assert.equal(archive.note,'舊航班筆記');
  assert.equal((await call('/journey?ref='+ref.replace('previous','somebody'))).status,404);
  assert.equal((await call('/landing-photo?ref='+ref.replace('previous','somebody'))).status,404);
  const station=start.station.id;
  const note='今天想好好休息，睡前把簡報收完了。';
  assert.equal((await call('/note',{station:'different-flight',note,previous:start.note})).status,409);
  const write=await call('/note',{station,note,previous:start.note});
  assert.equal(write.status,200);
  assert.equal((await write.json() as {noteEntry:{text:string}}).noteEntry.text,note);
  const chat=await (await call('/history')).json() as {groups:Array<{note:{text:string}}>};
  assert.equal(chat.groups[0].note.text,note);
  assert.equal((await call('/note',{station,note:'過時的編輯',previous:start.note})).status,409);
  assert.equal(blocks.filter((b)=>b.type==='quote').length,1);
  const saved=await (await call('/state')).json() as ResponseState;
  assert.equal(saved.note,note);
  const turn={station,key:randomUUID(),action:'note'};
  assert.equal((await call('/turn',turn)).status,200);
  assert.equal((await call('/turn',turn)).status,200);
  assert.equal(calls.length,1);
  assert.equal(calls[0].currentLandingNote,note);
  const next=await call('/turn',{station,key:randomUUID(),action:'chat',text:'你那杯茶喝完了嗎？'});
  assert.equal(next.status,200);
  assert(calls[1].previous.some((m)=>m.text.includes('冰檸檬茶還沒喝完')));
  const state=await next.json() as ResponseState;
  assert.deepEqual(state.messages.map((m)=>m.kind),['human','ai','human','ai']);
});

test('anonymous demo chat sends the latest message and earlier context to the generator', async (t) => {
  process.env.OPENAI_API_KEY='mock-demo-openai';
  const seen: Array<{replyTo:{text:string};previous:Array<{text:string}>}>=[];
  t.mock.method(OpenAI.prototype,'post',async (_path:string, opts:{body:{messages:Array<{content:string}>}})=>{
    const input=JSON.parse(opts.body.messages[1].content);
    seen.push(input);
    return {choices:[{message:{content:JSON.stringify({
      text:'有，我在。你剛說想用彩色鉛筆畫海。',
      scene:null,
    })}}]};
  });
  const app=express();
  app.use(express.json());app.use('/api/extended/personal',routes);
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await new Promise<void>((resolve,reject)=>server.once('listening',resolve).once('error',reject));
  const address=server.address();
  if(!address||typeof address==='string') throw new Error('test port unavailable');
  const origin=`http://127.0.0.1:${address.port}`;
  const response=await fetch(origin+'/api/extended/personal/demo-chat',{
    method:'POST',
    headers:{'Content-Type':'application/json',Origin:origin},
    body:JSON.stringify({
      action:'chat',text:'你有在理我嗎？',
      history:[{kind:'human',text:'我今晚想用彩色鉛筆畫海。'}],
    }),
  });
  assert.equal(response.status,200);
  const reply=await response.json() as {text:string};
  assert.match(reply.text,/彩色鉛筆畫海/);
  assert.equal(seen[0].replyTo.text,'你有在理我嗎？');
  assert(seen[0].previous.some((m)=>m.text==='我今晚想用彩色鉛筆畫海。'));
  const foreign=await fetch(origin+'/api/extended/personal/demo-chat',{
    method:'POST',headers:{'Content-Type':'application/json',Origin:'https://other.example'},
    body:JSON.stringify({action:'chat',text:'測試'}),
  });
  assert.equal(foreign.status,403);
  assert.equal(seen.length,1);
});

test('a Florida landing rejects Hong Kong as the current scene', async (t) => {
  const station: Station={
    id:'florida',owner:'you',member:'平行的自己',name:'墨爾本',country:'美國',
    timezone:'America/New_York',lat:28.08363,lon:-80.60811,arrived:Date.now()-86400_000,origin:[121.5,25],
  };
  const source: Message={id:'question',owner:'you',member:'你',kind:'human',channel:'you',station:station.id,text:'你現在在做什麼？',created:Date.now()};
  const bad={...source,id:'bad',kind:'ai' as const,text:'香港的夜晚正靜謐。'};
  const old={...bad,id:'past',station:'hong-kong',destination:'香港'};
  const scene={activity:'rest',location:'香港的房間',object:'茶杯',action:'坐著',light:'窗外燈光'};
  let reply={text:'我在窗邊喝茶。',scene};
  const model=t.mock.method(OpenAI.prototype,'post',async (_path:string, opts:{body:{messages:Array<{content:string}>}})=>{
    const context=JSON.parse(opts.body.messages[1].content);
    assert.equal(context.placeName,'墨爾本・美國佛州');
    assert.equal(context.previous.length,1);
    assert.equal(context.previous[0].sameStation,false);
    return {choices:[{message:{content:JSON.stringify(reply)}}]};
  });
  const args={station,source,kind:'chat',channel:'you',history:[old,bad],replay:true};
  assert.equal(replayLocationMismatch(bad,station),true);
  assert.equal(replayLocationMismatch({text:'從美國佛州的窗邊看出去。'},station),false);
  assert.equal(replayLocationMismatch({text:'我在澳洲的墨爾本。'},station),true);
  const rejected=await generateMoment(args);
  assert.match(rejected.text,/^我現在在墨爾本・美國佛州/);
  assert.equal(rejected.scene,undefined);
  reply={text:'我現在躺在床上，香港的夜晚正靜謐。',scene:{...scene,location:'窗邊'}};
  assert.match((await generateMoment(args)).text,/^我現在在墨爾本・美國佛州/);
  reply={text:'我在窗邊喝茶。',scene:{...scene,location:'窗邊'}};
  assert.equal((await generateMoment(args)).scene?.location,'窗邊');
  assert.equal((await generateMoment({...args,source:{...source,text:'你現在在哪裡？'}})).text,'我現在在墨爾本・美國佛州。');
  assert.equal(model.mock.callCount(),3);
});

test('message photos request an unseen traveler POV and reject images that fail review', async (t) => {
  const station: Station={
    id:'test',owner:'you',member:'平行的自己',name:'京都',country:'日本',timezone:'Asia/Tokyo',
    lat:35,lon:135,arrived:Date.now(),origin:[121.5,25],
  };
  const scene={activity:'coffee' as const,location:'窗邊',object:'茶杯',action:'坐在窗邊喝茶',light:'午後光',emotion:'平靜',next:''};
  const photo=Buffer.from('mock image').toString('base64');
  let accepted=false;
  const request=t.mock.method(OpenAI.prototype,'post',async (path:string,opts:{body:{prompt?:string;messages?:unknown[]}})=>{
    if (path==='/images/generations') {
      assert.match(opts.body.prompt!,/first-person POV/);
      assert.match(opts.body.prompt!,/Exclude the traveler and all other people/);
      return {data:[{b64_json:photo}]};
    }
    assert.equal(path,'/chat/completions');
    assert.match(JSON.stringify(opts.body.messages),new RegExp('data:image/jpeg;base64,'+photo));
    return {choices:[{message:{content:JSON.stringify({accepted})}}]};
  });
  await assert.rejects(generatePicture(station,{scene}),/did not pass/);
  accepted=true;
  assert.equal(await generatePicture(station,{scene}),photo);
  assert.equal(request.mock.callCount(),4);
});

test('travel updates use local rhythm without announcing the viewer clock', async (t) => {
  const now=Date.parse('2026-12-01T06:30:00Z');
  t.mock.timers.enable({apis:['Date'],now});
  const station: Station={
    id:'florida-update',owner:'you',member:'平行的自己',name:'墨爾本',country:'美國',
    timezone:'America/New_York',lat:28.08363,lon:-80.60811,arrived:now-86400_000,origin:[121.5,25],
  };
  const topics: string[]=[];
  t.mock.method(OpenAI.prototype,'post',async (_path:string,opts:{body:{messages:Array<{content:string}>}})=>{
    const payload=JSON.parse(opts.body.messages[1].content);
    assert.equal(payload.localLife.localPeriod,'深夜');
    assert.equal(payload.localLife.viewerPeriod,undefined);
    topics.push(payload.localLife.topic);
    return {choices:[{message:{content:JSON.stringify({
      text:'深夜回到房間，我在桌邊吃了一片酸橙派。你那邊是 14:30。',
      scene:{activity:'meal',location:'房間桌邊',object:'酸橙派',action:'切開派',light:'桌燈'},
    })}}]};
  });
  const args={station,kind:'update',channel:'you',replay:true};
  const first=await generateMoment({...args,history:[]});
  assert.match(first.text,/^深夜回到房間/);
  assert.doesNotMatch(first.text,/14:30/);
  assert.match(first.text,/酸橙派/);
  const previous: Message={id:'earlier',kind:'ai',owner:'you',member:'平行的自己',channel:'you',station:station.id,text:first.text,created:now-600_000,proactive:true};
  const next=await generateMoment({...args,history:[previous]});
  assert.match(next.text,/酸橙派/);
  assert.notEqual(topics[0],topics[1]);
  const source: Message={...previous,id:'question',kind:'human',proactive:false,text:'你現在在做什麼？'};
  const chat=await generateMoment({...args,kind:'chat',source,history:[previous]});
  assert.match(chat.text,/^深夜回到房間/);
  assert.doesNotMatch(chat.text,/14:30/);
  const time=await generateMoment({...args,kind:'chat',source:{...source,text:'你那裡現在幾點？'},history:[previous]});
  assert.match(time.text,/^墨爾本・美國佛州現在 01:30/);
});

test('English chat answers the correct Melbourne location and time', async (t) => {
  const now = Date.parse('2026-12-01T06:30:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const station: Station = {
    id: 'en-florida', owner: 'you', member: 'Parallel self', name: '墨爾本', country: '美國',
    timezone: 'America/New_York', lat: 28.08363, lon: -80.60811, arrived: now - 86400_000, origin: [121.5, 25],
  };
  const source: Message = {
    id: 'en-question', owner: 'you', member: 'You', kind: 'human', channel: 'you',
    station: station.id, text: 'What time is it there?', created: now,
  };
  const model = t.mock.method(OpenAI.prototype, 'post', async (_path: string, opts: { body: { messages: Array<{ content: string }> } }) => {
    assert.match(opts.body.messages[0].content, /casual English/);
    const context = JSON.parse(opts.body.messages[1].content);
    assert.equal(context.placeName, 'Melbourne, Florida, USA');
    assert.equal(context.localPeriod, 'late night');
    assert.equal(context.clockAnswerProvided, true);
    return { choices: [{ message: { content: JSON.stringify({ text: '', scene: null }) } }] };
  });
  const args = { station, source, kind: 'chat', channel: 'you', history: [], replay: true, locale: 'en' as const };
  assert.match((await generateMoment(args)).text, /01:30 local time in Melbourne, Florida, USA/);
  assert.equal((await generateMoment({...args, source:{...source,text:'Where are you?'}})).text, 'I am in Melbourne, Florida, USA.');
  assert.equal(model.mock.callCount(), 1);
});
