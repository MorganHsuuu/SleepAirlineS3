'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, cls, content) => {
  const node=document.createElement(tag);
  if(cls) node.className=cls;
  if(content!=null) node.textContent=content;
  return node;
};
const icon = (name) => {
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  const use=document.createElementNS(ns,'use');
  svg.setAttribute('class','icon');svg.setAttribute('aria-hidden','true');
  use.setAttribute('href','#i-'+name);svg.append(use);
  return svg;
};

function timeString(at,timezone,includeDay=false) {
  if(!Number.isFinite(at)) return '';
  try {
    return new Intl.DateTimeFormat('zh-TW',{
      timeZone:timezone||undefined,hour:'2-digit',minute:'2-digit',hourCycle:'h23',
      ...(includeDay?{month:'numeric',day:'numeric'}:{}),
    }).format(at);
  } catch { return ''; }
}

function photoCard(url,landing=false) {
  const wrap=el('div');
  const btn=el('button','photo-card');
  btn.type='button';btn.setAttribute('aria-label','放大旅行照片');
  const photo=el('img');photo.alt=landing?'這次降落的照片':'旅行訊息的照片';photo.decoding='async';
  if (!landing) photo.loading='lazy';
  photo.addEventListener('error',()=>{wrap.replaceChildren(el('p','empty-photo',landing?'這趟航班目前沒有降落照片。':'這張生成照片未能載入。'));},{once:true});
  photo.src=url;
  btn.append(photo,icon('expand'));
  btn.onclick=() => { $('lightbox-image').src=url;$('lightbox').showModal(); };
  wrap.append(btn,el('span','photo-label',landing?'降落風景':'AI 生成照片'));
  return wrap;
}

function makeEntry(item) {
  const entry=el('button','glass timeline-entry');
  entry.type='button'; entry.dataset.reference=item.reference;
  entry.setAttribute('aria-pressed',String(archive?.item.reference===item.reference));
  entry.setAttribute('aria-label',item.name+'，'+timelineDay(item.arrived).title+'降落，打開旅程');
  entry.onclick=()=>openJourney(item);
  const preview=el('span','timeline-preview'), empty=el('span','timeline-placeholder');
  empty.append(icon('photo'));
  preview.append(empty);
  const unavailable=()=>empty.append(el('span','','沒有降落照片'));
  if(item.photo&&!missingPhotos.has(item.reference)) {
    const picture=el('img');picture.alt='';picture.loading='lazy';picture.decoding='async';
    picture.addEventListener('load',()=>{empty.hidden=true;},{once:true});
    picture.addEventListener('error',()=>{missingPhotos.add(item.reference);picture.remove();unavailable();},{once:true});
    picture.src=item.photo;
    preview.append(picture);
  } else unavailable();
  const copy=el('span','timeline-copy');
  copy.append(el('strong','',item.name),el('small','',item.country),
    el('small','timeline-time',(timeString(item.arrived,item.timezone)||'')+(item.timezone?' 目的地時間':' 降落')));
  entry.append(preview,copy,icon('arrow'));
  return entry;
}

const timelineItems = [];
const missingPhotos = new Set();
const taipei = 'Asia/Taipei';
let activeIndex=0, archive=null;
const globe = window.ExtendedGlobe(scrollToLanding);
const daysInTaipei = new Intl.DateTimeFormat('zh-TW',{timeZone:taipei,year:'numeric',month:'numeric',day:'numeric',weekday:'short'});
const fullDateInTaipei = new Intl.DateTimeFormat('zh-TW',{timeZone:taipei,year:'numeric',month:'numeric',day:'numeric'});
const chatThreads = new Map();
let chatStatus = null;
let serverClockOffset = 0;
let shareEnabled = true;
let shareTimer;
let shareRunning = false;
let sharesSent = 0;
const quietBeforeShare = 75_000;

function updateReplayClock() {
  const clock = $('replay-local-time');
  const timezone = archive?.item.timezone;
  const now = Date.now()+serverClockOffset;
  const shown = timezone ? timeString(now,timezone,true) : '';
  clock.hidden = !shown;
  if (shown) {
    clock.textContent='當地現在 '+shown;
    clock.dateTime=new Date(now).toISOString();
  }
}

function renderReplayChat(item) {
  const chat = chatThreads.get(item.id);
  $('replay-chat-controls').hidden = false;
  const note = chat.note;
  const source = note?.kind === 'current' ? '參考這趟的降落筆記'
    : note?.kind === 'previous' ? '參考 '+fullDateInTaipei.format(note.arrived)+' 的筆記'
    : note ? '依這趟航班續寫' : '';
  $('replay-chat-caption').textContent = ['AI 旅伴',source].filter(Boolean).join(' · ');
  const disabled = !chatStatus?.ready || !chat.historyReady || !Number.isFinite(item.lat) || Boolean(chat.pending);
  for (const id of ['replay-ask','replay-photo','replay-send','replay-message']) $(id).disabled = disabled;
  const shareButton=$('replay-share');
  shareButton.disabled=!chatStatus?.ready || !chat.historyReady || !item.timezone || !Number.isFinite(item.lat);
  shareButton.setAttribute('aria-pressed',String(shareEnabled));
  if ($('replay-message').value!==chat.draft) $('replay-message').value = chat.draft;
  $('replay-reload-history').hidden=!chat.historyError;
  $('replay-chat-feedback').textContent = chat.historyError || (chat.loadingHistory ? '正在讀取 Notion 紀錄…' : '')
    || chat.error || (chat.pending ? '正在回覆…' : '')
    || (chatStatus?.message || (!Number.isFinite(item.lat) ? '這趟航班沒有可供試聊的目的地。' : ''));
  const messages = $('replay-messages');
  const turns = chat.pending ? [...chat.turns,{role:'user',text:chat.pending}] : chat.turns;
  messages.replaceChildren(...turns.map((turn)=>{
    const mine = turn.role === 'user';
    const row = el('div',mine ? 'message mine' : 'message');
    const avatar = el('span','avatar');
    avatar.append(icon(mine ? 'user' : 'spark'));
    avatar.setAttribute('aria-hidden','true');
    const pack = el('div','pack'), bubble = el('div','bubble');
    bubble.append(el('p','',turn.text));
    if (turn.picture) bubble.append(photoCard(turn.picture));
    if (turn.pictureLoading) bubble.append(el('span','photo-label','照片生成中…'));
    if (turn.pictureError) {
      bubble.append(el('span','photo-label',turn.pictureError));
      if (turn.canGeneratePicture) {
        const retry=el('button','glass pill quick photo-retry','重試照片');
        retry.type='button';
        retry.onclick=()=>void loadReplayPicture(item,turn);
        bubble.append(retry);
      }
    }
    pack.append(el('div','metadata',mine ? '你' : turn.proactive ? 'AI 分身 · 主動分享' : 'AI 分身'),bubble);
    row.append(avatar,pack);
    return row;
  }));
  messages.scrollTop = messages.scrollHeight;
}

async function loadReplayPicture(item,turn) {
  if (!turn.canGeneratePicture || turn.pictureLoading || turn.picture) return;
  turn.pictureLoading=true;
  turn.pictureError='';
  if (archive.item.id===item.id) renderReplayChat(item);
  try {
    const response=await fetch('/api/extended/replay/picture',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({flight:item.id,recordId:turn.recordId}),
    });
    if (!response.ok) {
      const result=await response.json().catch(()=>null);
      turn.pictureError=result?.error || '照片沒傳成功，可以再試一次。';
      if (response.status===400 || response.status===404) turn.canGeneratePicture=false;
    } else {
      const picture=await response.blob();
      if (picture.type!=='image/jpeg' || !picture.size) throw new Error('Empty replay picture');
      turn.picture=URL.createObjectURL(picture);
    }
  } catch { turn.pictureError='照片沒傳成功，可以再試一次。'; }
  finally {
    turn.pictureLoading=false;
    if (archive.item.id===item.id) renderReplayChat(item);
  }
}

async function requestReplayTurn(item, input) {
  const {key=crypto.randomUUID(),...message}=input;
  const response=await fetch('/api/extended/replay/chat',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({flight:item.id,key,...message}),
  });
  const data=await response.json();
  if (!response.ok || typeof data.text!=='string' || !data.text.trim()) {
    throw new Error(data.error || '這次未能生成回覆，請再試一次。');
  }
  return data;
}

function appendReplayEntry(chat,data,restored=false) {
  if (chat.turns.some(turn=>turn.recordId===data.recordId)) return null;
  chat.note=data.note;
  if (data.message) chat.turns.push({role:'user',text:data.message,created:data.created});
  const reply={role:'assistant',text:data.text,created:data.created,recordId:data.recordId,
    proactive:data.proactive,picture:data.picture,canGeneratePicture:data.pictureRequested&&data.pictureAvailable};
  if (data.pictureRequested && !data.picture) {
    if (!reply.canGeneratePicture) reply.pictureError='這次沒有可生成的畫面。';
    else if (restored) reply.pictureError='這張照片還沒存進 Notion。';
  }
  chat.turns.push(reply);
  return reply.canGeneratePicture && !reply.picture ? reply : null;
}

async function loadReplayHistory(item) {
  const chat=chatThreads.get(item.id);
  if (chat.historyReady || chat.loadingHistory) return;
  chat.loadingHistory=true;
  chat.historyError='';
  renderReplayChat(item);
  try {
    const response=await fetch('/api/extended/replay/history?'+new URLSearchParams({flight:item.id}));
    const data=await response.json();
    if (!response.ok || !Array.isArray(data.entries)) throw new Error('Unable to read replay history');
    for (const entry of data.entries) appendReplayEntry(chat,entry,true);
    chat.historyReady=true;
    const lastUser=chat.turns.findLast(turn=>turn.role==='user');
    if (lastUser) chat.lastSent=lastUser.created-serverClockOffset;
    if (chat.turns.some(turn=>turn.proactive)) sharesSent=Math.max(1,sharesSent);
  } catch { chat.historyError='暫時讀不到 Notion 的試聊紀錄。'; }
  finally {
    chat.loadingHistory=false;
    if (archive.item===item) {
      renderReplayChat(item);
      scheduleReplayShare();
    }
  }
}

function shareDelay(first) {
  return first ? 60_000+Math.random()*60_000 : 9*60_000+Math.random()*10*60_000;
}

function scheduleReplayShare(delay=shareDelay(sharesSent===0)) {
  clearTimeout(shareTimer);
  const item=archive?.item;
  if (!shareEnabled || !chatStatus?.ready || document.hidden || !item?.timezone || !Number.isFinite(item.lat) ||
      !chatThreads.get(item.id).historyReady) return;
  shareTimer=setTimeout(()=>void shareReplayUpdate(),delay);
}

async function shareReplayUpdate() {
  if (!shareEnabled || document.hidden || !archive) return;
  const item=archive.item, chat=chatThreads.get(item.id);
  const sinceLastMessage=Date.now()-chat.lastSent;
  if (shareRunning || chat.pending || chat.draft.trim() || chat.turns.some(turn=>turn.pictureLoading) || sinceLastMessage<quietBeforeShare) {
    scheduleReplayShare(quietBeforeShare);
    return;
  }
  shareRunning=true;
  const length=chat.turns.length;
  try {
    const data=await requestReplayTurn(item,{mode:'update',includePicture:sharesSent===0 || Math.random()<.55});
    if (!shareEnabled || document.hidden || archive.item!==item || chat.pending || chat.draft.trim() || chat.turns.length!==length) return;
    const pictureTurn=appendReplayEntry(chat,data);
    sharesSent++;
    renderReplayChat(item);
    if (pictureTurn) void loadReplayPicture(item,pictureTurn);
  } catch {
    // An unsolicited share can wait until the next interval if generation fails.
  } finally {
    shareRunning=false;
    scheduleReplayShare(shareDelay(false));
  }
}

async function sendReplayMessage(text) {
  const item = archive.item, chat = chatThreads.get(item.id);
  const message = text.trim();
  if (!chatStatus?.ready || !chat.historyReady || chat.pending || !message) return;
  const key=chat.retry?.message===message ? chat.retry.key : crypto.randomUUID();
  chat.retry={message,key};
  chat.lastSent=Date.now();
  chat.pending = message;
  chat.draft = '';
  chat.error = '';
  renderReplayChat(item);
  let pictureTurn;
  try {
    const data=await requestReplayTurn(item,{message,key});
    pictureTurn=appendReplayEntry(chat,data);
    chat.retry=null;
  } catch(error) {
    chat.error = error instanceof TypeError ? '無法連接試聊，請再試一次。' : error.message;
    chat.draft = message;
  } finally {
    chat.pending = '';
    if (archive.item.id === item.id) renderReplayChat(item);
  }
  if (pictureTurn) void loadReplayPicture(item,pictureTurn);
}

function timelineDay(at) {
  const fields=Object.fromEntries(daysInTaipei.formatToParts(at).map((part)=>[part.type,part.value]));
  return {key:fields.year+'-'+fields.month+'-'+fields.day,title:fields.month+'月'+fields.day+'日',year:fields.year+' · '+fields.weekday};
}
function scrollToLanding() {
  const behavior=matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth';
  $('conversation').scrollIntoView({block:'start',behavior});
  $('chat-scroll').focus({preventScroll:true});
}
function renderTimeline() {
  const days=new Map();
  for(const item of timelineItems) {
    const date=timelineDay(item.arrived);
    if(!days.has(date.key)) days.set(date.key,{...date,items:[]});
    days.get(date.key).items.push(item);
  }
  $('timeline-days').replaceChildren(...[...days.values()].map((day)=>{
    const heading=el('h3','timeline-date',day.title);
    heading.append(el('small','',day.year));
    const entries=el('div','timeline-entries');
    entries.append(...day.items.map(makeEntry));
    const row=el('div','timeline-day');
    row.append(heading,entries);
    return row;
  }));
}
function choiceState() {
  for(const button of $('timeline-days').querySelectorAll('.timeline-entry')) {
    button.setAttribute('aria-pressed',String(button.dataset.reference===archive.item.reference));
  }
}

function routeDetails(item) {
  const route=el('div','route-meta');
  if(item.originName||item.departed) {
    const from=el('div','route-stop');
    from.append(el('small','','出發'),
      el('strong','',item.originName||''),
      el('small','',item.departed?timeString(item.departed,taipei,true)+' 台灣時間':''));
    route.append(from,icon('plane'));
  }
  const to=el('div','route-stop');
  to.append(
    el('small','','降落'),
    el('strong','',item.name),
    el('small','',timeString(item.arrived,item.timezone||taipei,true)+(item.timezone?' 當地時間':' 台灣時間')),
  );
  route.append(to);
  return route;
}
function openJourney(item, move=true) {
  activeIndex=timelineItems.indexOf(item);
  if(activeIndex<0) return;
  archive={item};
  updateReplayClock();
  const location=[item.name,item.country].filter(Boolean).join('・');
  const shownDate=fullDateInTaipei.format(item.arrived);
  $('chat-place').textContent=location;
  $('chat-date').firstElementChild.textContent=shownDate+' · 台灣時間';
  $('station-name').textContent=item.name;
  $('station-detail').textContent=timeString(item.arrived,item.timezone||taipei,true)+(item.timezone?' 當地時間降落':' 台灣時間降落');
  $('route-meta').replaceChildren(routeDetails(item));
  const holder=$('landing-photo');
  if(item.photo) {
    const figure=el('div','landing-card'), heading=el('h3');
    heading.append(icon('photo'),'這次降落的照片');
    figure.append(heading,photoCard(item.photo,true));
    holder.replaceChildren(figure);
  } else {
    holder.replaceChildren(el('p','empty-photo',item.photoState==='unavailable'?'這趟航班的照片未能取得。':'這趟航班沒有保存降落照片。'));
  }
  const older=$('older-landing'), newer=$('newer-landing');
  older.disabled=activeIndex>=timelineItems.length-1;
  newer.disabled=activeIndex<=0;
  $('replay-status').textContent=(activeIndex+1)+' / '+timelineItems.length;
  const mappable=Number.isFinite(item.lat)&&Number.isFinite(item.lon);
  const station=mappable?{...item,member:'P4',story:{text:timeString(item.arrived,item.timezone||taipei,true)+' 降落至'+item.name+'。'}}:null;
  $('station-card').disabled=false;
  $('station-card').onclick=()=>{ if(station) globe.focus(station);scrollToLanding(); };
  globe.set(station?[station]:[],station?.id);
  if(station) globe.focus(station);
  choiceState();
  renderReplayChat(item);
  if (chatThreads.get(item.id).historyReady) scheduleReplayShare();
  else {
    clearTimeout(shareTimer);
    void loadReplayHistory(item);
  }
  if(move) scrollToLanding();
}
$('older-landing').onclick=()=>openJourney(timelineItems[activeIndex+1],false);
$('newer-landing').onclick=()=>openJourney(timelineItems[activeIndex-1],false);
$('lightbox').querySelector('[data-close]').onclick=()=>$('lightbox').close();
const theme=$('theme');
function applyTheme(night) {
  document.body.dataset.theme=night?'night':'day';
  theme.replaceChildren(icon(night?'sun':'moon'));
  theme.setAttribute('aria-label',night?'切換日航配色':'切換夜航配色');
  globe.repaint();
}
theme.onclick=()=>applyTheme(document.body.dataset.theme!=='night');
$('replay-message').oninput=(event)=>{chatThreads.get(archive.item.id).draft=event.target.value;};
$('replay-composer').onsubmit=(event)=>{
  event.preventDefault();
  void sendReplayMessage($('replay-message').value);
};
$('replay-ask').onclick=()=>void sendReplayMessage('你現在在做什麼？');
$('replay-photo').onclick=()=>void sendReplayMessage('傳張照片給我看看。');
$('replay-reload-history').onclick=()=>void loadReplayHistory(archive.item);
$('replay-share').onclick=()=>{
  shareEnabled=!shareEnabled;
  renderReplayChat(archive.item);
  scheduleReplayShare();
};
document.addEventListener('visibilitychange',()=>scheduleReplayShare());
async function loadReplay() {
  try {
    const response = await fetch('/api/extended/replay/flights');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '暫時讀不到 P4 的旅程。');
    if (Number.isFinite(data.serverTime)) serverClockOffset=data.serverTime-Date.now();
    timelineItems.push(...data.items.map(row=>({...row,reference:row.id})));
    $('map-intro').textContent = timelineItems.length ? timelineItems.length+' 趟完成降落' : '目前沒有完成的航班。';
    if (!timelineItems.length) return;
    chatStatus={ready:data.ai,message:data.ai?'':'這個部署尚未啟用 AI。'};
    for (const item of timelineItems) chatThreads.set(item.id,{turns:[],draft:'',pending:'',error:'',note:null,lastSent:0,
      historyReady:false,loadingHistory:false,historyError:'',retry:null});
    renderTimeline();
    openJourney(timelineItems[0],false);
    setInterval(updateReplayClock,15_000);
    if (location.hash==='#replay-chat') requestAnimationFrame(()=>$('replay-chat').scrollIntoView());
  } catch (error) {
    $('map-intro').textContent=error.message || '暫時讀不到 P4 的旅程。';
    $('replay-chat-feedback').textContent='請重新整理，或確認已登入有權限的 Vercel 帳號。';
  }
}
void loadReplay();
