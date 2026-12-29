'use strict';

// S2 direction and audio behavior are retained. The independent visual prototype
// stays in preview mode until the new data connections are ready.
const FRONTEND_PREVIEW_ONLY = false;
const $ = (id) => document.getElementById(id);
const directions = [
  { key: 'northbound', name: 'North', angle: 0 },
  { key: 'northeast', name: 'Northeast', angle: 45 },
  { key: 'eastbound', name: 'East', angle: 90 },
  { key: 'southeast', name: 'Southeast', angle: 135 },
  { key: 'southbound', name: 'South', angle: 180 },
  { key: 'southwest', name: 'Southwest', angle: 225 },
  { key: 'westbound', name: 'West', angle: 270 },
  { key: 'northwest', name: 'Northwest', angle: 315 },
];
const tracks = ['wakeup1.mp3', 'wakeup2.mp3', 'wakeup3.mp3', 'wakeup4.mp3'];
/** Standby photo inside the oval window when OpenAI scenery is skipped or fails. */
const ARRIVAL_FALLBACK = '/images/arrival-fallback.jpg';
const CLOUD_STANDBY = '/images/clouds-dawn.png';
let wakeupIndex = Number(localStorage.getItem('sleepAirlineS3Wakeup') || 0) || 0;
function nextWakeup() {
  const file = tracks[wakeupIndex % tracks.length];
  wakeupIndex = (wakeupIndex + 1) % tracks.length;
  localStorage.setItem('sleepAirlineS3Wakeup', String(wakeupIndex));
  return file;
}
const demoCities = [
  { name: 'Tokyo', code: 'TYO', country: 'Japan', lat: 35.6762, lon: 139.6503 },
  { name: 'Osaka', code: 'OSA', country: 'Japan', lat: 34.6937, lon: 135.5023 },
  { name: 'Seoul', code: 'SEL', country: 'South Korea', lat: 37.5665, lon: 126.978 },
  { name: 'Shanghai', code: 'SHA', country: 'China', lat: 31.2304, lon: 121.4737 },
  { name: 'Hong Kong', code: 'HKG', country: 'China', lat: 22.3193, lon: 114.1694 },
  { name: 'Manila', code: 'MNL', country: 'Philippines', lat: 14.5995, lon: 120.9842 },
  { name: 'Bangkok', code: 'BKK', country: 'Thailand', lat: 13.7563, lon: 100.5018 },
  { name: 'Singapore', code: 'SIN', country: 'Singapore', lat: 1.3521, lon: 103.8198 },
  { name: 'Ho Chi Minh City', code: 'SGN', country: 'Vietnam', lat: 10.8231, lon: 106.6297 },
  { name: 'Sapporo', code: 'CTS', country: 'Japan', lat: 43.0618, lon: 141.3545 },
  { name: 'Okinawa', code: 'OKA', country: 'Japan', lat: 26.2124, lon: 127.6809 },
  { name: 'Taichung', code: 'RMQ', country: 'Taiwan', lat: 24.1477, lon: 120.6736 },
  { name: 'Kaohsiung', code: 'KHH', country: 'Taiwan', lat: 22.6273, lon: 120.3014 },
];
const state = {
  mode: 'preview', researchFlight: false, stage: 'ready', direction: 2, sound: true,
  profile: null, activeFlight: null, lastFlight: null, takeoffAt: null,
  nextOrigin: null,
  origin: { name: 'Taipei', code: 'TPE', country: 'Taiwan', lat: 25.033, lon: 121.5654 },
  destination: null, busy: false, shadeHold: false, sceneryUrl: null, openaiReady: false,
  sleepDial: false, landedLegReady: false,
};
let clockTimer = null;
let toastTimer = null;

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function englishPlace(name) { return window.SleepEnglishPlace?.(name) || String(name || ''); }
function cityOnly(name) { return englishPlace(name).split(',')[0].trim() || 'Unknown destination'; }
function finiteCoordinate(value, fallback) {
  return value === null || value === undefined || value === '' ? fallback : (Number.isFinite(Number(value)) ? Number(value) : fallback);
}
function codeFor(name) {
  const city = cityOnly(name);
  return demoCities.find((c) => city.includes(c.name) || c.name.includes(city))?.code || 'ARR';
}
function locationFromFlight(flight, prefix) {
  const raw = String(flight?.[prefix + 'Location'] || '');
  const parts = englishPlace(raw).split(',').map((part) => part.trim()).filter(Boolean);
  const knownCity = demoCities.find((city) => city.name === parts[0]);
  return {
    name: parts[0] || 'Taipei',
    country: parts.length > 1 ? parts.at(-1) : (knownCity?.country || ''),
    code: codeFor(raw),
    lat: finiteCoordinate(flight?.[prefix + 'Latitude'], 25.033),
    lon: finiteCoordinate(flight?.[prefix + 'Longitude'], 121.5654),
  };
}
function showToast(message) {
  $('toast').textContent = message;
  $('toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 4500);
}
function setCeremony(label, copy) {
  $('ceremony-tag').textContent = label;
  $('ceremony-copy').textContent = copy;
  $('ceremony').classList.remove('hidden');
}
function hideCeremony() { $('ceremony').classList.add('hidden'); }
function setInflightStandby(inflight) {
  const img = $('cloud-image');
  if (!img) return;
  if (!inflight) img.src = CLOUD_STANDBY;
  img.classList.toggle('is-inflight', !!inflight);
  img.alt = inflight ? 'View in flight' : 'Clouds at dawn';
  $('window-glass')?.classList.toggle('inflight-active', !!inflight);
  $('inflight-scene')?.classList.toggle('is-on', !!inflight && img.classList.contains('visible'));
}
function resetLandingCloudScene() {
  const scene = $('landing-cloud-scene');
  const layer = scene?.querySelector('.landing-cloud-layer');
  scene?.classList.remove('is-fading');
  if (layer) {
    layer.style.animation = '';
    layer.style.transform = '';
  }
}

function setScene(which, { holdInflight = false, holdLanding = false } = {}) {
  $('cloud-image').classList.toggle('visible', which === 'clouds' || which === 'descent');
  $('arrival-image').classList.toggle('visible', which === 'arrival');
  $('globe-canvas').classList.toggle('active', which === 'globe');
  $('descent-video').classList.toggle('active', which === 'descent');
  $('landing-video').classList.toggle('active', which === 'approach');
  $('landing-cloud-scene')?.classList.toggle('is-on', which === 'cloud-approach' || holdLanding);
  $('inflight-scene')?.classList.toggle(
    'is-on',
    holdInflight || ($('window-glass')?.classList.contains('inflight-active') && which === 'clouds'),
  );
}
function skyPeriodFromHour(hour, isDay) {
  if (!isDay && (hour >= 21 || hour < 5)) return 'night';
  if (hour < 8) return 'dawn';
  if (hour < 17) return 'day';
  if (hour < 21) return 'dusk';
  return 'night';
}
async function applyDestinationSky(place) {
  const glass = $('window-glass');
  if (!glass || !Number.isFinite(place?.lat) || !Number.isFinite(place?.lon)) return;
  try {
    const data = await Promise.race([
      fetch(`https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}&current=temperature_2m,weather_code,is_day&timezone=auto`).then((res) => res.json()),
      delay(4000).then(() => null),
    ]);
    const hour = parseInt(String(data?.current?.time || '').match(/T(\d{2}):/)?.[1] || '', 10);
    const isDay = data?.current?.is_day !== 0;
    glass.dataset.sky = Number.isFinite(hour) ? skyPeriodFromHour(hour, isDay) : 'day';
  } catch {
    glass.dataset.sky = 'day';
  }
}
function shadeOpenLip() {
  const glass = $('window-glass');
  return (glass?.getBoundingClientRect().height || 400) * 0.16;
}
function setShade(kind) {
  const panel = document.querySelector('.shade-panel');
  const handle = $('shade-handle');
  if (panel) {
    panel.classList.remove('is-dragging');
    panel.style.transition = '';
    panel.style.transform = '';
  }
  if (handle) handle.classList.remove('is-dragging');
  $('window-shade').classList.toggle('closed', kind === 'closed');
  $('window-shade').classList.toggle('peek', kind === 'peek');
}
function shadeLip() {
  const glass = $('window-glass');
  const panel = document.querySelector('.shade-panel');
  const height = glass.getBoundingClientRect().height;
  const transform = getComputedStyle(panel).transform;
  if (transform && transform !== 'none') {
    const ty = new DOMMatrix(transform).m42;
    return ty + height;
  }
  return $('window-shade').classList.contains('closed') ? height : shadeOpenLip();
}
function syncShadeHandle() {}
let compassTimer = null;
let landingCueGen = 0;
let heading = 90;
function wrapDelta(from, to) {
  let diff = to - from;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  return diff;
}
function paintNeedles(angle, animate) {
  heading = angle;
  const spin = `translate(-50%,-100%) rotate(${angle}deg)`;
  for (const id of ['dial-pointer', 'compass-needle']) {
    const node = $(id);
    if (!node) continue;
    node.style.transition = animate ? '' : 'none';
    node.style.transform = spin;
  }
}
function spinTo(index, prefer) {
  const next = (index + 8) % 8;
  const target = directions[next].angle;
  const current = ((heading % 360) + 360) % 360;
  let delta = wrapDelta(current, target);
  if (next !== state.direction) {
    if (prefer === 'cw' && delta < 0) delta += 360;
    if (prefer === 'ccw' && delta > 0) delta -= 360;
    paintNeedles(heading + delta, true);
  }
}
function applyDirection(index) {
  state.direction = (index + 8) % 8;
  const d = directions[state.direction];
  $('tk-direction').value = d.key;
  $('direction-name').textContent = `${d.name} · ${String(d.angle).padStart(3, '0')}°`;
  $('direction-dial').setAttribute('aria-valuenow', String(state.direction));
  $('direction-dial').setAttribute('aria-valuetext', d.name);
  $('compass-degree').textContent = `${String(d.angle).padStart(3, '0')}°`;
  $('compass-name').textContent = d.name;
  paintLeg();
}
function countryFlag(country) {
  const normalized = String(country || '').trim().replaceAll('台灣', '臺灣').toLowerCase();
  const fallbackCode = [
    [['日本', 'japan'], 'JP'], [['韓國', '南韓', 'south korea', 'korea'], 'KR'],
    [['臺灣', '台灣', 'taiwan'], 'TW'], [['中國', 'china'], 'CN'],
    [['香港', 'hong kong'], 'HK'], [['菲律賓', 'philippines'], 'PH'],
    [['泰國', 'thailand'], 'TH'], [['新加坡', 'singapore'], 'SG'],
    [['越南', 'vietnam'], 'VN'],
  ].find(([names]) => names.some((name) => normalized.includes(name)))?.[1];
  const code = countryIsoMap?.[normalized] || fallbackCode;
  return code ? [...code].map((letter) => String.fromCodePoint(127397 + letter.charCodeAt(0))).join('') : '';
}
function paintLeg() {
  const from = $('leg-from');
  const to = $('leg-to');
  const flagNode = $('leg-flag');
  const headingMeta = $('leg-heading-meta');
  const strip = $('leg-strip');
  if (!from || !to || !strip) return;
  const place = state.destination?.name || '';
  const headingOn = !$('glass-compass')?.hidden;
  const flying = state.stage === 'takeoff' || state.stage === 'cruise';
  const landed = state.stage === 'landed';
  const heading = directions[state.direction]?.name || '';
  const headingAngle = directions[state.direction]?.angle ?? 0;
  from.textContent = state.origin?.name || '';
  to.textContent = landed && place ? place : heading;
  if (headingMeta) {
    headingMeta.textContent = flying ? `${String(headingAngle).padStart(3, '0')}°` : '';
  }
  strip.style.setProperty('--compass-angle', `${headingAngle}deg`);
  const flag = landed ? countryFlag(state.destination?.country) : '';
  if (flagNode) flagNode.textContent = flag;
  const show = !headingOn && !!from.textContent && !!to.textContent
    && (flying || (landed && state.landedLegReady && !!place));
  strip.classList.toggle('is-route', show);
  strip.hidden = !show;
  strip.classList.toggle('is-flying', show && flying);
  strip.classList.toggle('is-landed', show && landed);
  strip.classList.toggle('has-flag', show && !!flag);
}
function applyStoredDirection(routeDirection) {
  const index = directions.findIndex((d) => d.key === routeDirection);
  if (index < 0) return false;
  applyDirection(index);
  paintNeedles(directions[index].angle, false);
  return true;
}
function hideGlassPanel(id) {
  const panel = $(id);
  if (!panel) return;
  panel.classList.remove('is-on', 'is-leaving', 'is-ask', 'is-ring', 'beat-blur', 'beat-climb', 'beat-arc');
  panel.hidden = true;
  if (id === 'glass-compass') paintLeg();
}
function showCompass() {
  const weather = $('glass-weather');
  if (weather && !weather.hidden) return;
  const d = directions[state.direction];
  $('compass-degree').textContent = `${String(d.angle).padStart(3, '0')}°`;
  $('compass-name').textContent = d.name;
  $('compass-needle').style.transform = `translate(-50%,-100%) rotate(${heading}deg)`;
  const panel = $('glass-compass');
  const visible = !panel.hidden;
  panel.hidden = false;
  if (!visible) {
    panel.classList.remove('is-on', 'is-leaving');
    void panel.offsetWidth;
  } else {
    panel.classList.remove('is-leaving');
  }
  panel.classList.add('is-on');
  paintLeg();
  clearTimeout(compassTimer);
  compassTimer = setTimeout(() => {
    if (panel.hidden) return;
    panel.classList.add('is-leaving');
    compassTimer = setTimeout(() => hideGlassPanel('glass-compass'), 2900);
  }, 2400);
}
function dialCanTurn() {
  if (state.sleepDial) return true;
  return state.stage === 'ready' || state.stage === 'landed';
}
function setDirection(index, prefer) {
  if (!dialCanTurn() || state.sleepDial) return;
  spinTo(index, prefer);
  applyDirection(index);
  window.BroadcastAudio?.playCompassTick?.();
  showCompass();
}
function render() {
  const ready = state.stage === 'ready';
  const flying = state.stage === 'cruise';
  const landed = state.stage === 'landed';
  $('btn-takeoff').classList.toggle('hidden', !ready);
  $('btn-land').classList.toggle('hidden', !flying);
  $('shade-handle')?.classList.toggle('is-ready', (ready || flying) && !state.busy);
  $('btn-restart').classList.add('hidden');
  $('btn-sleep-report').classList.add('hidden');
  const dialLive = dialCanTurn();
  $('direction-dial').style.opacity = dialLive ? '1' : '.52';
  $('direction-dial').setAttribute('aria-disabled', dialLive ? 'false' : 'true');
  $('flight-duration').textContent = state.takeoffAt ? formatTime(Date.now() - state.takeoffAt) : '00:00';
  $('from-city').textContent = state.origin.name;
  $('from-code').textContent = state.origin.code;
  $('to-city').textContent = state.destination?.name || 'Unknown destination';
  $('to-code').textContent = state.destination?.code || '???';
  paintLeg();
  const labels = {
    ready: ['Ready to depart', 'Pull the shade from top to bottom to take off.', 'READY', 'Awaiting boarding', 'BOARDING'],
    takeoff: ['Taking off', 'The captain is speaking. Your journey is about to begin.', 'TAKEOFF', 'Taking off', 'DEPARTING'],
    cruise: ['In flight', 'When you are ready, raise the shade all the way to land.', 'IN FLIGHT', 'In flight', 'CRUISING'],
    landing: ['Approaching landing', 'Your captain guides you through the clouds toward a new view.', 'ARRIVING', 'Landing', 'ARRIVING'],
    landed: ['You have arrived', 'A new view awaits outside. Choose another heading whenever you are ready.', 'ARRIVED', 'Arrived', 'ARRIVED'],
  };
  const [head, copy, indicator, routeStatus, phase] = labels[state.stage];
  $('action-heading').textContent = head;
  $('stage-copy').textContent = copy;
  $('stage-indicator').textContent = indicator;
  $('route-status').textContent = routeStatus;
  $('window-phase').textContent = phase;
  $('sound-toggle').textContent = state.sound ? 'Sound on' : 'Sound off';
  $('sound-toggle').setAttribute('aria-pressed', String(state.sound));
  $('sound-label').textContent = landed ? 'Arrival soundscape fading' : 'Music and captain announcements follow your journey';
  if (!state.sleepDial) {
    const heading = document.querySelector('.direction-heading h2');
    const hint = document.querySelector('.direction-heading > span');
    if (heading) heading.textContent = 'Choose heading';
    if (hint) hint.textContent = 'Turn the dial';
    document.querySelector('.dial-wrap')?.classList.remove('is-sleep');
  }
}
function applyWindowOnly(on) {
  document.body.classList.toggle('window-only', on);
  const button = $('view-toggle');
  if (!button) return;
  button.textContent = on ? 'Full view' : 'Window only';
  button.setAttribute('aria-pressed', String(on));
  localStorage.setItem('sleepAirlineS3WindowOnly', on ? '1' : '0');
}
function formatTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const minutes = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const seconds = String(s % 60).padStart(2, '0');
  const hours = Math.floor(s / 3600);
  return hours ? `${String(hours).padStart(2, '0')}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}
async function api(method, path, body, timeoutMs = 90000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      method, headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: controller.signal,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || data.error || `HTTP ${response.status}`);
    return data;
  } finally { clearTimeout(timer); }
}
function applyPassengerOrigin(passenger) {
  if (!passenger?.currentLocation) return;
  state.origin = {
    name: cityOnly(passenger.currentLocation),
    country: englishPlace(passenger.currentLocation).split(',').at(-1)?.trim() || '',
    code: codeFor(passenger.currentLocation),
    lat: finiteCoordinate(passenger.currentLatitude, 25.033),
    lon: finiteCoordinate(passenger.currentLongitude, 121.5654),
  };
  $('window-caption').textContent = `Above ${state.origin.name} · Ready to depart`;
}
function ensureGuestProfile() {
  if (state.profile?.passengerId && state.profile?.name && state.profile?.groupId) return;
  let guest = null;
  try { guest = JSON.parse(localStorage.getItem('sleepAirlineS3Guest') || 'null'); } catch { guest = null; }
  if (!guest?.passengerId || !guest?.name || !guest?.groupId) {
    guest = { passengerId: `G${Date.now().toString(36).toUpperCase()}`, name: 'Traveler', groupId: '0001' };
    localStorage.setItem('sleepAirlineS3Guest', JSON.stringify(guest));
  }
  state.profile = guest;
}
function flightBody() {
  ensureGuestProfile();
  return {
    passengerId: state.profile.passengerId, name: state.profile.name,
    groupId: state.profile.groupId, locale: 'en', deferArrivalVoice: true,
  };
}
async function doLogin(event) {
  event?.preventDefault();
  ensureGuestProfile();
  const passengerId = $('input-pid').value.trim() || state.profile.passengerId;
  const name = $('input-name').value.trim() || state.profile.name;
  const rawGroup = $('input-group').value.trim();
  const groupId = /^[0-9]{4}$/.test(rawGroup) ? rawGroup : state.profile.groupId;
  $('input-pid').value = passengerId;
  $('input-name').value = name;
  $('input-group').value = groupId;
  const researchConsent = $('research-consent').checked;
  $('btn-login').disabled = true;
  try {
    if (state.mode === 'live' && researchConsent) {
      const result = await api('POST', '/api/passenger', {
        passengerId, name, groupId, researchConsent,
        researchConsentAt: researchConsent ? new Date().toISOString() : undefined,
      });
      state.profile = { passengerId, name, groupId };
      await restoreNotionFlight(result);
    } else {
      state.profile = { passengerId, name, groupId };
    }
    localStorage.setItem('sleepAirlineS3Profile', JSON.stringify(state.profile));
    localStorage.setItem('sleepAirlineS3Guest', JSON.stringify(state.profile));
    $('profile-dialog').close();
    $('profile-hint').textContent = '';
    render();
    if (state.stage === 'ready') showToast(`Welcome aboard, ${name}.`);
  } catch (error) { $('profile-hint').textContent = error.message; }
  finally { $('btn-login').disabled = false; }
}
async function fetchBoard() {
  if (!state.researchFlight || !state.profile) return null;
  return api('GET', `/api/board?groupId=${encodeURIComponent(state.profile.groupId)}`);
}
async function refreshProgress() {
  if (!state.researchFlight || !state.profile) return null;
  const data = await api('GET', `/api/flight/progress?passengerId=${encodeURIComponent(state.profile.passengerId)}`);
  if (data.activeFlight) adoptInFlight(data.activeFlight);
  return data;
}
function adoptInFlight(flight) {
  state.researchFlight = true;
  state.activeFlight = flight;
  state.lastFlight = null;
  state.stage = 'cruise';
  state.origin = locationFromFlight(flight, 'departure');
  state.destination = null;
  state.takeoffAt = new Date(flight.takeoffTime).getTime();
  applyStoredDirection(flight.routeDirection);
  setInflightStandby(true);
  setScene('clouds');
  setShade('closed');
  $('window-caption').textContent = 'Above the clouds · In flight';
  render();
}
function adoptLanded(flight) {
  state.researchFlight = true;
  const arrival = locationFromFlight(flight, 'arrival');
  const departure = locationFromFlight(flight, 'departure');
  state.lastFlight = flight;
  state.activeFlight = null;
  state.stage = 'landed';
  state.landedLegReady = true;
  state.origin = departure;
  state.destination = arrival;
  state.nextOrigin = arrival;
  state.takeoffAt = null;
  state.sceneryUrl = null;
  applyStoredDirection(flight.routeDirection);
  setInflightStandby(false);
  setShade('open');
  const image = $('arrival-image');
  image.classList.remove('is-inflight', 'developing');
  image.src = ARRIVAL_FALLBACK;
  setScene('arrival');
  $('window-caption').textContent = `Arrived in ${arrival.name}`;
  render();
}
function whenImageReady(img) {
  if (!img || (img.complete && img.naturalWidth)) return Promise.resolve();
  return new Promise((resolve) => {
    img.addEventListener('load', resolve, { once: true });
    img.addEventListener('error', resolve, { once: true });
  });
}
async function applyStoredScenery(flight) {
  if (!flight?.flightId || !state.researchFlight) return;
  try {
    const data = await api('GET', `/api/scenery?flightId=${encodeURIComponent(flight.flightId)}`, undefined, 4000);
    const url = data?.scenery?.imageUrl;
    if (!url || state.stage !== 'landed' || state.lastFlight?.flightId !== flight.flightId) return;
    state.sceneryUrl = url;
    const image = $('arrival-image');
    image.classList.remove('is-inflight', 'developing');
    const current = image.currentSrc || image.src;
    if (!current.endsWith(url)) {
      image.src = url;
      await Promise.race([whenImageReady(image), delay(2500)]);
    }
    setScene('arrival');
  } catch { /* keep the standby arrival photo */ }
}
function flightKey(flight) {
  return flight?.flightId || '';
}
function rememberFlightView() {
  const flight = state.stage === 'cruise' ? state.activeFlight : state.lastFlight;
  if (!flight || (state.stage !== 'cruise' && state.stage !== 'landed')) return;
  try {
    localStorage.setItem('sleepAirlineS3View', JSON.stringify({
      stage: state.stage,
      sceneryUrl: state.sceneryUrl,
      flight,
    }));
  } catch { /* storage full or private mode */ }
}
function paintCachedFlight() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('sleepAirlineS3View') || 'null'); } catch { saved = null; }
  if (!saved?.flight) return false;
  if (saved.stage === 'cruise') adoptInFlight(saved.flight);
  else if (saved.stage === 'landed') {
    adoptLanded(saved.flight);
    if (saved.sceneryUrl) {
      state.sceneryUrl = saved.sceneryUrl;
      const image = $('arrival-image');
      image.src = saved.sceneryUrl;
      setScene('arrival');
    }
  } else return false;
  return true;
}
async function restoreNotionFlight(passengerResult) {
  let active = passengerResult?.activeFlight || null;
  if (!active && passengerResult && passengerResult.activeFlight === undefined) {
    const progress = await refreshProgress();
    active = progress?.activeFlight || null;
  }
  if (active) {
    if (flightKey(state.activeFlight) !== flightKey(active)) adoptInFlight(active);
    rememberFlightView();
    const headingName = directions[state.direction]?.name || '';
    showToast(headingName ? `Still in flight, heading ${headingName}` : 'Still in flight');
    return;
  }
  const landed = passengerResult?.lastLandedFlight;
  if (landed?.arrivalLocation) {
    if (flightKey(state.lastFlight) !== flightKey(landed)) adoptLanded(landed);
    rememberFlightView();
    const place = state.destination;
    void applyStoredScenery(landed).then(() => rememberFlightView());
    void loadWeather(place).then((weather) => {
      if (weather && state.stage === 'landed' && state.destination?.name === place?.name) {
        void showWeatherCard(place, weather, { kicker: 'Last arrival' });
      }
    }).catch(() => {});
    return;
  }
  applyPassengerOrigin(passengerResult?.passenger);
}
function revealApp() {
  document.body.classList.remove('booting');
}
function syncLandingDestination(place) {
  if (!place?.name) return;
  state.destination = place;
  $('to-city').textContent = place.name;
  $('to-code').textContent = place.code || '???';
  $('glass-pin-from').textContent = state.origin?.name || '';
  $('glass-pin-to').textContent = place.name;
  paintLeg();
  void applyDestinationSky(place);
}

function destinationFor(direction) {
  const d = directions[direction];
  const start = state.origin;
  const targetKm = 850;
  const candidates = demoCities.filter((city) => city.name !== start.name).map((city) => {
    const bearing = bearingBetween(start, city);
    const diff = Math.abs(((bearing - d.angle + 540) % 360) - 180);
    const km = haversine(start, city);
    return { ...city, score: diff * 28 + Math.abs(km - targetKm) };
  });
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0] || demoCities[0];
}
function radians(d) { return d * Math.PI / 180; }
function haversine(a, b) {
  const dLat = radians(b.lat - a.lat), dLon = radians(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}
function bearingBetween(a, b) {
  const dLon = radians(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(radians(b.lat));
  const x = Math.cos(radians(a.lat)) * Math.sin(radians(b.lat)) - Math.sin(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
async function playBroadcast(text, speechBase64, {
  restoreBed = false, skipCaptainIntro = false, immediate = false, prepared = null,
  preferWebAudio = false,
} = {}) {
  setCeremony('CAPTAIN SPEAKING', text);
  try {
    if (state.sound && window.BroadcastAudio) {
      await Promise.race([
        BroadcastAudio.playCaptainBroadcast(text, 'formal_captain', {
          speechBase64, restoreBed, skipCaptainIntro, immediate, prepared, preferWebAudio,
        }),
        delay(180000).then(() => BroadcastAudio.stopPlayback()),
      ]);
      await BroadcastAudio.waitForSpeechComplete?.({ maxMs: 120000, quietMs: 350 });
    } else await delay(1900);
  } finally { hideCeremony(); }
}
async function doTakeoff() {
  if (state.busy || state.stage !== 'ready') return;
  ensureGuestProfile();
  state.researchFlight = state.mode === 'live' && $('research-consent').checked;
  state.busy = true;
  state.stage = 'takeoff'; render(); setShade('closed');
  setInflightStandby(true);
  clearTimeout(compassTimer);
  hideGlassPanel('glass-compass');
  window.BroadcastAudio?.primeFromUserGesture?.();
  $('window-caption').textContent = 'Window shade closed · Ready for takeoff';
  const sleepCue = ['Gently close your eyes. ', 'Let your shoulders relax. ', 'Leave today on the ground. '][Math.floor(Math.random() * 3)];
  const localLine = `Welcome aboard Sleep Airline, this is your captain. We are departing ${state.origin.name}, heading ${directions[state.direction].name.toLowerCase()}. ${sleepCue}We are about to take off. Sleep Airline thanks you for flying with us. Please rest well, and sleep well.`;
  // 塔台聲循環到廣播文字＋語音備妥 → captain.mp3 → captain 一結束立刻接語音
  let markSpeechReady = () => {};
  const speechReady = new Promise((resolve) => { markSpeechReady = resolve; });
  const leadIn = state.sound && window.BroadcastAudio?.playTakeoffLeadIn
    ? BroadcastAudio.playTakeoffLeadIn({ captainVolume: 0.45, untilReady: speechReady }).catch(() => false)
    : Promise.resolve(false);
  try {
    let text, speech;
    if (state.researchFlight) {
      const data = await api('POST', '/api/flight/takeoff', {
        ...flightBody(), routeDirection: $('tk-direction').value,
        clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        researchConsent: $('research-consent').checked,
        researchConsentAt: $('research-consent').checked ? new Date().toISOString() : undefined,
      }, 60000);
      state.activeFlight = data.flight;
      state.origin = locationFromFlight(data.flight, 'departure');
      state.takeoffAt = new Date(data.flight.takeoffTime).getTime();
      text = data.flight.takeoffBroadcast;
      speech = data.speechAudioBase64;
    } else {
      await delay(1100);
      state.destination = destinationFor(state.direction);
      state.takeoffAt = Date.now();
      text = localLine;
    }
    const parts = window.BroadcastAudio?.takeoffAnnouncementParts?.(text)
      || { opening: text, closing: 'Sleep Airline, sleep well.' };
    const useOpenAIVoice = !!(state.sound && parts.opening && (speech || state.openaiReady) && window.BroadcastAudio?.prepareTakeoffSpeech);
    const prepared = useOpenAIVoice
      ? await BroadcastAudio.prepareTakeoffSpeech(parts.opening, null, 'formal_captain', 0.9).catch(() => null)
      : null;
    markSpeechReady(true);
    const decoded = prepared ? BroadcastAudio.decodePreparedSpeech(prepared).catch(() => prepared) : null;
    const closingPrep = useOpenAIVoice
      ? BroadcastAudio.prepareTakeoffSpeech(parts.closing, null, 'formal_captain', 0.9).catch(() => null)
      : Promise.resolve(null);
    await leadIn;
    if (decoded) await decoded;
    if (state.sound && parts.opening) {
      if (useOpenAIVoice) {
        await playBroadcast(parts.opening, null, { skipCaptainIntro: true, immediate: true, prepared });
      } else {
        window.BroadcastAudio?.speakFromGesture?.(parts.opening);
        await BroadcastAudio.waitForSpeechComplete?.({ maxMs: 120000, quietMs: 350 });
      }
    }
    setCeremony('TAKING OFF', 'Flying through the clouds…');
    if (state.sound) {
      await BroadcastAudio?.playFlightSfx?.('/media/takeoff.mp3', {
        loop: false, volume: 0.45, fadeInMs: 400, fadeOutMs: 1400,
      });
      const closingPrepared = await closingPrep;
      await playBroadcast(parts.closing, null, {
        skipCaptainIntro: true, immediate: true, restoreBed: false, prepared: closingPrepared,
      });
    }
    setInflightStandby(true);
    setScene('clouds'); setShade('closed');
    state.stage = 'cruise'; render();
    void applyDestinationSky(state.destination || destinationFor(state.direction));
    $('window-caption').textContent = 'Above the clouds · In flight';
    hideCeremony();
    if (state.researchFlight) { void fetchBoard().catch(() => {}); }
  } catch (error) {
    markSpeechReady(false);
    window.BroadcastAudio?.stopTowerSignalLoop?.();
    await BroadcastAudio?.stopFlightSfx?.({ fade: false });
    await BroadcastAudio?.stopCaptainIntro?.();
    hideCeremony(); setInflightStandby(false); setShade('open'); state.stage = 'ready'; state.researchFlight = false; render();
    showToast(`Takeoff failed: ${error.message}`);
  } finally { state.busy = false; }
}
async function requestScenery(flightId) {
  if (!flightId || !state.researchFlight || !state.openaiReady) return null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    try {
      const data = await api('GET', `/api/scenery?flightId=${encodeURIComponent(flightId)}`, undefined, 12000);
      if (data.scenery?.imageUrl && await preloadImage(data.scenery.imageUrl)) return data.scenery.imageUrl;
    } catch { /* generated image may still be pending */ }
    await delay(3200);
  }
  // S2's recovery path: ask the backend to generate once if its background job did not finish.
  try {
    const data = await api('POST', '/api/scenery/backfill', { flightIds: [flightId] }, 110000);
    const url = data.results?.[0]?.imageUrl;
    if (url && await preloadImage(url)) return url;
  } catch { /* the window can still reveal its local fallback */ }
  return null;
}
function preloadImage(url, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      image.onload = image.onerror = null;
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    image.onload = () => finish(true);
    image.onerror = () => finish(false);
    image.src = url;
    if (image.complete && image.naturalWidth > 0) finish(true);
  });
}
function primeLandingVideos() {
  for (const id of ['descent-video', 'landing-video']) {
    const video = $(id);
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.load();
  }
}
async function startSceneVideo(id, loop) {
  const video = $(id);
  video.loop = loop;
  try { video.currentTime = 0; } catch { /* a not-yet-loaded video starts at zero */ }
  const play = video.play().then(() => true).catch(() => false);
  const started = await Promise.race([play, delay(1800).then(() => !video.paused)]);
  return started || !video.paused;
}
function stopLandingVideos() {
  for (const id of ['descent-video', 'landing-video']) {
    const video = $(id);
    video.pause();
  }
}
function pinLandingFrame(video) {
  if (!video?.duration || !Number.isFinite(video.duration)) return;
  const frame = Math.max(0, video.duration - 0.12);
  video.pause();
  try {
    if (video.currentTime < frame - 0.04 || video.currentTime > video.duration - 0.02) video.currentTime = frame;
  } catch { /* keep whatever frame is already showing */ }
}
function holdVideoOnLastFrame(video) {
  const hold = () => {
    if (!video.duration || !Number.isFinite(video.duration)) return;
    if (video.currentTime < video.duration - 0.2) return;
    pinLandingFrame(video);
  };
  video.addEventListener('timeupdate', hold);
  video.addEventListener('ended', () => pinLandingFrame(video));
}
function waitForVideoEnd(video, minMs = 4200, maxMs = 14000) {
  const nearEnd = () => video.duration && video.currentTime >= video.duration - 0.25;
  return Promise.all([
    delay(minMs),
    new Promise((resolve) => {
      if (video.ended || nearEnd()) { resolve(); return; }
      const done = () => {
        clearTimeout(timer);
        clearInterval(poll);
        video.removeEventListener('ended', done);
        resolve();
      };
      const timer = setTimeout(done, maxMs);
      const poll = setInterval(() => { if (video.ended || nearEnd()) done(); }, 200);
      video.addEventListener('ended', done);
    }),
  ]);
}
function formatFlightSpan(minutes) {
  const total = Math.max(1, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (!hours) return `${mins} min`;
  return mins ? `${hours}h ${mins}min` : `${hours}h`;
}
function playGlassRoute({ minutes, distanceKm, from, to }) {
  const panel = $('glass-route');
  const glass = $('window-glass');
  window.getSelection?.()?.removeAllRanges();
  $('glass-time').textContent = `${Math.round(distanceKm).toLocaleString('en-US')} km`;
  $('glass-to').textContent = '';
  $('glass-meta').textContent = formatFlightSpan(minutes);
  $('glass-pin-from').textContent = from;
  $('glass-pin-to').textContent = to;
  hideGlassPanel('glass-compass');
  panel.hidden = false;
  panel.classList.remove('is-on', 'is-leaving', 'beat-blur', 'beat-climb', 'beat-arc');
  glass.classList.remove('sky-soft');
  glass.classList.add('revealing');
  void panel.offsetWidth;
  // Soften the window first, then ease the plane in — no hard cut into climb.
  panel.classList.add('is-on', 'beat-blur');
  requestAnimationFrame(() => glass.classList.add('sky-soft'));
  setScene('clouds');
  if (state.sound) {
    void window.BroadcastAudio?.playLandingMusic?.(`/media/${nextWakeup()}`, { volume: 0.18, fadeInMs: 1800, loop: true });
  }
  return delay(8000).then(() => {
    panel.classList.remove('beat-blur');
    glass.classList.remove('sky-soft');
    panel.classList.add('beat-climb');
    return delay(7600);
  }).then(() => {
    panel.classList.remove('beat-climb');
    // Brief settle so climb fade-out and arc fade-in cross, not cut.
    return delay(420).then(() => {
      panel.classList.add('beat-arc');
      return delay(9800);
    });
  });
}
function weatherKind(code) {
  if (code === 0 || code === 1) return 'sun';
  if (code >= 71 && code <= 77) return 'snow';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return 'rain';
  return 'cloud';
}
function climateGuess(lat) {
  const month = new Date().getMonth();
  const northWinter = month <= 1 || month === 11;
  const northSummer = month >= 5 && month <= 7;
  const winter = lat >= 0 ? northWinter : northSummer;
  const summer = lat >= 0 ? northSummer : northWinter;
  const abs = Math.abs(lat);
  let temp = abs < 15 ? 28 : abs < 28 ? 24 : abs < 40 ? 18 : abs < 55 ? 8 : -2;
  if (winter) temp -= abs < 20 ? 3 : 10;
  if (summer) temp += abs < 20 ? 2 : 8;
  const rounded = Math.round(temp);
  return { temp: rounded, kind: rounded >= 27 ? 'sun' : rounded <= 1 ? 'snow' : 'cloud' };
}
async function loadWeather(place) {
  const guess = climateGuess(place?.lat ?? 25);
  try {
    const data = await Promise.race([
      fetch(`https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}&current=temperature_2m,weather_code,is_day&timezone=auto`).then((res) => res.json()),
      delay(4000).then(() => null),
    ]);
    if (!data?.current || !Number.isFinite(data.current.temperature_2m)) return guess;
    const hour = parseInt(String(data.current.time || '').match(/T(\d{2}):/)?.[1] || '', 10);
    const isDay = data.current.is_day !== 0;
    if ($('window-glass') && Number.isFinite(hour)) {
      $('window-glass').dataset.sky = skyPeriodFromHour(hour, isDay);
    }
    return { temp: Math.round(data.current.temperature_2m), kind: weatherKind(data.current.weather_code) };
  } catch {
    return guess;
  }
}
const HELLO_BY_ISO = {
  JP: 'こんにちは', KR: '안녕하세요', KP: '안녕하세요', CN: '你好', TW: '你好', HK: '你好', MO: '你好',
  TH: 'สวัสดี', VN: 'Xin chào', ID: 'Halo', MY: 'Halo', BN: 'Halo', PH: 'Kumusta',
  IN: 'Namaste', NP: 'Namaste', BT: 'Kuzu zangpo', LK: 'Ayubowan', MM: 'Mingalaba', KH: 'សួស្តី', LA: 'ສະບາຍດີ',
  FR: 'Bonjour', BE: 'Bonjour', LU: 'Bonjour', MC: 'Bonjour', RE: 'Bonjour', GP: 'Bonjour', MQ: 'Bonjour', GF: 'Bonjour', NC: 'Bonjour', YT: 'Bonjour', TF: 'Bonjour',
  SN: 'Bonjour', CI: 'Bonjour', ML: 'Bonjour', BF: 'Bonjour', NE: 'Bonjour', TG: 'Bonjour', BJ: 'Bonjour', GN: 'Bonjour', CM: 'Bonjour', GA: 'Bonjour', CG: 'Bonjour', CD: 'Bonjour', CF: 'Bonjour', GQ: 'Bonjour', TD: 'Bonjour', DJ: 'Bonjour', KM: 'Bonjour', MG: 'Bonjour', MU: 'Bonjour', SC: 'Bonjour', HT: 'Bonjour',
  ES: 'Hola', MX: 'Hola', AR: 'Hola', CL: 'Hola', PE: 'Hola', CO: 'Hola', VE: 'Hola', EC: 'Hola', BO: 'Hola', PY: 'Hola', UY: 'Hola', GT: 'Hola', HN: 'Hola', SV: 'Hola', NI: 'Hola', CR: 'Hola', PA: 'Hola', CU: 'Hola', DO: 'Hola', PR: 'Hola', AD: 'Hola',
  PT: 'Olá', BR: 'Olá', CV: 'Olá', ST: 'Olá', AO: 'Olá', MZ: 'Olá', GW: 'Olá',
  IT: 'Ciao', SM: 'Ciao', VA: 'Ciao', DE: 'Hallo', AT: 'Hallo', CH: 'Hallo', LI: 'Hallo', NL: 'Hallo', CW: 'Hallo',
  SE: 'Hej', DK: 'Hej', NO: 'Hej', FI: 'Hei', EE: 'Tere', IS: 'Halló', GR: 'Γεια σου', CY: 'Γεια σου',
  PL: 'Cześć', CZ: 'Ahoj', SK: 'Ahoj', HU: 'Szia', RO: 'Bună', MD: 'Bună',
  HR: 'Bok', SI: 'Živjo', RS: 'Zdravo', BA: 'Zdravo', ME: 'Zdravo', XK: 'Zdravo', BG: 'Здравей', MK: 'Здраво',
  RU: 'Здравствуйте', BY: 'Прывітанне', UA: 'Привіт', KZ: 'Сәлем', UZ: 'Salom', KG: 'Салам', TJ: 'Салом', TM: 'Salam', MN: 'Сайн уу',
  GE: 'გამარჯობა', AM: 'Բարև', AZ: 'Salam', TR: 'Merhaba', IL: 'שלום', IR: 'سلام', AF: 'سلام',
  AE: 'مرحبا', SA: 'مرحبا', QA: 'مرحبا', KW: 'مرحبا', BH: 'مرحبا', OM: 'مرحبا', YE: 'مرحبا', IQ: 'مرحبا', SY: 'مرحبا', JO: 'مرحبا', PS: 'مرحبا', LB: 'مرحبا', EG: 'أهلاً', LY: 'مرحبا', SD: 'مرحبا', SS: 'مرحبا', TN: 'مرحبا', DZ: 'مرحبا', MA: 'سلام', EH: 'سلام', MR: 'سلام', SO: 'مرحبا',
  KE: 'Jambo', TZ: 'Habari', UG: 'Oli otya', RW: 'Muraho', BI: 'Amahoro', ET: 'Selam', ZA: 'Sawubona', BW: 'Dumela', ZW: 'Mhoro',
  US: 'Hello', GB: 'Hello', AU: 'Hello', NZ: 'Hello', IE: 'Hello', CA: 'Hello', SG: 'Hello',
  FJ: 'Bula', WS: 'Talofa', TO: 'Mālō e lelei', VU: 'Halo',
};
let countryIsoMap = null;
function helloForPlace(place) {
  const raw = String(place?.country || '').trim();
  const key = raw.replaceAll('台灣', '臺灣').toLowerCase();
  const iso = countryIsoMap?.[key] || '';
  return HELLO_BY_ISO[iso] || 'Hello';
}
function landingOpeningForPlace(place) {
  const hello = helloForPlace(place);
  const wish = /こんにちは|こんばんは/.test(hello) ? 'ゆっくり休めましたか、目的地に到着しました。'
    : /안녕/.test(hello) ? '잘 주무셨나요, 목적지에 도착했습니다.'
    : /你好|您好/.test(hello) ? '希望你睡得安穩，我們到了。'
    : /^Hola$/i.test(hello) ? 'Bienvenidos, hemos llegado. Espero que hayan dormido bien.'
    : /^Bonjour|^Bonsoir/i.test(hello) ? 'Bienvenue à destination, j’espère que vous avez bien dormi.'
    : /^Hallo$/i.test(hello) ? 'Willkommen am Ziel, ich hoffe, Sie haben gut geschlafen.'
    : /^Ciao$/i.test(hello) ? 'Benvenuti a destinazione, spero abbiate dormito bene.'
    : /^Olá$/i.test(hello) ? 'Bem-vindos, chegamos ao destino. Espero que tenham dormido bem.'
    : /^Halló$/i.test(hello) ? 'Velkomin á áfangastað, vonandi svafstu vel.'
    : /Xin chào/i.test(hello) ? 'Hy vọng bạn đã ngủ ngon, chúng ta đã đến nơi.'
    : /สวัสดี/.test(hello) ? 'หลับสบายไหม เราถึงที่หมายแล้ว'
    : /^Halo$/i.test(hello) ? 'Selamat datang, kita sudah tiba.'
    : /^Merhaba$/i.test(hello) ? 'Hoş geldiniz, vardık. Umarım iyi uyudunuz.'
    : /Здравствуйте/.test(hello) ? 'Добро пожаловать, мы прилетели.'
    : /Jambo/i.test(hello) ? 'Karibu, tumefika. Natumai umelala vizuri.'
    : /مرحبا|أهلا/.test(hello) ? 'أهلاً بكم، وصلنا إلى الوجهة.'
    : 'Welcome, we have arrived. I hope you slept well.';
  const cjk = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(hello);
  return `${hello}${cjk ? '。' : '. '}${wish}`;
}
function showWeatherCard(place, weather, { kicker } = {}) {
  hideGlassPanel('glass-compass');
  if (state.stage === 'landed') {
    state.landedLegReady = false;
    paintLeg();
  }
  document.body.classList.add('weather-focus');
  if ($('wx-temp')) $('wx-temp').textContent = String(weather.temp);
  if ($('wx-city')) $('wx-city').textContent = place.name;
  if ($('wx-place')) $('wx-place').textContent = kicker || place.country || '';
  if ($('wx-hello')) $('wx-hello').textContent = helloForPlace(place);
  if ($('wx-icon')) $('wx-icon').dataset.kind = weather.kind;
  const panel = $('glass-weather');
  panel.hidden = false;
  panel.classList.remove('is-on', 'is-leaving');
  void panel.offsetWidth;
  panel.classList.add('is-on');
  return delay(6200).then(() => {
    panel.classList.remove('is-on');
    void panel.offsetWidth;
    panel.classList.add('is-leaving');
    return delay(1400);
  }).then(() => {
    document.body.classList.remove('weather-focus');
    hideGlassPanel('glass-weather');
    if (state.stage === 'landed') {
      state.landedLegReady = true;
      paintLeg();
    }
  });
}
function revealArrivalImage(url, late = false) {
  if (!url) return;
  const preload = new Image();
  preload.onload = () => {
    const image = $('arrival-image');
    image.classList.add('developing');
    image.classList.remove('is-inflight');
    image.src = url;
    if (late) setScene('arrival');
    requestAnimationFrame(() => setTimeout(() => image.classList.remove('developing'), 100));
    $('window-caption').textContent = '';
  };
  preload.src = url;
}
const APPROACH_VOICE_KEY = 'sleepAirlineS3ApproachVoice_en_v1';
let approachVoiceAudio = null;

function attachApproachVoice(base64) {
  const audio = new Audio();
  audio.preload = 'auto';
  audio.playsInline = true;
  audio.setAttribute('playsinline', '');
  audio.setAttribute('webkit-playsinline', '');
  audio.src = `data:audio/mpeg;base64,${base64}`;
  try { audio.load(); } catch { /* noop */ }
  approachVoiceAudio = audio;
  void window.BroadcastAudio?.primeApproachClip?.(base64);
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Preload the English approach announcement once per device. */
function preloadApproachVoice() {
  let cached = null;
  try { cached = localStorage.getItem(APPROACH_VOICE_KEY); } catch { cached = null; }
  if (cached) {
    attachApproachVoice(cached);
    return;
  }
  if (FRONTEND_PREVIEW_ONLY || !state.openaiReady) return;
  void fetch('/api/approach-voice?locale=en')
    .then((res) => (res.ok ? res.blob() : null))
    .then(async (blob) => {
      if (!blob?.size || !blob.type.startsWith('audio/')) return;
      const base64 = await blobToBase64(blob);
      if (!base64) return;
      try { localStorage.setItem(APPROACH_VOICE_KEY, base64); } catch { /* quota */ }
      attachApproachVoice(base64);
    })
    .catch(() => {});
}

/** 必須在開窗手勢當下同步呼叫（iOS）；尚未載入就安靜略過，不用機器人朗讀 */
function playApproachVoiceSync() {
  const audio = approachVoiceAudio;
  if (!audio) return false;
  try {
    audio.currentTime = 0;
    audio.volume = 1;
    const played = audio.play();
    if (played && typeof played.catch === 'function') played.catch(() => {});
    return true;
  } catch {
    return false;
  }
}

async function doLand() {
  if (state.busy || state.stage !== 'cruise') return;
  state.busy = true;
  state.landedLegReady = false;
  state.stage = 'landing'; render(); setShade('open');
  setInflightStandby(true);
  window.BroadcastAudio?.primeFromUserGesture?.();
  const cueGen = ++landingCueGen;
  void (async () => {
    if (!state.sound) return;
    await delay(1000);
    if (cueGen !== landingCueGen || state.stage !== 'landing') return;
    await window.BroadcastAudio?.playApproachClip?.().catch(() => false);
  })();
  primeLandingVideos();
  setCeremony('ROUTE CONNECTING', 'Climbing above the clouds…');
  $('window-caption').textContent = 'Confirming your route';
  try {
    let sceneryJob = Promise.resolve(null);
    let voiceJob = Promise.resolve(null);
    let weatherJob = Promise.resolve(null);
    const paintDestCopy = (place) => {
      syncLandingDestination(place);
      if (!place?.name) return;
      const elapsedMin = state.takeoffAt ? Math.max(1, Math.round((Date.now() - state.takeoffAt) / 60000)) : 1;
      const minutes = state.lastFlight?.flightDurationMinutes || elapsedMin;
      const distanceKm = state.lastFlight?.estimatedFlightDistanceKm || Math.max(12, minutes * 12);
      $('glass-time').textContent = `${Math.round(distanceKm).toLocaleString('en-US')} km`;
      $('glass-meta').textContent = formatFlightSpan(minutes);
      if (state.stage !== 'landing' && state.stage !== 'landed') return;
      setCeremony('YOUR JOURNEY', `${state.origin.name}  →  ${place.name}`);
      if (state.stage === 'landing') {
        $('window-caption').textContent = `${state.origin.name} → ${place.name}`;
      }
    };
    if (state.researchFlight) {
      ensureGuestProfile();
      const landPromise = api('POST', '/api/flight/land', flightBody(), 110000)
        .then((data) => {
          if (data?.flight) {
            state.lastFlight = data.flight;
            paintDestCopy(locationFromFlight(data.flight, 'arrival'));
            weatherJob = loadWeather(state.destination);
          }
          return data;
        })
        .catch((landError) => {
          console.warn('live land failed, continuing locally', landError);
          showToast(`Landing could not be saved online: ${landError.message}`);
          return null;
        });
      voiceJob = landPromise.then((data) => {
        if (!data?.flight?.flightId || !state.openaiReady) return null;
        return api('POST', '/api/arrival-voice', { flightId: data.flight.flightId, broadcastStyle: 'formal_captain', locale: 'en' }, 120000)
          .then(async (voice) => {
            if (!voice?.text || !state.sound || !window.BroadcastAudio?.prepareTakeoffSpeech) return { voice, prepared: null };
            const prepared = await BroadcastAudio.prepareTakeoffSpeech(voice.text, voice.speechAudioBase64 || null).catch(() => null);
            const decoded = prepared
              ? await BroadcastAudio.decodePreparedSpeech(prepared).catch(() => prepared)
              : null;
            return { voice, prepared: decoded };
          })
          .catch(() => null);
      });
      sceneryJob = landPromise.then((data) => {
        if (!state.openaiReady) return null;
        if (data?.landingScenery?.imageUrl) {
          return preloadImage(data.landingScenery.imageUrl, 4000).then((ok) => ok ? data.landingScenery.imageUrl : null);
        }
        return data?.flight?.flightId ? requestScenery(data.flight.flightId) : null;
      });
      await Promise.race([landPromise, delay(5000)]);
    }
    if (!state.destination) state.destination = destinationFor(state.direction);
    paintDestCopy(state.destination);
    weatherJob ||= loadWeather(state.destination);
    const landingLine = () => `${landingOpeningForPlace(state.destination)} Sleep Airline has arrived in ${state.destination.name}. A new view is coming into focus outside. Welcome to ${state.destination.name}.`;
    const fallbackVoiceP = state.sound && window.BroadcastAudio?.prepareTakeoffSpeech
      ? BroadcastAudio.prepareTakeoffSpeech(landingLine())
        .then((prepared) => (prepared ? BroadcastAudio.decodePreparedSpeech(prepared) : null))
        .catch(() => null)
      : Promise.resolve(null);
    const openingMinutes = state.takeoffAt ? Math.max(1, Math.round((Date.now() - state.takeoffAt) / 60000)) : 1;
    const minutes = state.lastFlight?.flightDurationMinutes || openingMinutes;
    const distanceKm = state.lastFlight?.estimatedFlightDistanceKm || Math.max(12, minutes * 12);
    const routeVisual = playGlassRoute({
      minutes,
      distanceKm,
      from: state.origin.name,
      to: state.destination.name,
    });
    $('glass-to').textContent = '';
    await routeVisual;
    $('window-caption').textContent = `Descending into the clouds above ${state.destination.name}`;
    $('glass-route').classList.add('is-leaving');
    resetLandingCloudScene();
    setScene('cloud-approach', { holdInflight: true });
    if (state.sound) {
      void window.BroadcastAudio?.duckCeremonyBed?.();
      void window.BroadcastAudio?.playFlightSfx?.('/media/takeoff.mp3', { loop: true, volume: .42, fadeInMs: 1200 });
    }
    await delay(800);
    $('inflight-scene')?.classList.remove('is-on');
    $('window-glass')?.classList.remove('inflight-active');
    await delay(500);
    $('window-caption').textContent = 'Through the clouds · Descending';
    $('window-glass').classList.remove('cloud-entering', 'destination-zoom', 'revealing', 'sky-soft');
    hideGlassPanel('glass-route');
    void sceneryJob.then((url) => {
      if (!url) return;
      state.sceneryUrl = url;
      if (state.stage === 'landed') revealArrivalImage(url, true);
    }).catch(() => {});
    const readyUrl = await Promise.all([
      Promise.race([sceneryJob.catch(() => null), delay(3500).then(() => null)]),
      delay(9000),
    ]).then(([url]) => url);
    if (readyUrl) state.sceneryUrl = readyUrl;

    let finalImage = state.sceneryUrl || ARRIVAL_FALLBACK;
    if (!await preloadImage(finalImage, 2500)) {
      state.sceneryUrl = null;
      finalImage = ARRIVAL_FALLBACK;
    }
    $('window-caption').textContent = 'Touching down soon';
    if (state.sound) void BroadcastAudio?.stopFlightSfx?.({ fade: true, ms: 700 });
    else void BroadcastAudio?.stopFlightSfx?.({ fade: false });

    const arrivalPack = await Promise.race([
      voiceJob.catch(() => null),
      delay(2500).then(() => null),
    ]);
    const arrivalVoice = arrivalPack?.voice || arrivalPack || null;
    let arrivalPrepared = arrivalPack?.prepared || null;
    const image = $('arrival-image');
    image.classList.remove('is-inflight', 'developing');
    image.src = finalImage;
    await Promise.race([whenImageReady(image), delay(2000)]);
    if (!(image.complete && image.naturalWidth > 0)) {
      state.sceneryUrl = null;
      image.src = ARRIVAL_FALLBACK;
    }
    const glass = $('window-glass');
    glass.classList.remove('arrival-flash');
    void glass.offsetWidth;
    glass.classList.add('arrival-flash');
    await delay(280);
    setScene('arrival', { holdLanding: true });
    $('landing-cloud-scene')?.classList.add('is-fading');
    await delay(1800);
    $('landing-cloud-scene')?.classList.remove('is-on', 'is-fading');
    glass.classList.remove('arrival-flash');
    resetLandingCloudScene();
    state.stage = 'landed';
    render();
    const spoken = arrivalVoice?.text || landingLine();
    if (state.sound && !arrivalPrepared) {
      if (arrivalVoice?.speechAudioBase64) {
        arrivalPrepared = await BroadcastAudio.prepareTakeoffSpeech(spoken, arrivalVoice.speechAudioBase64)
          .then((prepared) => (prepared ? BroadcastAudio.decodePreparedSpeech(prepared) : null))
          .catch(() => null);
      } else if (!arrivalVoice) {
        arrivalPrepared = await fallbackVoiceP;
      }
    }
    landingCueGen += 1;
    const speechPlay = state.sound
      ? playBroadcast(spoken, arrivalVoice?.speechAudioBase64 || null, {
        skipCaptainIntro: false,
        restoreBed: true,
        prepared: arrivalPrepared,
        preferWebAudio: true,
      })
      : delay(1900);
    if (state.researchFlight && state.profile && state.lastFlight?.flightId && spoken) {
      void api('POST', '/api/flight/captain-broadcast', {
        passengerId: state.profile.passengerId,
        flightId: state.lastFlight.flightId,
        captainBroadcast: spoken,
      }).catch(() => {});
    }
    stopLandingVideos();
    const weather = await weatherJob;
    await delay(500);
    requestAnimationFrame(() => setTimeout(() => image.classList.remove('developing'), 40));
    await Promise.race([speechPlay, delay(90000)]);
    $('window-caption').textContent = '';
    state.stage = 'landed'; render(); hideCeremony();
    const moodAfter = await offerSleepDial();
    if (moodAfter != null && state.researchFlight && state.profile && state.lastFlight?.flightId) {
      void api('POST', '/api/flight/sleep-report', {
        passengerId: state.profile.passengerId,
        flightId: state.lastFlight.flightId,
        moodAfter,
      }).catch(() => {});
    }
    await showWeatherCard(state.destination, weather);
    if (state.sound) void BroadcastAudio?.fadeOutLandingMusic?.({ ms: 4500 });
    state.nextOrigin = state.destination;
    if (state.researchFlight) void fetchBoard().catch(() => {});
  } catch (error) {
    $('window-glass').classList.remove('cloud-entering', 'destination-zoom', 'arc-dive', 'arrival-flash');
    hideGlassPanel('glass-route');
    hideGlassPanel('glass-weather');
    $('window-glass').classList.remove('revealing', 'sky-soft');
    resetLandingCloudScene();
    hideCeremony();
    stopLandingVideos();
    await BroadcastAudio?.stopFlightSfx?.({ fade: false });
    await BroadcastAudio?.fadeOutLandingMusic?.({ ms: 500 });
    state.stage = 'cruise'; setInflightStandby(true); setScene('clouds'); setShade('closed'); render();
    showToast(`Landing failed: ${error.message}`);
  } finally { state.busy = false; }
}
async function submitSleepReport(event) {
  event.preventDefault();
  const rawMinutes = $('sleep-minutes').value.trim();
  const rawQuality = $('sleep-quality').value;
  const minutes = rawMinutes === '' ? null : Number(rawMinutes);
  const quality = rawQuality === '' ? null : Number(rawQuality);
  if (minutes === null && quality === null) {
    $('sleep-report-hint').textContent = 'Complete at least one field, or close the report to skip it.'; return;
  }
  if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) {
    $('sleep-report-hint').textContent = 'Enter a whole number between 0 and 1440 minutes.'; return;
  }
  const button = $('sleep-report-submit');
  button.disabled = true;
  $('sleep-report-hint').textContent = '';
  try {
    if (state.researchFlight) {
      if (!state.profile || !state.lastFlight?.flightId) throw new Error('There is no flight to report.');
      await api('POST', '/api/flight/sleep-report', {
        passengerId: state.profile.passengerId,
        flightId: state.lastFlight.flightId,
        selfReportedSleepMinutes: minutes,
        sleepQuality: quality,
      });
      showToast('Sleep report saved to S3.');
    } else showToast('Local experience complete. The sleep report was not uploaded.');
    $('sleep-report-dialog').close();
  } catch (error) { $('sleep-report-hint').textContent = error.message; }
  finally { button.disabled = false; }
}
function restart({ keepShade = false } = {}) {
  if (state.busy) return;
  window.BroadcastAudio?.stopPlayback?.();
  window.BroadcastAudio?.stopLandingMusic?.({ fade: true });
  stopLandingVideos();
  $('window-glass').classList.remove('cloud-entering', 'destination-zoom', 'arc-dive');
  hideGlassPanel('glass-route');
  hideGlassPanel('glass-compass');
  hideGlassPanel('glass-weather');
  $('window-glass').classList.remove('revealing', 'sky-soft');
  state.origin = state.nextOrigin || state.origin;
  state.nextOrigin = null;
  state.stage = 'ready'; state.activeFlight = null; state.lastFlight = null;
  state.researchFlight = false;
  state.destination = null; state.takeoffAt = null; state.sceneryUrl = null; state.landedLegReady = false;
  $('arrival-image').src = ARRIVAL_FALLBACK;
  $('arrival-image').classList.remove('is-inflight', 'developing');
  setInflightStandby(false);
  setScene('clouds');
  if (!keepShade) setShade('open');
  render();
}

const SLEEP_FACE_IDLE = 70;

function paintSleep(percent) {
  const p = Math.max(0, Math.min(100, percent));
  const t = p / 100;
  const spread = 12 + t * 6;
  const mouthY = 74;
  const bend = (t - 0.5) * 22;
  const mouth = $('mood-mouth');
  if (mouth) mouth.setAttribute('d', `M ${60 - spread} ${mouthY} Q 60 ${mouthY + bend} ${60 + spread} ${mouthY}`);
  const laugh = Math.max(0, Math.min(1, (t - 0.82) / 0.18));
  document.querySelectorAll('.mood-eye-dot').forEach((eye) => { eye.style.opacity = String(1 - laugh); });
  document.querySelectorAll('.mood-eye-laugh').forEach((eye) => { eye.style.opacity = String(laugh); });
  const lift = 4 + laugh * 2;
  $('mood-laugh-l')?.setAttribute('d', `M 42 55 Q 48 ${55 - lift} 54 55`);
  $('mood-laugh-r')?.setAttribute('d', `M 66 55 Q 72 ${55 - lift} 78 55`);
  const offset = String(339.292 * (1 - t));
  const ring = $('sleep-arc-draw');
  if (ring) ring.style.strokeDashoffset = offset;
  const pointer = $('dial-pointer');
  pointer.style.transition = 'none';
  pointer.style.transform = `translate(-50%,-100%) rotate(${p * 3.6}deg)`;
  $('direction-name').textContent = 'Mood';
  $('direction-dial').setAttribute('aria-valuetext', 'Mood');
}
function offerSleepDial() {
  return new Promise((resolve) => {
    state.sleepDial = true;
    let moved = false;
    const wrap = document.querySelector('.dial-wrap');
    wrap?.classList.add('is-sleep');
    const sleepGlass = $('glass-sleep');
    if (sleepGlass) {
      sleepGlass.hidden = false;
      sleepGlass.classList.remove('is-leaving', 'is-ask', 'is-ring');
      void sleepGlass.offsetWidth;
      sleepGlass.classList.add('is-on');
    }
    const askTimer = setTimeout(() => sleepGlass?.classList.add('is-ask'), 1100);
    const ringTimer = setTimeout(() => sleepGlass?.classList.add('is-ring'), 2600);
    document.querySelector('.direction-heading h2').textContent = 'How did you sleep?';
    document.querySelector('.direction-heading > span').textContent = '轉動旋鈕';
    $('direction-dial').style.opacity = '1';
    $('direction-dial').setAttribute('aria-disabled', 'false');
    $('direction-dial')._sleepValue = SLEEP_FACE_IDLE;
    paintSleep(SLEEP_FACE_IDLE);
    const timer = setTimeout(finish, 10000);
    function finish() {
      clearTimeout(timer);
      clearTimeout(askTimer);
      clearTimeout(ringTimer);
      const value = moved ? Math.round(Number($('direction-dial')._sleepValue) || 0) : null;
      state.sleepDial = false;
      const center = document.querySelector('.dial-center');
      if (center) center.textContent = '✦';
      const pointer = $('dial-pointer');
      if (pointer) pointer.style.transition = '';
      wrap?.classList.remove('is-sleep');
      hideGlassPanel('glass-sleep');
      spinTo(state.direction);
      render();
      resolve(value);
    }
    $('direction-dial').dataset.sleepFinish = '1';
    $('direction-dial')._sleepFinish = finish;
    $('direction-dial')._sleepMoved = () => { moved = true; };
  });
}
function bindShadeGesture() {
  const handle = $('shade-handle');
  const glass = $('window-glass');
  const shadePanel = document.querySelector('.shade-panel');
  let pulling = false;
  let committed = false;
  let offset = 0;
  let startLip = 0;
  let armedWakeup = '';
  const place = (lip) => {
    const height = glass.getBoundingClientRect().height;
    const clamped = Math.max(shadeOpenLip(), Math.min(height, lip));
    shadePanel.style.transform = `translateY(${clamped - height}px)`;
    return clamped;
  };
  const armAudio = () => {
    window.BroadcastAudio?.primeFromUserGesture?.();
    window.BroadcastAudio?.armWakeupCarrier?.();
  };
  const clearDrag = () => {
    pulling = false;
    handle.classList.remove('is-dragging');
    shadePanel.classList.remove('is-dragging');
  };
  const startTakeoff = () => {
    if (committed) return;
    committed = true;
    const again = state.stage === 'landed';
    if (state.stage === 'cruise') {
      state.activeFlight = null;
      state.lastFlight = null;
      state.busy = false;
      state.stage = 'ready';
    }
    state.shadeHold = true;
    setShade('closed');
    window.BroadcastAudio?.primeFromUserGesture?.();
    window.BroadcastAudio?.stopWakeupWarmup?.();
    armedWakeup = '';
    state.shadeHold = false;
    clearDrag();
    if (again) restart({ keepShade: true });
    void doTakeoff();
  };
  const startLand = () => {
    if (committed) return;
    committed = true;
    setShade('open');
    window.BroadcastAudio?.primeFromUserGesture?.();
    if (state.sound) {
      armedWakeup = armedWakeup || `media/${nextWakeup()}`;
      window.BroadcastAudio?.startWakeupBed?.(armedWakeup, 0);
    }
    clearDrag();
    void doLand();
  };
  const consider = (lip) => {
    const height = glass.getBoundingClientRect().height;
    const canTakeoff = state.stage === 'ready' || state.stage === 'landed'
      || (state.stage === 'cruise' && startLip < height * 0.4);
    if (canTakeoff && lip > height * 0.9) {
      startTakeoff();
      return true;
    }
    if (state.stage === 'cruise' && lip < height * 0.2) {
      startLand();
      return true;
    }
    return false;
  };
  const begin = (clientY) => {
    if (pulling || state.busy || state.shadeHold) return false;
    if (state.stage !== 'ready' && state.stage !== 'cruise' && state.stage !== 'landed') return false;
    armAudio();
    pulling = true;
    committed = false;
    const rect = glass.getBoundingClientRect();
    startLip = shadeLip();
    offset = startLip - (clientY - rect.top);
    handle.classList.add('is-dragging');
    shadePanel.classList.add('is-dragging');
    return true;
  };
  const move = (clientY) => {
    if (!pulling || committed) return;
    const rect = glass.getBoundingClientRect();
    consider(place((clientY - rect.top) + offset));
  };
  const end = () => {
    if (committed) return;
    if (!pulling) return;
    if (consider(shadeLip())) return;
    window.BroadcastAudio?.stopWakeupWarmup?.();
    armedWakeup = '';
    setShade(state.stage === 'cruise' ? 'closed' : 'open');
    clearDrag();
  };
  const ignoreCancel = () => {
    // iOS 常在 preventDefault／setPointerCapture 後立刻 pointercancel；不要把窗簾彈回去。
    handle.classList.remove('is-dragging');
    shadePanel.classList.remove('is-dragging');
  };
  for (const el of [shadePanel, handle]) {
    if (!el) continue;
    el.addEventListener('pointerdown', (event) => {
      if (!begin(event.clientY)) return;
      event.preventDefault();
      try { el.setPointerCapture(event.pointerId); } catch { /* already released */ }
    });
    el.addEventListener('pointermove', (event) => move(event.clientY));
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', ignoreCancel);
    el.addEventListener('touchstart', (event) => {
      if (event.touches?.length !== 1) return;
      armAudio();
      if (!pulling) begin(event.touches[0].clientY);
    }, { passive: true });
    el.addEventListener('touchmove', (event) => {
      if (!pulling || !event.touches?.[0]) return;
      move(event.touches[0].clientY);
    }, { passive: true });
    el.addEventListener('touchend', end, { passive: true });
    el.addEventListener('touchcancel', ignoreCancel, { passive: true });
  }
  syncShadeHandle();
}
function applySleepTurn(delta) {
  let diff = delta;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  const el = $('direction-dial');
  const next = Math.max(0, Math.min(100, (Number(el._sleepValue) || 0) + diff / 3.6));
  el._sleepValue = next;
  el.dataset.sleep = String(Math.round(next));
  el._sleepMoved?.();
  paintSleep(next);
}
function bindDial() {
  const el = $('direction-dial');
  const wrap = document.querySelector('.dial-wrap');
  let dragAngle = null;
  let dragging = false;
  let pointerId = null;
  let unwrapped = heading;
  const angleFromEvent = (event) => {
    const rect = el.getBoundingClientRect();
    const x = event.clientX - (rect.left + rect.width / 2);
    const y = event.clientY - (rect.top + rect.height / 2);
    return (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
  };
  const pointToIndex = (event, follow) => {
    const angle = angleFromEvent(event);
    if (state.sleepDial) {
      if (follow && dragAngle != null) applySleepTurn(wrapDelta(dragAngle, angle));
      dragAngle = angle;
      return;
    }
    if (!follow || dragAngle == null) {
      const base = ((heading % 360) + 360) % 360;
      unwrapped = heading + wrapDelta(base, angle);
    } else {
      unwrapped += wrapDelta(dragAngle, angle);
    }
    dragAngle = angle;
    paintNeedles(unwrapped, false);
    const norm = ((unwrapped % 360) + 360) % 360;
    const index = Math.round(norm / 45) % 8;
    if (index !== state.direction) {
      applyDirection(index);
      window.BroadcastAudio?.playCompassTick?.();
      showCompass();
    }
  };
  wrap?.addEventListener('touchstart', (event) => {
    if (!dialCanTurn()) return;
    event.preventDefault();
  }, { passive: false });
  wrap?.addEventListener('pointerdown', (event) => {
    if (!dialCanTurn()) return;
    if (event.button != null && event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    pointerId = event.pointerId;
    dragAngle = null;
    const cap = event.target instanceof Element && wrap.contains(event.target) ? event.target : wrap;
    try { cap.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
    pointToIndex(event, false);
  });
  wrap?.addEventListener('pointermove', (event) => {
    if (!dragging || event.pointerId !== pointerId) return;
    event.preventDefault();
    pointToIndex(event, true);
  });
  const endDrag = (event) => {
    if (!dragging || (event && event.pointerId !== pointerId)) return;
    const angle = dragAngle;
    dragging = false;
    pointerId = null;
    dragAngle = null;
    try { wrap.releasePointerCapture(event.pointerId); } catch { /* not captured */ }
    if (state.sleepDial || angle == null) return;
    const norm = ((unwrapped % 360) + 360) % 360;
    const index = Math.round(norm / 45) % 8;
    unwrapped += wrapDelta(norm, directions[index].angle);
    paintNeedles(unwrapped, true);
    if (index !== state.direction) {
      applyDirection(index);
      window.BroadcastAudio?.playCompassTick?.();
      showCompass();
    }
  };
  wrap?.addEventListener('pointerup', endDrag);
  wrap?.addEventListener('pointercancel', endDrag);
  el.addEventListener('keydown', (event) => {
    if (['ArrowRight', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setDirection(state.direction + 1, 'cw'); }
    if (['ArrowLeft', 'ArrowDown'].includes(event.key)) { event.preventDefault(); setDirection(state.direction - 1, 'ccw'); }
  });
  $('tk-direction').addEventListener('change', () => setDirection(directions.findIndex((d) => d.key === $('tk-direction').value)));
}
function startDeviceControls() {
  window.FlightDeviceControls?.start({
    getState: () => state,
    setDirection: (index) => setDirection(index),
    takeoff: () => {
      if (state.stage === 'landed') restart();
      void doTakeoff();
    },
    land: () => { void doLand(); },
    notify: showToast,
  });
}

async function init() {
  try {
    const profile = JSON.parse(localStorage.getItem('sleepAirlineS3Profile') || 'null');
    if (profile?.passengerId && profile?.name && profile?.groupId) {
      state.profile = profile;
      $('input-pid').value = profile.passengerId;
      $('input-name').value = profile.name;
      $('input-group').value = profile.groupId;
    }
  } catch { /* no stored profile */ }
  ensureGuestProfile();
  if (!$('input-pid').value) $('input-pid').value = state.profile.passengerId;
  if (!$('input-name').value) $('input-name').value = state.profile.name;
  if (!$('input-group').value) $('input-group').value = state.profile.groupId;
  if ($('research-consent')) $('research-consent').checked = false;
  if (!FRONTEND_PREVIEW_ONLY) {
    void fetch('/country-iso.json').then((res) => res.json()).then((data) => { countryIsoMap = data; }).catch(() => { countryIsoMap = {}; });
  }
  $('mode-label').textContent = state.mode === 'live' ? 'Online flight' : 'Offline experience';
  applyWindowOnly(true);
  window.addEventListener('wheel', (event) => { if (event.ctrlKey) event.preventDefault(); }, { passive: false });
  window.addEventListener('gesturestart', (event) => event.preventDefault());
  $('view-toggle').addEventListener('click', () => applyWindowOnly(!document.body.classList.contains('window-only')));
  $('profile-open').classList.toggle('hidden', FRONTEND_PREVIEW_ONLY);
  $('profile-open').addEventListener('click', () => $('profile-dialog').showModal());
  $('profile-close').addEventListener('click', () => $('profile-dialog').close());
  $('login-form').addEventListener('submit', doLogin);
  $('btn-takeoff').addEventListener('click', doTakeoff);
  $('btn-land').addEventListener('click', doLand);
  $('btn-restart').addEventListener('click', restart);
  $('btn-sleep-report').addEventListener('click', () => $('sleep-report-dialog').showModal());
  $('sleep-report-close').addEventListener('click', () => $('sleep-report-dialog').close());
  $('sleep-report-form').addEventListener('submit', submitSleepReport);
  $('sound-toggle').addEventListener('click', () => {
    state.sound = !state.sound;
    if (!state.sound) {
      BroadcastAudio?.stopPlayback?.();
      BroadcastAudio?.stopFlightSfx?.({ fade: true });
      BroadcastAudio?.stopLandingMusic?.({ fade: true });
    }
    render();
  });
  bindDial();
  bindShadeGesture();
  const syncPageActivity = () => document.body.classList.toggle('page-hidden', document.hidden);
  document.addEventListener('visibilitychange', syncPageActivity);
  syncPageActivity();
  paintCachedFlight();
  render();
  revealApp();
  if (!FRONTEND_PREVIEW_ONLY) {
    try {
      const config = await api('GET', '/api/config', undefined, 5000);
      state.openaiReady = Boolean(config.openaiReady);
      state.mode = config.dataMode === 'live' && (config.notionReady || config.notionConfigured) ? 'live' : 'preview';
      $('mode-label').textContent = state.mode === 'live' ? 'Online flight' : 'Offline experience';
    } catch { /* 已經先把窗戶打開 */ }
  }
  preloadApproachVoice();
  startDeviceControls();
  clockTimer = setInterval(() => { if (state.takeoffAt) $('flight-duration').textContent = formatTime(Date.now() - state.takeoffAt); }, 1000);
}
void init().catch(() => { try { render(); } catch { /* DOM not ready */ } revealApp(); });
