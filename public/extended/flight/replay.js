'use strict';

const $ = id => document.getElementById(id);
const api = '/api/extended/personal';
const taipei = 'Asia/Taipei';
const taipeiPosition = {lon:121.5654,lat:25.033};
const formatDay = new Intl.DateTimeFormat('en-US',{timeZone:taipei,month:'numeric',day:'numeric'});
const chat = {turns:[],draft:'',pending:'',retry:null,error:'',historyReady:false,historyLoading:false,historyError:''};
const stops = [];
const landingNotes = new Map();
const globe = window.ExtendedGlobe(openStopWindow,{trail:true,onCountry:openCountryWindow,onDrag:pausePlayback,onStory:openStory,onDraw:drawGlobeOverlays,bluePalette:true});
const quietBeforeShare = 75_000;
const regionNames = new Intl.DisplayNames('en-US',{type:'region'});
const takeoffTime = 320, landingTime = 180;

let current, selectedIndex=-1, aiReady=false, serverClockOffset=0, flightsLoading=false;
let shareEnabled=true, shareTimer, sharePending, lastSent=0;
let windowRequest=0, noteRequest=0, windowAnchor, windowStop, expandedStop, historyCursor, authenticated=false, researcher=false, sessionScope;
let trailPosition=0, paintedIndex=-1, paintedInFlight=false, settleFrame;
let playback;

function el(tag,className,text) {
  const node=document.createElement(tag);
  if (className) node.className=className;
  if (text !== undefined) node.textContent=text;
  return node;
}

function icon(name) {
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
  svg.setAttribute('class','icon');
  svg.setAttribute('aria-hidden','true');
  use.setAttribute('href','#i-'+name);
  svg.append(use);
  return svg;
}

function timeString(at,timezone,includeDay=false) {
  if (!timezone || !Number.isFinite(at)) return '';
  try {
    return new Intl.DateTimeFormat('en-US',{
      timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23',
      ...(includeDay?{month:'numeric',day:'numeric'}:{}),
    }).format(at);
  } catch { return ''; }
}

const englishPlace = value => window.SleepEnglishPlace?.(value) || value;
const placeName = item => window.SleepEnglishPlace?.(item.place || [item.name,item.country].filter(Boolean).join(', ')) || item.place || [item.name,item.country].filter(Boolean).join(', ');
const mappable = item => Number.isFinite(item?.lat) && Number.isFinite(item.lon);

function paintTrail(index,inFlight) {
  if (paintedIndex===index && paintedInFlight===inFlight) return;
  paintedIndex=index;
  paintedInFlight=inFlight;
  const visible=stops.slice(0,index+1).map((item,i)=>{
    const previous=stops[i-1];
    return {
      ...item,trailLabel:placeName(item),origin:previous?[previous.lon,previous.lat]:item.origin,
      trailOpacity:i===index&&!inFlight?1:.10+.45*((i+1)/(index+1))**1.85,
      story:i===index&&!inFlight?chat.turns.findLast(turn=>turn.role==='assistant' && turn.flight===item.stationId && !turn.locationMismatch):undefined,
    };
  });
  globe.set(visible,inFlight?undefined:stops[index].id);
}

function openStory(story) {
  if (!story) return;
  pausePlayback();
  const message=$('travel-message-'+story.id);
  if (message) {
    message.scrollIntoView({block:'nearest'});
    message.focus({preventScroll:true});
  }
}

function positionSlider(position) {
  trailPosition=position;
  const nearest=Math.round(position);
  $('trail-prev').disabled=nearest<=0;
  $('trail-next').disabled=nearest>=stops.length-1;
  const fraction=position/Math.max(1,stops.length-1);
  $('trail-slider').value=String(position);
  $('trail-scrubber').style.setProperty('--trail-position',fraction);
  $('trail-scrubber').style.setProperty('--trail-progress',fraction*100+'%');
}

function stepFlight(direction) {
  const index=Math.round(trailPosition)+direction;
  if (!stops[index]) return;
  stopPlayback();
  closeWindow();
  selectStop(index,true);
}

function selectStop(index,focus=false,immediate=false) {
  const stop=stops[index];
  if (!stop) return;
  cancelAnimationFrame(settleFrame);
  selectedIndex=index;
  positionSlider(index);
  const arrival=timeString(stop.arrived,stop.timezone,true) || formatDay.format(stop.arrived);
  $('journey-timeline').removeAttribute('data-flight');
  $('trail-place').textContent=placeName(stop);
  $('trail-place').title=placeName(stop);
  $('trail-time').textContent=arrival+' arrival';
  $('trail-slider').setAttribute('aria-valuetext',[placeName(stop),arrival+' arrival'].join(', '));
  $('trail-photo').hidden=!stop.photo;
  $('trail-feedback').textContent='';
  globe.endFlight();
  paintTrail(index,false);
  if (focus) globe.focus(stop,immediate);
}

function showFlight(index,progress,options) {
  const from=stops[index], to=stops[index+1];
  if (paintedIndex!==index || !paintedInFlight) {
    const route=from.name===to.name?[placeName(from),placeName(to)]:[from.name,to.name];
    $('journey-timeline').setAttribute('data-flight','');
    $('trail-place').textContent=route.join(' → ');
    $('trail-place').title=[placeName(from),placeName(to)].join(' → ');
    $('trail-time').textContent='In flight';
    $('trail-slider').setAttribute('aria-valuetext',route.join(' to ')+'，In flight');
    $('trail-photo').hidden=true;
    $('trail-feedback').textContent='';
  }
  selectedIndex=index;
  positionSlider(index+progress);
  paintTrail(index,true);
  globe.fly(from,to,progress,options);
}

function previewFlight(position) {
  const index=Math.floor(position), progress=position-index;
  if (!progress || !stops[index+1]) {
    selectStop(index,true,true);
    return;
  }
  showFlight(index,progress,{reverse:position<trailPosition});
}

function landAt(index) {
  stopPlayback();
  cancelAnimationFrame(settleFrame);
  const start=trailPosition, distance=Math.abs(index-start);
  if (!distance || distance>1 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    selectStop(index,true);
    return;
  }
  const began=performance.now(), duration=165+200*distance;
  function settle(now) {
    const progress=Math.min(1,(now-began)/duration);
    if (progress===1) {
      selectStop(index,true);
      return;
    }
    previewFlight(start+(index-start)*progress);
    settleFrame=requestAnimationFrame(settle);
  }
  settleFrame=requestAnimationFrame(settle);
}

function updatePlayButton() {
  const button=$('trail-play');
  const playing=Boolean(playback?.frame);
  button.toggleAttribute('data-playing',playing);
  button.querySelector('use').setAttribute('href',playing?'#i-pause':'#i-play');
  button.querySelector('span').textContent=playing?'Pause':playback?'Resume':'Play journey';
}

function pausePlayback() {
  if (!playback?.frame) return;
  cancelAnimationFrame(playback.frame);
  playback.frame=0;
  updatePlayButton();
}

function stopPlayback() {
  if (!playback) return;
  cancelAnimationFrame(playback.frame);
  playback=null;
  updatePlayButton();
}

function advancePlayback(now) {
  playback.elapsed+=Math.max(0,now-playback.lastFrame);
  playback.lastFrame=now;
  if (playback.elapsed>=playback.duration) {
    stopPlayback();
    selectStop(stops.length-1,true);
    return;
  }
  const leg=playback.legs.findLast(item=>item.start<=playback.elapsed);
  const elapsed=playback.elapsed-leg.start;
  if (elapsed>=takeoffTime+leg.flightTime) {
    if (trailPosition!==leg.index+1 || paintedInFlight) selectStop(leg.index+1);
  } else {
    const align=Math.min(1,elapsed/takeoffTime);
    const progress=Math.max(0,(elapsed-takeoffTime)/leg.flightTime);
    showFlight(leg.index,progress,{align});
  }
  playback.frame=requestAnimationFrame(advancePlayback);
}

function togglePlayback() {
  if (stops.length<2) return;
  if (playback?.frame) {
    pausePlayback();
    return;
  }
  if (!playback) {
    closeWindow();
    selectStop(0,true,true);
    let duration=0;
    const legs=stops.slice(1).map((to,index)=>{
      const from=stops[index];
      const distance=d3.geoDistance([from.lon,from.lat],[to.lon,to.lat]);
      const flightTime=560+Math.min(1050,distance*470);
      const leg={index,start:duration,flightTime};
      duration+=takeoffTime+flightTime+landingTime;
      return leg;
    });
    playback={legs,duration,elapsed:0};
  }
  playback.lastFrame=performance.now();
  playback.frame=requestAnimationFrame(advancePlayback);
  updatePlayButton();
}

function setMapStops(items) {
  const old=stops[selectedIndex]?.id;
  const followLatest=selectedIndex===stops.length-1;
  const mapped=items.filter(mappable).map(item=>({...item,name:englishPlace(item.name),country:englishPlace(item.country)})).sort((a,b)=>a.arrived-b.arrived);
  const changed=mapped.length!==stops.length || mapped.some((item,i)=>{
    const before=stops[i];
    return item.id!==before?.id || item.arrived!==before.arrived || item.lat!==before.lat || item.lon!==before.lon;
  });
  if (changed) stopPlayback();
  stops.splice(0,stops.length,...mapped);
  const slider=$('trail-slider');
  slider.max=String(Math.max(0,stops.length-1));
  slider.disabled=stops.length<2;
  $('trail-play').disabled=stops.length<2;
  $('trail-thumb').hidden=!stops.length;
  $('trail-latest').disabled=!stops.length;
  if (!stops.length) {
    positionSlider(0);
    cancelAnimationFrame(settleFrame);
    paintedIndex=selectedIndex=-1;
    globe.endFlight();
    globe.set([]);
    $('journey-timeline').removeAttribute('data-flight');
    $('trail-place').textContent='No flights yet';
    $('trail-time').textContent='';
    $('trail-photo').hidden=true;
    $('trail-start').textContent=$('trail-end').textContent='';
    $('trail-ticks').replaceChildren();
    return;
  }
  if (changed) {
    paintedIndex=-1;
    $('trail-ticks').replaceChildren(...stops.map((_,index)=>{
      const tick=el('span','trail-tick');
      tick.style.left=100*index/Math.max(1,stops.length-1)+'%';
      return tick;
    }));
  }
  $('trail-start').textContent=formatDay.format(stops[0].arrived);
  $('trail-end').textContent=formatDay.format(stops.at(-1).arrived);
  const selected=stops.findIndex(item=>item.id===old);
  const next=followLatest||selected<0 ? stops.length-1 : selected;
  if (changed || selectedIndex!==next) selectStop(next,!old||stops[next].id!==old);
}

function openStopWindow(id) {
  const index=stops.findIndex(stop=>stop.id===id);
  if (index<0) return;
  stopPlayback();
  selectStop(index,true);
  const stop=stops[index];
  showWindow(placeName(stop),stop.photo?[stop]:[],[stop.lon,stop.lat]);
}

function openCountryWindow(feature,clicked) {
  pausePlayback();
  const props=feature.properties||{};
  const region=[props.ISO_A2_EH,props.ISO_A2].find(code=>/^[A-Z]{2}$/.test(code||''));
  const name=(region && regionNames.of(region)) || props.NAME || props.NAME_ZH || 'This stop';
  const candidates=stops.slice(0,selectedIndex+1)
    .filter(stop=>stop.photo && d3.geoContains(feature,[stop.lon,stop.lat]))
    .map(stop=>({stop,distance:d3.geoDistance(clicked,[stop.lon,stop.lat])}))
    .sort((a,b)=>a.distance-b.distance||b.stop.arrived-a.stop.arrived)
    .map(({stop})=>stop);
  showWindow(name,candidates,clicked);
}

function drawGlobeOverlays(project,width,height) {
  const home=project([taipeiPosition.lon,taipeiPosition.lat]);
  const destination=mappable(current)?project([current.lon,current.lat]):null;
  const gap=home&&destination?Math.hypot(home[0]-destination[0],home[1]-destination[1]):Infinity;
  const homeMarker=$('position-taipei');
  homeMarker.toggleAttribute('data-nearby',gap<70);
  homeMarker.toggleAttribute('data-overlap',gap<8);
  positionMarker(homeMarker,home,width,height);
  positionMarker($('position-parallel'),destination,width,height);
  placeWindow(project,width,height);
}

function positionMarker(marker,point,width,height) {
  marker.hidden=!point || point[0]<6 || point[0]>width-6 || point[1]<22 || point[1]>height-28;
  if (marker.hidden) return;
  const [x,y]=point;
  marker.style.transform='translate('+x+'px,'+y+'px)';
  marker.dataset.edge=x<39?'left':x>width-39?'right':'';
}

function placeWindow(project,width,height) {
  if (!windowAnchor) return;
  const panel=$('country-window');
  const point=project(windowAnchor);
  if (!point || point[0]<0 || point[0]>width || point[1]<0 || point[1]>height) {
    panel.removeAttribute('data-positioned');
    return;
  }
  const [x,y]=point;
  const w=panel.offsetWidth,h=panel.offsetHeight;
  const top=y-h-12;
  if (top<4) {
    panel.removeAttribute('data-positioned');
    return;
  }
  const left=Math.max(5,Math.min(x-w/2,width-w-5));
  panel.style.transform='translate('+left+'px,'+top+'px)';
  panel.style.setProperty('--tether-x',(x-left)+'px');
  panel.setAttribute('data-positioned','');
}

function closeWindow() {
  windowAnchor=windowStop=undefined;
  windowRequest++;
  const panel=$('country-window');
  panel.hidden=true;
  panel.removeAttribute('data-positioned');
  $('country-window-view').replaceChildren();
}

function showWindow(title,candidates,anchor) {
  if (windowAnchor && d3.geoDistance(windowAnchor,anchor)<.008) { closeWindow();return; }
  const panel=$('country-window'), view=$('country-window-view');
  const trigger=$('country-window-expand'), status=$('country-window-status');
  const request=++windowRequest;
  windowAnchor=anchor;
  panel.removeAttribute('data-positioned');
  windowStop=candidates[0];
  trigger.disabled=true;
  trigger.setAttribute('aria-label',title+' window');
  status.textContent=candidates.length?'Loading…':'No photo';
  view.replaceChildren();
  panel.hidden=false;
  globe.repaint();

  function showCandidate(index) {
    if (request!==windowRequest || panel.hidden) return;
    const stop=candidates[index];
    if (!stop) {
      status.textContent='No photo';
      trigger.disabled=!windowStop;
      trigger.setAttribute('aria-label',title+' arrival record');
      return;
    }
    const photo=el('img');
    photo.alt='';
    photo.decoding='async';
    photo.onload=()=>{
      if (request!==windowRequest || panel.hidden) return;
      windowStop=stop;
      trigger.disabled=false;
      trigger.setAttribute('aria-label','Zoom in'+placeName(stop)+' window');
      status.textContent='';
      view.replaceChildren(photo);
    };
    photo.onerror=()=>showCandidate(index+1);
    photo.src=stop.photo;
  }
  if (candidates.length) showCandidate(0);
}

function showPhoto(url,stop) {
  const image=$('lightbox-image'), caption=$('lightbox-landing');
  expandedStop=stop;
  image.hidden=!url;
  image.alt=stop?placeName(stop)+' arrival view':'Photo shared by your parallel self';
  image.onerror=()=>{
    if (stop) image.hidden=true;
    else $('lightbox').close();
  };
  if (url) image.src=url;
  else image.removeAttribute('src');
  caption.hidden=!stop;
  if (stop) {
    $('country-window-title').textContent=placeName(stop);
    $('country-window-date').textContent=(timeString(stop.arrived,stop.timezone,true)||formatDay.format(stop.arrived))+' arrival';
  }
  if (!$('lightbox').open) $('lightbox').showModal();
}

function photoCard(url) {
  const wrap=el('div'),button=el('button','photo-card'),photo=el('img');
  button.type='button';
  button.setAttribute('aria-label','Enlarge travel photo');
  photo.alt='Photo from the journey';
  photo.loading='lazy';
  photo.decoding='async';
  photo.addEventListener('error',()=>wrap.replaceChildren(el('p','photo-label','Photo unavailable.')),{once:true});
  photo.src=url;
  button.append(photo,icon('expand'));
  button.onclick=()=>showPhoto(url);
  wrap.append(button,el('span','photo-label','AI-generated photo'));
  return wrap;
}

function updateReplayClock() {
  const clock=$('replay-local-time');
  const stay=$('replay-stay');
  const now=Date.now()+serverClockOffset;
  const shown=timeString(now,current?.timezone,true);
  clock.hidden=!shown;
  if (shown) {
    clock.textContent='Local time '+shown;
    clock.dateTime=new Date(now).toISOString();
  }
  const arrived=current?.arrived;
  stay.hidden=!Number.isFinite(arrived)||arrived>now;
  if (!stay.hidden) {
    const hours=Math.floor((now-arrived)/3_600_000), days=Math.floor(hours/24);
    const span=hours?[days?days+(days===1?' day':' days'):'',hours%24?hours%24+(hours%24===1?' hour':' hours'):''].filter(Boolean).join(' '):'Less than an hour';
    stay.textContent='Stayed '+span;
  }
}

function renderChat(forceScroll=false) {
  $('chat-place').textContent=current?placeName(current):'Waiting for your next arrival';
  updateReplayClock();
  const disabled=!aiReady || !chat.historyReady || !current || !mappable(current) || Boolean(chat.pending);
  for (const id of ['replay-ask','replay-photo','replay-send','replay-message']) $(id).disabled=disabled;
  for (const id of ['replay-ask','replay-photo','replay-composer','replay-share']) $(id).hidden=researcher;
  $('note-open').disabled=!current?.stationId || Boolean(chat.pending);
  $('older-chat').hidden=!historyCursor;
  $('older-chat').disabled=chat.historyLoading;
  $('replay-share').disabled=!aiReady || !chat.historyReady || !current?.timezone || !mappable(current);
  $('replay-share').setAttribute('aria-pressed',String(shareEnabled));
  $('replay-share').title=shareEnabled?'Pause automatic updates':'Enable automatic updates';
  if ($('replay-message').value!==chat.draft) $('replay-message').value=chat.draft;
  $('replay-reload-history').hidden=!chat.historyError;
  $('replay-chat-feedback').textContent=chat.historyError || (chat.historyLoading?'Loading messages…':'') ||
    chat.error || (chat.pending?'Replying…':'') || (researcher?'Researcher view':chat.historyReady && !aiReady?'AI is temporarily unavailable.':'');
  const scroll=$('chat-scroll'),messages=$('replay-messages');
  const wasAtEnd=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<80;
  const turns=[...chat.turns,...landingNotes.values()].sort((a,b)=>a.created-b.created);
  if (chat.pending) turns.push({role:'user',text:chat.pending,created:lastSent+serverClockOffset});
  const rows=[];
  if (!turns.length && chat.historyReady) rows.push(el('p','empty','No messages yet. Say hello to your parallel self.'));
  let previousStop;
  for (const turn of turns) {
    const place=turn.flight||turn.place;
    if (turn.place && place!==previousStop) {
      const date=Number.isFinite(turn.created)?formatDay.format(turn.created):'';
      rows.push(el('div','chat-marker',[date,englishPlace(turn.place)].filter(Boolean).join(' · ')));
      previousStop=place;
    }
    const isNote=turn.role==='note', mine=turn.role!=='assistant';
    const row=el('div',isNote?'message mine diary-message':mine?'message mine':'message'),avatar=el('span','avatar');
    if (turn.id) {
      row.id='travel-message-'+turn.id;
      row.tabIndex=-1;
    }
    avatar.append(icon(isNote?'note':mine?'user':'spark'));
    avatar.setAttribute('aria-hidden','true');
    const pack=el('div','pack'),bubble=el('div','bubble');
    if (turn.locationMismatch) bubble.append(el('span','note-label','This AI message’s location differs from the arrival record.'));
    bubble.append(el('p','',turn.text));
    if (turn.picture) bubble.append(photoCard(turn.picture));
    if (turn.pictureLoading) bubble.append(el('span','photo-label','Generating photo…'));
    if (turn.pictureError) {
      bubble.append(el('span','photo-label',turn.pictureError));
      if (turn.canGeneratePicture && turn.flight===current?.stationId) {
        const retry=el('button','glass pill quick photo-retry','Retry photo');
        retry.type='button';
        retry.onclick=()=>void loadReplayPicture(turn);
        bubble.append(retry);
      }
    }
    pack.append(el('div','metadata',isNote?'Arrival note · '+englishPlace(turn.place):mine?'You':turn.proactive?'Parallel self · Update':'Parallel self'),bubble);
    const timestamp=timeString(turn.created,taipei,true);
    if (timestamp) {
      const time=el('time','message-time',timestamp);
      time.dateTime=new Date(turn.created).toISOString();
      time.title='Taipei time';
      pack.append(time);
    }
    row.append(avatar,pack);
    rows.push(row);
  }
  messages.replaceChildren(...rows);
  if (forceScroll || wasAtEnd) scroll.scrollTop=scroll.scrollHeight;
}

async function request(path, body) {
  const headers=sessionScope?{'X-Extended-Scope':sessionScope}:{};
  const response=await fetch(api+path,body===undefined?{cache:'no-store',headers}:{
    method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body),
  });
  const result=await response.json().catch(()=>({}));
  if (result.sessionChanged || (response.status===401 && authenticated)) location.reload();
  if (!response.ok) throw new Error(result.error||'Unable to connect to your journey.');
  return result;
}

function mergeMessages(messages, station, place) {
  const existing=new Map(chat.turns.map(turn=>[turn.id,turn]));
  for (const message of messages) {
    if (message.noteMessage) continue;
    const turn=existing.get(message.id)||{};
    Object.assign(turn,{
      id:message.id,role:message.kind==='human'?'user':'assistant',text:message.text,
      flight:station,place,created:message.created,proactive:message.proactive,
      picture:message.photo,locationMismatch:message.locationMismatch,
      canGeneratePicture:message.pictureRequested && message.sceneAvailable && !message.locationMismatch,
    });
    if (message.photo) turn.pictureError='';
    else if (message.pictureRequested && !turn.pictureLoading && !turn.pictureError) {
      turn.pictureError=message.sceneAvailable?'Photo not generated yet.':'There is no scene to photograph this time.';
    }
    existing.set(turn.id,turn);
  }
  chat.turns=[...existing.values()].sort((a,b)=>a.created-b.created);
  if (selectedIndex>=0 && !paintedInFlight && stops[selectedIndex]?.stationId===station) {
    paintedIndex=-1;
    paintTrail(selectedIndex,false);
  }
}

function mergeLandingNote(reference,note,station,place) {
  if (note) landingNotes.set(reference,{...note,role:'note',flight:station||reference,place});
  else landingNotes.delete(reference);
}

async function loadReplayPicture(turn) {
  if (turn.pictureLoading || turn.picture || !turn.canGeneratePicture || turn.flight!==current?.stationId) return;
  turn.pictureLoading=true;
  turn.pictureError='';
  renderChat();
  try {
    const data=await request('/photo',{station:turn.flight,id:turn.id});
    mergeMessages(data.messages,turn.flight,turn.place);
  } catch (error) { turn.pictureError=error.message; }
  finally { turn.pictureLoading=false;renderChat(); }
}

async function requestReplayTurn({message, key=crypto.randomUUID(), action='chat', pictureRequested=false}) {
  const station=current?.stationId, place=current && placeName(current);
  const {messages}=await request('/turn',{action,key,station,text:message,pictureRequested});
  mergeMessages(messages,station,place);
  return chat.turns.find(turn=>turn.id===key+'-ai' && turn.canGeneratePicture && !turn.picture);
}

async function sendReplayMessage(raw) {
  const message=raw.trim();
  if (!aiReady || !chat.historyReady || chat.pending || !message) return;
  const key=chat.retry?.message===message ? chat.retry.key : crypto.randomUUID();
  chat.retry={message,key};
  chat.pending=message;
  chat.draft='';
  chat.error='';
  lastSent=Date.now();
  renderChat(true);
  let picture;
  try {
    await sharePending?.catch(()=>{});
    picture=await requestReplayTurn({message,key,pictureRequested:/(?:照片|相片|拍一張|拍張|生圖|圖片|photo|picture)/iu.test(message)});
    chat.retry=null;
  } catch (error) {
    chat.error=error instanceof TypeError?'Unable to connect to chat. Please try again.':error.message;
    chat.draft=message;
  } finally { chat.pending='';renderChat(true); }
  if (picture) void loadReplayPicture(picture);
}

function scheduleShare(delay=45_000+Math.random()*45_000) {
  clearTimeout(shareTimer);
  if (!shareEnabled || !aiReady || !chat.historyReady || document.hidden || !current?.timezone || !mappable(current)) return;
  const latest=chat.turns.findLast(turn=>turn.proactive && turn.flight===current.stationId);
  const now=Date.now()+serverClockOffset;
  const remaining=latest?latest.created+9*60_000+Math.random()*7*60_000-now:0;
  shareTimer=setTimeout(()=>void shareUpdate(),Math.max(delay,remaining));
}

async function shareUpdate() {
  if (!shareEnabled || !aiReady || document.hidden || !current) return;
  if (sharePending || chat.pending || chat.draft.trim() || chat.turns.some(turn=>turn.pictureLoading) || Date.now()-lastSent<quietBeforeShare) {
    scheduleShare(quietBeforeShare);
    return;
  }
  sharePending=requestReplayTurn({action:'update',pictureRequested:!chat.turns.some(turn=>turn.proactive && turn.picture && turn.flight===current?.stationId)}).then(picture=>{
    renderChat();
    if (picture) void loadReplayPicture(picture);
  });
  try { await sharePending; }
  catch {
    // An update that fails to save can wait until the next interval.
  } finally { sharePending=null;scheduleShare(90_000); }
}

async function loadHistory(older=false) {
  if (!authenticated || chat.historyLoading || (older?!historyCursor:chat.historyReady)) return;
  chat.historyLoading=true;
  chat.historyError='';
  const scroller=$('chat-scroll'), previousHeight=scroller.scrollHeight;
  renderChat();
  try {
    const {groups,next}=await request('/history'+(older?'?cursor='+encodeURIComponent(historyCursor):''));
    for (const group of groups) {
      mergeLandingNote(group.reference,group.note,group.station,group.place);
      mergeMessages(group.messages,group.station||group.reference,group.place);
    }
    historyCursor=next;
    chat.historyReady=true;
    const latestUser=chat.turns.findLast(turn=>turn.role==='user');
    if (latestUser) lastSent=latestUser.created-serverClockOffset;
  } catch (error) { chat.historyError=error.message; }
  finally {
    chat.historyLoading=false;
    renderChat(!older);
    if (older) scroller.scrollTop+=Math.max(0,scroller.scrollHeight-previousHeight);
    scheduleShare();
  }
}

async function loadFlights() {
  if (!authenticated || flightsLoading) return;
  flightsLoading=true;
  try {
    const data=await request('/flights');
    const first=!current;
    const changed=current?.stationId!==data.items[0]?.stationId;
    aiReady=data.ai;
    setMapStops(data.items);
    current=data.items[0] ? {...data.items[0],name:englishPlace(data.items[0].name),country:englishPlace(data.items[0].country)} : undefined;
    serverClockOffset=data.serverTime-Date.now();
    const parallel=$('focus-parallel');
    parallel.disabled=!mappable(current);
    $('parallel-position').textContent=parallel.disabled?'Parallel you':'Parallel you · '+current.name;
    parallel.setAttribute('aria-label',parallel.disabled?'View your parallel self':'View your parallel self, '+placeName(current));
    if (first && !parallel.disabled) {
      const [lon,lat]=d3.geoInterpolate([taipeiPosition.lon,taipeiPosition.lat],[current.lon,current.lat])(.5);
      globe.focus({lon,lat});
    } else globe.repaint();
    renderChat();
    if (changed) scheduleShare();
  } catch (error) { $('trail-feedback').textContent=error.message; }
  finally { flightsLoading=false; }
}

async function openNote(item,readOnly=researcher) {
  if (!item?.reference) return;
  const version=++noteRequest;
  const feedback=$('note-feedback'), form=$('note-form');
  const submit=form.querySelector('[type=submit]'), textarea=$('note-text');
  feedback.textContent='';
  textarea.value='';
  textarea.readOnly=true;
  submit.hidden=readOnly;
  submit.disabled=true;
  $('note-help').hidden=readOnly;
  $('note-label').textContent=readOnly?'Note from this stop':'What would you like to remember?';
  $('note-destination').textContent=placeName(item);
  $('note').showModal();
  try {
    const {note}=await request('/journey?ref='+encodeURIComponent(item.reference));
    if (version!==noteRequest || !$('note').open) return;
    textarea.value=note;
    textarea.placeholder=readOnly?'No arrival note for this stop.':'What would you like to remember from today?';
    textarea.readOnly=readOnly;
    submit.disabled=readOnly;
    form.onsubmit=async event=>{
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled=true;
      try {
        const saved=await request('/note',{station:item.stationId,previous:note,note:textarea.value});
        mergeLandingNote(item.reference,saved.noteEntry,item.stationId,placeName(item));
        renderChat(true);
      } catch (error) { feedback.textContent=error.message;submit.disabled=false;return; }
      $('note').close();
      if (aiReady && current?.stationId===item.stationId && textarea.value.trim()) {
        try { await requestReplayTurn({action:'note'});renderChat(true); }
        catch (error) { chat.error='Note saved. '+error.message;renderChat(); }
      }
    };
  } catch (error) { if (version===noteRequest) feedback.textContent=error.message; }
}

async function connect() {
  authenticated=true;
  $('account').lastElementChild.textContent='Sign out';
  await loadFlights();
  await loadHistory();
}

async function loadResearcherPassengers() {
  const select=$('researcher-passenger'), feedback=$('researcher-feedback');
  const placeholder=el('option','','Loading passengers…');
  placeholder.value='';
  select.disabled=true;
  select.replaceChildren(placeholder);
  $('researcher-retry').hidden=true;
  feedback.textContent='';
  try {
    const {passengers}=await request('/researcher/passengers');
    placeholder.textContent=passengers.length?'Choose a name…':'No passengers yet';
    const nameCounts=new Map();
    for (const {name} of passengers) nameCounts.set(name,(nameCounts.get(name)||0)+1);
    for (const {id,name} of passengers) {
      const label=name ? (nameCounts.get(name)>1?name+' · '+id:name) : id;
      const option=el('option','',label);
      option.value=id;
      select.append(option);
    }
    select.disabled=!passengers.length;
    if ($('researcher').open && passengers.length && document.activeElement===$('researcher').querySelector('.close')) select.focus();
  } catch (error) {
    feedback.textContent=error.message;
    placeholder.textContent='Could not load passenger list';
    $('researcher-retry').hidden=false;
  }
}

function openResearcher() {
  $('researcher-feedback').textContent='';
  $('researcher-login').hidden=researcher;
  $('researcher-select').hidden=!researcher;
  if ($('login').open) $('login').close();
  $('researcher').showModal();
  if (researcher) void loadResearcherPassengers();
}
$('researcher-open').onclick=openResearcher;
$('researcher-switch').onclick=openResearcher;
$('researcher-retry').onclick=loadResearcherPassengers;
$('researcher-login').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget, submit=event.submitter, feedback=$('researcher-feedback');
  submit.disabled=true;
  feedback.textContent='';
  try {
    await request('/researcher/session',Object.fromEntries(new FormData(form)));
    form.reset();
    researcher=true;
    $('researcher-login').hidden=true;
    $('researcher-select').hidden=false;
    $('researcher-switch').hidden=false;
    $('account').lastElementChild.textContent='Sign out';
    await loadResearcherPassengers();
  } catch (error) { feedback.textContent=error.message; }
  finally { submit.disabled=false; }
};
$('researcher-passenger').onchange=async event=>{
  const select=event.currentTarget, feedback=$('researcher-feedback');
  if (!select.value) return;
  select.disabled=true;
  feedback.textContent='Loading journey…';
  try {
    await request('/researcher/select',{passenger:select.value});
    location.reload();
  } catch (error) {
    select.value='';
    select.disabled=false;
    feedback.textContent=error.message;
  }
};

$('account').onclick=async ()=>{
  if (!authenticated && !researcher) { $('login').showModal();return; }
  try { await request('/logout',{});location.reload(); }
  catch (error) { $('trail-feedback').textContent=error.message; }
};
$('login-form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget, submit=event.submitter, feedback=$('login-feedback');
  submit.disabled=true;
  feedback.textContent='';
  try {
    const {scope}=await request('/session',Object.fromEntries(new FormData(form)));
    sessionScope=scope;
    form.reset();
    $('login').close();
    await connect();
  } catch (error) { feedback.textContent=error.message; }
  finally { submit.disabled=false; }
};
for (const button of document.querySelectorAll('[data-close="login"],[data-close="note"],[data-close="researcher"]')) {
  button.onclick=()=>$(button.dataset.close).close();
}
$('note-open').onclick=()=>void openNote(current);
$('window-note').onclick=()=>void openNote(expandedStop,true);
$('country-window-expand').onclick=()=>{
  if (!windowStop) return;
  showPhoto($('country-window-view').querySelector('img')?.src, windowStop);
};
$('older-chat').onclick=()=>void loadHistory(true);

$('trail-slider').oninput=event=>{
  stopPlayback();
  cancelAnimationFrame(settleFrame);
  previewFlight(Number(event.target.value));
};
$('trail-slider').onchange=event=>landAt(Math.round(Number(event.target.value)));
$('trail-slider').onkeydown=event=>{
  let index=Math.round(trailPosition);
  switch (event.key) {
    case 'ArrowLeft': case 'ArrowDown': index--;break;
    case 'ArrowRight': case 'ArrowUp': index++;break;
    case 'PageDown': index-=5;break;
    case 'PageUp': index+=5;break;
    case 'Home': index=0;break;
    case 'End': index=stops.length-1;break;
    default: return;
  }
  event.preventDefault();
  landAt(Math.max(0,Math.min(stops.length-1,index)));
};
$('trail-play').onclick=togglePlayback;
$('trail-prev').onclick=()=>stepFlight(-1);
$('trail-next').onclick=()=>stepFlight(1);
$('focus-taipei').onclick=()=>{
  stopPlayback();
  closeWindow();
  selectStop(Math.round(trailPosition));
  globe.focus(taipeiPosition);
};
function focusLatestLanding() {
  stopPlayback();
  closeWindow();
  selectStop(stops.length-1,true);
}
$('focus-parallel').onclick=focusLatestLanding;
$('trail-latest').onclick=focusLatestLanding;
$('trail-photo').onclick=()=>openStopWindow(stops[selectedIndex]?.id);
document.addEventListener('keydown',event=>{
  if (event.key==='Escape' && !document.querySelector('dialog[open]') && !$('country-window').hidden) closeWindow();
});
$('lightbox').querySelector('[data-close]').onclick=()=>$('lightbox').close();
$('theme').onclick=()=>{
  const night=document.body.dataset.theme!=='night';
  document.body.dataset.theme=night?'night':'day';
  document.querySelector('meta[name=theme-color]').content=night?'#0b1821':'#eef4f5';
  $('theme').replaceChildren(icon(night?'sun':'moon'));
  $('theme').setAttribute('aria-label',night?'Switch to day mode':'Switch to night mode');
  globe.repaint();
};
$('replay-message').oninput=event=>{chat.draft=event.target.value;};
$('replay-composer').onsubmit=event=>{event.preventDefault();void sendReplayMessage($('replay-message').value);};
$('replay-ask').onclick=()=>void sendReplayMessage('What are you doing right now?');
$('replay-photo').onclick=()=>void sendReplayMessage('Send me a photo of what you see.');
$('replay-reload-history').onclick=()=>{void loadFlights();void loadHistory();};
$('replay-share').onclick=()=>{shareEnabled=!shareEnabled;renderChat();scheduleShare();};
document.addEventListener('visibilitychange',()=>{
  scheduleShare();
  if (document.hidden) pausePlayback();
  else void loadFlights();
});

void request('/status').then(result=>{
  $('account').disabled=!result.available;
  $('researcher-open').hidden=!result.researcherAvailable;
  researcher=result.researcher;
  sessionScope=result.scope;
  $('researcher-switch').hidden=!researcher;
  if (result.authenticated) return connect();
  if (researcher) {
    $('account').lastElementChild.textContent='Sign out';
    $('trail-place').textContent='Select a passenger to view their journey';
    openResearcher();
    return;
  }
  $('trail-place').textContent='Connect your journey to view your trail';
  $('chat-place').textContent='Connect your journey to start chatting';
  if (result.available && !$('login').open) $('login').showModal();
  else if (!result.available) $('trail-feedback').textContent='Journey unavailable right now.';
}).catch(error=>{ $('trail-feedback').textContent=error.message; });
setInterval(updateReplayClock,15_000);
setInterval(()=>{if(!document.hidden) void loadFlights();},120_000);
