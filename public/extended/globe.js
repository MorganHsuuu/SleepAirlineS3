window.ExtendedGlobe = function (select, {trail:journeyTrail=false,onCountry,onDrag,onStory,onDraw,bluePalette=false}={}) {
  const canvas = document.querySelector('#earth');
  const world = canvas.parentElement;
  const ctx = canvas.getContext('2d');
  const pins = document.querySelector('#pins');
  const note = document.querySelector('#map-note');
  const aircraft = journeyTrail && document.querySelector('#route-aircraft');
  const projection = d3.geoOrthographic().clipAngle(90).precision(.55);
  const path = d3.geoPath(projection, ctx);
  const sphere = { type: 'Sphere' };
  const grid = d3.geoGraticule().step(journeyTrail?[30,30]:[15,15])();
  const home = [121.5654, 25.033];
  const start = [-93, -29];
  let rotation = start.slice();
  let countries, features, selected, drag, frame, animation, flight;
  let stations = [], elements = new Map(), zoom = 1;
  let width = 1, height = 1, ratio = 1;
  let edgeFade = '';

  // The bundled Natural Earth GeoJSON uses RFC 7946 winding. D3 expects the reverse.
  fetch('/countries.geojson').then((r) => {
    if (!r.ok) throw new Error('map');
    return r.json();
  }).then((data) => {
    features = data.features.filter((f) => f.geometry).map((f) => {
      const g = f.geometry;
      if (d3.geoArea(f) > 2 * Math.PI) {
        for (const p of (g.type === 'Polygon' ? [g.coordinates] : g.coordinates)) {
          for (const ring of p) ring.reverse();
        }
      }
      return f;
    });
    countries = { type:'FeatureCollection', features };
    request();
  }).catch(() => {});

  function request() {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; draw(); });
  }
  function shape(feature, fill, stroke, lineWidth = 1) {
    ctx.beginPath();
    path(feature);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineWidth; ctx.stroke(); }
  }
  function softenVerticalEdges(radius, centerY) {
    const depth = Math.min(76, height * .18);
    const feather = (clearance) => {
      // Leave the full globe intact and feather in as it approaches the viewport edge.
      const amount = Math.max(0, Math.min(1, (8 - clearance) / (height * .12)));
      return Math.round(depth * amount * amount * (3 - 2 * amount));
    };
    const top = feather(centerY - radius);
    const bottom = feather(height - centerY - radius);
    const key = top + ':' + bottom;
    if (key === edgeFade) return;
    edgeFade = key;
    world.style.setProperty('--earth-fade-top', top + 'px');
    world.style.setProperty('--earth-fade-bottom', bottom + 'px');
  }
  function drawFlight(show, night) {
    if (!aircraft) return;
    if (!flight) {
      aircraft.hidden = true;
      return;
    }
    const {origin,destination,interpolate,progress,reverse}=flight;
    const position=interpolate(progress);
    ctx.save();
    ctx.lineCap='round';
    ctx.setLineDash([2,5]);
    shape({type:'LineString',coordinates:[position,destination]},null,night?'#f2d9bb91':'#89627694',1.1);
    ctx.setLineDash([]);
    ctx.shadowColor=night?'#ffbd8ebf':'#b9847b8c';
    ctx.shadowBlur=11;
    shape({type:'LineString',coordinates:[origin,position]},null,night?'#ffe2bd':'#a36462',2);
    ctx.restore();

    const [px,py]=projection(position);
    aircraft.hidden=!show(position) || px<0 || px>width || py<0 || py>height;
    if (aircraft.hidden) return;
    const behind=projection(interpolate(Math.max(0,progress-.004)));
    const ahead=projection(interpolate(Math.min(1,progress+.004)));
    // The drawing points right. Align that axis with the projected route tangent.
    const heading=Math.atan2(ahead[1]-behind[1],ahead[0]-behind[0])+(reverse?Math.PI:0);
    aircraft.style.left=px+'px';
    aircraft.style.top=py+'px';
    aircraft.style.transform='translate(-50%,-50%) rotate('+heading+'rad)';
  }
  function draw() {
    const x = width / 2, y = height / 2 + 1;
    const r = Math.max(1, Math.min(width * .402, height * .45) * zoom);
    softenVerticalEdges(r, y);
    projection.scale(r).translate([x,y]).rotate(rotation);
    ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.clearRect(0,0,width,height);
    const night = document.body.dataset.theme === 'night';
    // Subtle seed-fixed stars behind the sphere.
    for (let i=0;i<(journeyTrail?52:112);i++) {
      const sx=(i*167+17)%Math.max(1,width), sy=(i*79+9)%Math.max(1,height);
      ctx.fillStyle = night ? (journeyTrail?'#b9c8ed41':i%9===0?'#f2dcffbf':'#d5c8fa48') : (i%9===0?'#ffffffea':'#fff9');
      ctx.fillRect(sx,sy,i%9===0?1.5:1,i%9===0?1.5:1);
    }
    ctx.save();
    ctx.shadowColor=bluePalette?(night?'#73b3cb80':'#7aa6b87d'):(night?'#a48ce291':'#9f91d883');ctx.shadowBlur=37;
    shape(sphere,bluePalette?(night?'#213b4b':'#bfd8e3'):(night?'#333256':'#becbf0'),night?(bluePalette?'#e3f4ff70':'#e3d2ff70'):'#ffffff91');
    ctx.restore();

    const light = ctx.createRadialGradient(x-r*.35,y-r*.39,r*.06,x,y,r*1.13);
    if (bluePalette) {
      light.addColorStop(0,night?'#2b5269':'#f3fafc');
        light.addColorStop(.62,night?'#163243':'#c5dee9');
      light.addColorStop(1,night?'#0b2331':'#9ab9cd');
    } else {
      light.addColorStop(0,night?(journeyTrail?'#283750':'#565886'):'#f2f4ff');
      light.addColorStop(.62,night?(journeyTrail?'#121e35':'#323b63'):'#c9dbfa');
      light.addColorStop(1,night?(journeyTrail?'#0a1327':'#1b2448'):'#a9b7e0');
    }
    shape(sphere,light);
    const terrain = ctx.createLinearGradient(x-r,y-r,x+r,y+r);
    if (bluePalette) {
      terrain.addColorStop(0,night?'#829ca8':'#fffbef');
        terrain.addColorStop(.52,night?'#527382':'#eee9d9');
      terrain.addColorStop(1,night?'#32505f':'#d5dbd1');
    } else {
      terrain.addColorStop(0,night?(journeyTrail?'#64718f':'#aaa1d0'):'#fffaff');
      terrain.addColorStop(.52,night?(journeyTrail?'#485777':'#777bab'):'#f2eeff');
      terrain.addColorStop(1,night?(journeyTrail?'#2c3855':'#515580'):'#cbc9ef');
    }
    if (countries) shape(countries,terrain);
    if (features) {
      ctx.beginPath();
      for (const feature of features) path(feature);
      ctx.lineWidth=.65;ctx.strokeStyle=bluePalette?(night?'#dcf1f149':'#44637243'):(night?'#ddd0ff45':'#8276ac54');ctx.stroke();
    }
    shape(grid,null,bluePalette?(night?'#abcdd42b':'#4a778541'):night?(journeyTrail?'#a2aec525':'#e6d9ff3d'):'#756db03b',.64);

    const shade=ctx.createLinearGradient(x-r,y-r,x+r*.9,y+r*.9);
    shade.addColorStop(0,bluePalette?(night?'#d4f5ff24':'#ffffff82'):night?'#ffe1ff29':'#ffffff8c');shade.addColorStop(.48,'#fff0');shade.addColorStop(.8,bluePalette?(night?'#071b2b3a':'#f5dfb722'):night?'#140c2840':'#eaa1bf18');shade.addColorStop(1,bluePalette?(night?'#0b1c3180':'#3d687444'):night?'#22183d80':'#65509443');
    shape(sphere,shade,bluePalette?(night?'#c2e7eea3':'#ffffffec'):night?'#e0d0ff8a':'#ffffffdc',1.25);

    const center=projection.invert([x,y]);
    const show = (coord) => center && d3.geoDistance(center,coord) < 1.54;
    ctx.save();
    if (journeyTrail) ctx.lineCap='round';
    for (const stop of stations) {
      const coord=[stop.lon,stop.lat];
      if (!stop.origin) continue;
      const active=stop.id===selected;
      const trail=Number.isFinite(stop.trailOpacity);
      ctx.setLineDash(trail?[]:[3,5]);
      ctx.globalAlpha=trail?stop.trailOpacity:1;
      const line={type:'LineString',coordinates:[stop.origin,coord]};
      if (trail && active) {
        const gradient=ctx.createLinearGradient(...projection(stop.origin),...projection(coord));
        gradient.addColorStop(0,night?'#c9977966':'#b8777566');
        gradient.addColorStop(.48,night?'#ffd2a4':'#ab625e');
        gradient.addColorStop(1,night?'#ffe3c3':'#965957');
        ctx.shadowColor=night?'#f8b88898':'#b7766c75';
        ctx.shadowBlur=8;
        shape(line,null,gradient,1.65);
        ctx.shadowBlur=0;
      } else {
        shape(line,null,active?(night?'#ffcbb3':'#9f476b'):(bluePalette?(night?'#afcdd7':'#537888'):(night?'#b5c6ed':'#665896')),trail?1:active?1.4:.95);
      }
    }
    ctx.restore();
    drawFlight(show,night);
    if (stations.some((stop) => stop.origin?.[0]===home[0] && stop.origin?.[1]===home[1]) && show(home)) {
      const point=projection(home);
      ctx.beginPath();ctx.arc(...point,3,0,Math.PI*2);ctx.fillStyle=night?'#f5e2ffd0':'#7562b5';ctx.fill();
    }
    note.hidden = true;
    for (const stop of stations) {
      const node=elements.get(stop.id);
      const coord=[stop.lon,stop.lat], [px,py]=projection(coord);
      node.hidden = !show(coord) || px<0 || px>width-18 || py<12 || py>height-16;
      const active=stop.id===selected;
      node.classList.toggle('selected',active);
      node.setAttribute('aria-pressed',String(active));
      node.style.left=px+'px';node.style.top=py+'px';
      if (active && !node.hidden && stop.story && py > 76) {
        note.hidden=false;
        const bounds=note.getBoundingClientRect();
        const left=Math.max(4,Math.min(px-15,width-bounds.width-4));
        const top=py-bounds.height-17;
        if (onStory && top<4) { note.hidden=true;continue; }
        note.style.left=left+'px';
        note.style.top=Math.max(2,top)+'px';
        if (onStory) note.style.setProperty('--note-anchor',(px-left)+'px');
      }
    }
    onDraw?.(coord=>show(coord)?projection(coord):null,width,height);
  }
  function resize() {
    const rect=canvas.getBoundingClientRect();
    width=Math.max(1,Math.round(rect.width)); height=Math.max(1,Math.round(rect.height));
    ratio=Math.min(2,window.devicePixelRatio||1);
    canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
    request();
  }
  new ResizeObserver(resize).observe(canvas);
  function countryAt(clientX,clientY) {
    if (!features) return;
    const bounds=canvas.getBoundingClientRect();
    const point=[clientX-bounds.left,clientY-bounds.top];
    const center=projection.translate();
    if (Math.hypot(point[0]-center[0],point[1]-center[1])>=projection.scale()) return;
    const coordinates=projection.invert(point);
    const country=features.find(feature=>d3.geoContains(feature,coordinates));
    if (country) onCountry(country,coordinates);
  }

  const tapSlop=7;
  canvas.addEventListener('pointerdown',(event) => {
    if (drag || event.button!==0) return;
    cancelAnimationFrame(animation);
    drag={ id:event.pointerId, x:event.clientX, y:event.clientY, moved:false };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove',(event) => {
    if (drag?.id!==event.pointerId) return;
    const deltaX=event.clientX-drag.x, deltaY=event.clientY-drag.y;
    if (onCountry && !drag.moved && Math.hypot(deltaX,deltaY)<tapSlop) return;
    if (!drag.moved) onDrag?.();
    drag.moved=true;
    rotation=[rotation[0]+deltaX*.31/zoom,Math.max(-83,Math.min(83,rotation[1]-deltaY*.31/zoom))];
    Object.assign(drag,{ x:event.clientX, y:event.clientY });
    request();
  });
  canvas.addEventListener('pointerup',(event)=>{
    if (drag?.id!==event.pointerId) return;
    const tap=!drag.moved && Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<tapSlop;
    drag=null;
    if (tap && onCountry) countryAt(event.clientX,event.clientY);
  });
  for (const name of ['pointercancel','lostpointercapture']) {
    canvas.addEventListener(name,(event) => { if (drag?.id===event.pointerId) drag=null; });
  }
  function nearestLongitude(point,reference) {
    return reference+((((point-reference+180)%360)+360)%360-180);
  }
  function focus(point,immediate=false) {
    cancelAnimationFrame(animation);
    const nearLon=nearestLongitude(point[0],rotation[0]);
    if (immediate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      rotation=[nearLon,point[1]];request();return;
    }
    const [a,b]=rotation, now=performance.now();
    function next(at) {
      const f=Math.min(1,(at-now)/540), k=1-(1-f)**3;
      rotation=[a+(nearLon-a)*k,b+(point[1]-b)*k];request();
      if (f<1) animation=requestAnimationFrame(next);
    }
    animation=requestAnimationFrame(next);
  }
  function viewFor([lon,lat]) {
    return [-lon,-Math.max(-67,Math.min(67,lat))];
  }
  function focusLocation({lon,lat},immediate) {
    focus(viewFor([lon,lat]),immediate);
  }
  document.querySelectorAll('[data-globe]').forEach((button) => button.addEventListener('click',() => {
    const action=button.dataset.globe;
    if (action==='reset') { zoom=1;focus(start); }
    else { zoom=Math.min(1.6,Math.max(.77,zoom*(action==='in'?1.14:1/1.14)));request(); }
  }));
  note.addEventListener('click',() => {
    if (onStory) onStory(stations.find(stop=>stop.id===selected)?.story);
    else select(selected,false,true);
  });
  return {
    repaint: request,
    set(data,id) {
      stations=data;
      selected=id;
      for (const [key,node] of elements) {
        if (!data.some((s) => s.id===key)) { node.remove();elements.delete(key); }
      }
      for (const stop of data) {
        if (!elements.has(stop.id)) {
          const button=document.createElement('button');
          button.type='button';button.className='pin';
          const dot=document.createElement('span');dot.className='pin-dot';
          button.append(dot,document.createElement('span'));
          button.addEventListener('click',() => select(stop.id,false,true));
          pins.append(button);elements.set(stop.id,button);
        }
        const node=elements.get(stop.id);
        node.lastChild.textContent=stop.trailLabel||stop.name;
        const trail=Number.isFinite(stop.trailOpacity);
        node.classList.toggle('trail-pin',trail);
        if (trail) node.style.setProperty('--trail-opacity',stop.trailOpacity);
        node.setAttribute('aria-label',trail?'Replay '+(stop.trailLabel||stop.name):stop.name+', '+stop.member+' update');
      }
      const stop=data.find((s) => s.id===id);
      if (stop?.story) {
        const label=document.createElement('small');
        label.textContent=(window.SleepEnglishPlace?.(stop.name) || stop.name)+' · Travel update';
        const snippet=Array.from(stop.story.text);
        const limit=onStory?82:42;
        const body=document.createElement('span');
        body.textContent=snippet.slice(0,limit).join('')+(snippet.length>limit?'…':'');
        note.replaceChildren(label,body);
        if (onStory) note.setAttribute('aria-label',label.textContent+', '+body.textContent+'，Read full message');
      }
      request();
    },
    focus: focusLocation,
    fly(from,to,progress,{align=1,reverse=false}={}) {
      if (flight?.from!==from.id || flight?.to!==to.id) {
        const origin=[from.lon,from.lat],destination=[to.lon,to.lat];
        flight={from:from.id,to:to.id,origin,destination,interpolate:d3.geoInterpolate(origin,destination),startView:rotation.slice()};
      }
      flight.progress=progress;
      flight.reverse=reverse;
      // Advance the camera more slowly than the aircraft so it never slides backwards on screen.
      const [lon,lat]=viewFor(flight.interpolate(.18+.64*progress));
      const [startLon,startLat]=flight.startView;
      focus([startLon+(nearestLongitude(lon,startLon)-startLon)*align,startLat+(lat-startLat)*align],true);
    },
    endFlight() {
      if (!flight) return;
      flight=null;
      request();
    },
  };
};
