const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
const start = source.indexOf('function syncConfirmButton(');
const end = source.indexOf('\nfunction confirmAction(', start);
assert.notEqual(start, -1);
assert.notEqual(end, -1);

function fixture() {
  const button = { hidden: true, disabled: true };
  const label = { textContent: '' };
  const state = { sleepDial: false, sleepMoved: false, stage: 'ready', busy: false };
  const ctx = {
    state,
    $(id) { return id === 'btn-confirm' ? button : id === 'confirm-label' ? label : null; },
  };
  vm.createContext(ctx);
  vm.runInContext(source.slice(start, end), ctx);
  return { ctx, state, button, label };
}

test('heading confirm stays hidden on the ready window', () => {
  const f = fixture();
  f.ctx.syncConfirmButton();
  assert.equal(f.button.hidden, true);
});

test('triple-tap takeoff consumes the takeoff reed so it cannot fire twice', () => {
  const srcStart = source.indexOf('function fireScreenFallback(');
  const srcEnd = source.indexOf('\nfunction bindScreenFallback(', srcStart);
  const calls = [];
  const ctx = {
    state: { busy: false, sleepDial: false, headingMoved: true, screenHeadingOpen: true, stage: 'ready' },
    window: {
      BroadcastAudio: { primeFromUserGesture() {}, armWakeupCarrier() {} },
      FlightDeviceControls: { consumeEndpoint: (endpoint) => calls.push(['consume', endpoint]) },
    },
    showToast(message) { calls.push(['toast', message]); },
    confirmAction() { calls.push(['confirm']); },
    restart() { calls.push(['restart']); },
    doTakeoff() { calls.push(['takeoff']); },
    doLand() { calls.push(['land']); },
  };
  vm.createContext(ctx);
  vm.runInContext(source.slice(srcStart, srcEnd), ctx);
  ctx.fireScreenFallback();
  assert.deepEqual(calls, [['consume', 'takeoff'], ['takeoff']]);
  ctx.state.stage = 'cruise';
  ctx.fireScreenFallback();
  assert.deepEqual(calls.at(-2), ['consume', 'land']);
  assert.deepEqual(calls.at(-1), ['land']);
});

test('triple-tap confirms mood even while the landing flow is busy', () => {
  const srcStart = source.indexOf('function fireScreenFallback(');
  const srcEnd = source.indexOf('\nfunction bindScreenFallback(', srcStart);
  const calls = [];
  const ctx = {
    state: { busy: false, sleepDial: false, headingMoved: false, stage: 'ready' },
    window: {
      BroadcastAudio: { primeFromUserGesture() {}, armWakeupCarrier() {} },
      FlightDeviceControls: { consumeEndpoint: (endpoint) => calls.push(['consume', endpoint]) },
    },
    showToast(message) { calls.push(['toast', message]); },
    showCompass() { calls.push(['compass']); },
    confirmAction() { calls.push(['confirm']); },
    restart() { calls.push(['restart']); },
    doTakeoff() { calls.push(['takeoff']); },
    doLand() { calls.push(['land']); },
  };
  vm.createContext(ctx);
  vm.runInContext(source.slice(srcStart, srcEnd), ctx);
  ctx.fireScreenFallback();
  assert.deepEqual(calls, [['compass'], ['toast', 'Hold left or right to steer. Tap 3 times to take off.']]);
  ctx.state.sleepDial = true;
  ctx.fireScreenFallback();
  assert.deepEqual(calls.at(-1), ['confirm']);
  assert.equal(calls.some((call) => call[0] === 'takeoff'), false);
  ctx.state.busy = true;
  ctx.fireScreenFallback();
  assert.equal(calls.filter((call) => call[0] === 'confirm').length, 2);
  assert.equal(calls.some((call) => call[0] === 'takeoff'), false);
});

test('heading overlay appears as soon as the knob changes direction', () => {
  const setStart = source.indexOf('function setDirection(');
  const setEnd = source.indexOf('\nfunction render(', setStart);
  const setFn = source.slice(setStart, setEnd);
  assert.match(setFn, /headingMoved = true/);
  assert.match(setFn, /showCompass/);

  const pointStart = source.indexOf('const pointToIndex = (event) => {');
  const pointEnd = source.indexOf('wrap?.addEventListener(\'touchstart\'', pointStart);
  const pointFn = source.slice(pointStart, pointEnd);
  assert.match(pointFn, /headingMoved = true/);
  assert.match(pointFn, /showCompass/);
});

test('mood uses triple-tap confirmation without a small button', () => {
  const f = fixture();
  f.state.sleepDial = true;
  for (const moved of [false, true]) {
    f.state.sleepMoved = moved;
    f.ctx.syncConfirmButton();
    assert.equal(f.button.hidden, true);
    assert.equal(f.button.disabled, true);
  }
});

test('first screen triple-tap opens direction even if the knob has already moved', () => {
  const calls = [];
  const ctx = {
    state: { stage: 'ready', sleepDial: false, busy: false, headingMoved: true, screenHeadingOpen: false },
    window: { FlightDeviceControls: { consumeEndpoint() {} } },
    showCompass() { calls.push('compass'); }, showToast() {},
    doTakeoff() { calls.push('takeoff'); },
  };
  vm.createContext(ctx);
  vm.runInContext(source.slice(source.indexOf('function fireScreenFallback('), source.indexOf('function bindScreenFallback(')), ctx);
  ctx.fireScreenFallback(); assert.deepEqual(calls, ['compass']);
  assert.equal(ctx.state.screenHeadingOpen, true);
  ctx.fireScreenFallback(); assert.deepEqual(calls, ['compass', 'takeoff']);
});
