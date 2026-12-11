const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../public/tracking.js'), 'utf8');
const sandbox = { window: {}, document: undefined };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
const TrackingChart = sandbox.window.TrackingChart;
vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/tracking-mood.js'), 'utf8'), sandbox);
const TrackingMood = sandbox.window.TrackingMood;

function flight(overrides) {
  return {
    flightId: 'FL-1',
    passengerId: 'PAX-F8CCB63A79A2ABF7',
    passengerName: '陳希愷',
    groupId: '0001',
    status: 'landed',
    takeoffTime: '2026-11-10T16:10:00.000Z',
    landingTime: '2026-11-10T17:02:00.000Z',
    sleepOpportunityMinutes: 52,
    flightDurationMinutes: 52,
    relatedPassenger: null,
    departureLocation: 'Taipei, Taiwan',
    arrivalLocation: 'Naga, Philippines',
    departureAirport: 'TPE',
    arrivalAirport: 'WNP',
    immigrationNote: '',
    routeDirection: 'eastbound',
    takeoffBroadcast: '',
    captainBroadcast: '',
    ...overrides,
  };
}

test('normalizes 001 to terminal 0001', () => {
  assert.equal(TrackingChart.normalizeGroupId('001'), '0001');
  assert.equal(TrackingChart.normalizeGroupId('1'), '0001');
});

test('classifies night, day and nap from takeoff hour and duration', () => {
  const tz = 'Asia/Taipei';
  const now = new Date('2026-11-12T04:00:00.000Z');
  assert.equal(TrackingChart.classifyKind(flight({
    takeoffTime: '2026-11-10T15:10:00.000Z',
    sleepOpportunityMinutes: 52,
  }), tz, now), 'night');
  assert.equal(TrackingChart.classifyKind(flight({
    takeoffTime: '2026-11-10T01:00:00.000Z',
    sleepOpportunityMinutes: 180,
  }), tz, now), 'day');
  assert.equal(TrackingChart.classifyKind(flight({
    takeoffTime: '2026-11-10T05:30:00.000Z',
    sleepOpportunityMinutes: 40,
  }), tz, now), 'nap');
  assert.equal(TrackingChart.classifyKind(flight({
    takeoffTime: '2026-11-10T15:10:00.000Z',
    sleepOpportunityMinutes: 2,
  }), tz, now), 'blip');
});

test('a flight still in the air becomes a growing leg after 10 minutes', () => {
  const inFlight = flight({
    status: 'in_flight',
    takeoffTime: '2026-11-12T16:30:00.000Z',
    landingTime: null,
    sleepOpportunityMinutes: null,
    flightDurationMinutes: null,
  });
  const p5 = (now) => TrackingChart.buildChart([inFlight], {
    groupId: '0001',
    now: new Date(now),
    timezone: 'Asia/Taipei',
  }).participants[4];

  const early = p5('2026-11-12T16:35:00.000Z');
  assert.equal(early.bars.length, 0);
  assert.equal(early.ticks.length, 1);

  const later = p5('2026-11-12T16:50:00.000Z');
  assert.equal(later.ticks.length, 0);
  assert.equal(later.bars.length, 1);
  assert.equal(later.bars[0].open, true);
  assert.equal(later.bars[0].kind, 'night');
  assert.equal(later.bars[0].takeoffTime, '00:30');
  assert.equal(later.bars[0].durationLabel, '20m');

  const morning = p5('2026-11-13T00:30:00.000Z');
  assert.equal(morning.bars[0].kind, 'night');
  assert.equal(morning.bars[0].durationLabel, '8h');
  assert.equal(morning.bars[0].endMin - morning.bars[0].startMin, 480);
});

test('defaults to three weeks from 11/11 with de-identified P1–P5 labels', () => {
  const now = new Date('2026-11-12T04:00:00.000Z');
  const chart = TrackingChart.buildChart([
    flight({
      takeoffTime: '2026-11-10T16:10:00.000Z',
      landingTime: '2026-11-10T17:40:00.000Z',
      sleepOpportunityMinutes: 90,
      immigrationNote: 'Landing card filled at dawn.',
    }),
    flight({
      passengerId: 'PAX-37D428C61D98D16C',
      passengerName: 'Zephyra',
      takeoffTime: '2026-11-11T01:00:00.000Z',
      landingTime: '2026-11-11T08:00:00.000Z',
      sleepOpportunityMinutes: 420,
      status: 'in_flight',
    }),
  ], { groupId: '001', now, timezone: 'Asia/Taipei' });

  assert.equal(chart.groupId, '0001');
  assert.equal(chart.days.length, 21);
  assert.equal(chart.days[0].date, '2026-11-11');
  assert.equal(chart.days.at(-1).date, '2026-12-01');
  assert.equal(chart.participants.length, 5);
  assert.equal(chart.participants.map((row) => row.code).join(','), 'P1,P2,P3,P4,P5');
  assert.equal(chart.participants.map((row) => row.name).join(','), 'P1,P2,P3,P4,P5');
  assert.equal(chart.participants[3].openCount, 1);
  const firstDay = chart.participants[4].days[0];
  assert.equal(firstDay.events[0].departureLocation, 'Taipei, Taiwan');
  assert.equal(firstDay.events[0].arrivalLocation, 'Naga, Philippines');
  assert.equal(firstDay.events[0].immigrationNote, 'Landing card filled at dawn.');
  assert.equal(firstDay.hasNote, true);
});

test('sleep bars sit on a continuous timeline through the last reported day', () => {
  const now = new Date('2026-11-12T04:00:00.000Z');
  const chart = TrackingChart.buildChart([
    flight({
      takeoffTime: '2026-11-10T16:00:00.000Z',
      landingTime: '2026-11-10T20:00:00.000Z',
      sleepOpportunityMinutes: 240,
    }),
    flight({
      flightId: 'FL-2',
      takeoffTime: '2026-12-03T16:00:00.000Z',
      landingTime: '2026-12-03T20:00:00.000Z',
      sleepOpportunityMinutes: 240,
    }),
  ], { groupId: '001', now, timezone: 'Asia/Taipei', dayCount: 24 });
  const bar = chart.participants[4].bars[0];
  assert.equal(Math.round(bar.startMin), 0);
  assert.equal(Math.round(bar.endMin), 240);
  assert.ok(bar.widthPct > 0);
  assert.equal(chart.totalMin, 24 * 24 * 60);
  assert.equal(chart.days.at(-1).date, '2026-12-04');
  assert.equal(chart.participants[4].bars.at(-1).takeoffDate, '2026-12-04');
  assert.equal(chart.hourPx, 8);
});

test('hides only the specified P5 flight from the timeline', () => {
  const overlappingFlight = flight({
    flightId: 'FL-PAXF8C-MWUXY787',
    takeoffTime: '2026-11-24T17:00:00Z',
    landingTime: '2026-11-29T02:33:00Z',
    sleepOpportunityMinutes: 6333.56,
  });
  const otherFlights = [
    flight({
      flightId: 'ordinary-flight',
      takeoffTime: '2026-11-26T00:39:00Z',
      landingTime: '2026-11-26T03:54:00Z',
      sleepOpportunityMinutes: 195,
    }),
    { ...overlappingFlight, flightId: 'another-long-flight' },
  ];
  const chart = TrackingChart.buildChart([overlappingFlight, ...otherFlights], {
    dayCount: 24,
    now: new Date('2026-12-10T00:00:00Z'),
  });
  const participant = chart.participants[4];
  assert.equal(participant.totalFlights, 3);
  assert.deepEqual(Array.from(participant.bars, (event) => event.flightId), ['another-long-flight', 'ordinary-flight']);
  assert.ok(participant.days.every((day) => day.allEvents.every((event) => event.flightId !== overlappingFlight.flightId)));
});

test('plots five mood levels by landing time and leaves gaps in the survey', () => {
  const scores = [100, 60, 40, 20, 0, null, 101];
  const flights = scores.map((score, index) => {
    const date = `2026-11-${12 + index * 2}`;
    return flight({
      flightId: `mood-${index}`,
      takeoffTime: `${date}T00:00:00+08:00`,
      landingTime: `${date}T08:00:00+08:00`,
    });
  });
  const chart = TrackingChart.buildChart(flights, { now: new Date('2026-12-10T00:00:00Z') });
  const readings = flights.map((item, index) => ({ ...item, score: scores[index] }));
  const journeys = TrackingMood.buildJourneys(chart, readings.reverse());
  const points = journeys[4].points;
  assert.deepEqual(Array.from(points, (point) => point.level), [4, 3, 2, 1, 0]);
  assert.equal(points[0].minute, 1440 + 8 * 60);
  assert.ok(journeys.slice(0, 4).every((journey) => !journey.points.length));
  const html = TrackingMood.renderRows(chart, journeys)[4];
  assert.match(html, /aria-label="P5 降落心情"/);
  assert.equal((html.match(/class="mood-gap"/g) || []).length, 4);
  assert.match(html, /難過 0 分/);
});

test('maps heading keys and country names for the boarding pass', () => {
  assert.equal(TrackingChart.headingLabel('eastbound'), '向東 090°');
  assert.equal(TrackingChart.headingLabel('northwest'), '西北 315°');
  assert.equal(TrackingChart.headingLabel('auto'), '—');
  assert.equal(TrackingChart.countryFlag('Naga, Philippines'), '🇵🇭');
  assert.equal(TrackingChart.countryFlag('樂蜀, 埃及'), '🇪🇬');
  assert.equal(TrackingChart.countryFlag(''), '');
});

test('keeps route heading and captain copy on each boarding-pass event', () => {
  const chart = TrackingChart.buildChart([flight({
    takeoffTime: '2026-11-11T16:00:00.000Z',
    landingTime: '2026-11-11T20:00:00.000Z',
    sleepOpportunityMinutes: 240,
    routeDirection: 'westbound',
    takeoffBroadcast: '準備起飛。',
    captainBroadcast: '已經降落。',
  })], { groupId: '0001', now: new Date('2026-11-12T04:00:00.000Z'), timezone: 'Asia/Taipei' });
  const event = chart.participants[4].bars[0];
  assert.equal(event.routeDirection, 'westbound');
  assert.equal(event.takeoffBroadcast, '準備起飛。');
  assert.equal(event.captainBroadcast, '已經降落。');
});

test('splits origin and destination into city and region for the boarding pass', () => {
  const full = TrackingChart.splitPlace('Taipei, Taiwan', 'tpe', '出發地未記錄');
  assert.equal(full.main, 'Taipei');
  assert.equal(full.sub, 'Taiwan · TPE');
  const noCode = TrackingChart.splitPlace('臺中市, 臺灣', '', '出發地未記錄');
  assert.equal(noCode.main, '臺中市');
  assert.equal(noCode.sub, '臺灣');
  const missing = TrackingChart.splitPlace('', '', '降落點未記錄');
  assert.equal(missing.main, '降落點未記錄');
  assert.equal(missing.sub, '');
});

test('formats flight duration as compact hours and minutes', () => {
  assert.equal(TrackingChart.formatDuration(539), '8h 59m');
  assert.equal(TrackingChart.formatDuration(480), '8h');
  assert.equal(TrackingChart.formatDuration(52), '52m');
  assert.equal(TrackingChart.formatDuration(null), '—');
});

test('labels sparse nights as intermittent and late starts as later shared', () => {
  assert.equal(TrackingChart.inferPattern(['night', '', '', 'night', '', '', '']).key, 'intermittent');
  assert.equal(TrackingChart.inferPattern(['', '', 'night', 'night', 'nap', '', '']).key, 'later_shared');
  assert.equal(TrackingChart.inferPattern(['night', 'night', 'night', 'night', '', '', '']).key, 'later_forgetting');
  assert.equal(TrackingChart.inferPattern(['night', 'night', 'night', 'night', 'night', 'night', 'night']).key, 'regular');
});

test('clamps timeline hour scale and keeps the pinch anchor in place', () => {
  assert.equal(TrackingChart.clampHourPx(3), 4);
  assert.equal(TrackingChart.clampHourPx(40), 28);
  assert.equal(TrackingChart.clampHourPx(8.24), 8.2);
  const next = TrackingChart.scrollLeftForAnchor(100, 200, 0, 88, 8, 16);
  assert.equal(next, ((100 + 200 - 88) / 8) * 16 - 200 + 88);
});
