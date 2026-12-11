(function () {
  const LEVELS = [
    { face: '😢', label: '難過', range: '0–19' },
    { face: '🙁', label: '低落', range: '20–39' },
    { face: '😐', label: '平靜', range: '40–59' },
    { face: '🙂', label: '開心', range: '60–79' },
    { face: '😄', label: '大笑', range: '80–100' },
  ];
  const MINUTES_PER_DAY = 1440;
  const Y = (level) => 86 - level * 18;
  const API = '/api/extended/personal/researcher';

  function buildJourneys(chart, readings) {
    const start = Date.parse(`${chart.days[0].date}T00:00:00+08:00`);
    const byFlight = new Map(readings.map((reading) => [reading.flightId, reading]));
    return chart.participants.map((person) => {
      const points = [...person.bars, ...person.ticks].flatMap((event) => {
        const reading = byFlight.get(event.flightId);
        if (!reading || reading.passengerId !== person.passengerId) return [];
        const { score, landingTime } = reading;
        const minute = (Date.parse(landingTime) - start) / 60000;
        if (!Number.isFinite(score) || score < 0 || score > 100 ||
          !Number.isFinite(minute) || minute < 0 || minute >= chart.totalMin) return [];
        const level = Math.min(4, Math.floor(score / 20));
        return [{ score, level, minute, landingTime }];
      }).sort((a, b) => a.minute - b.minute);
      return { code: person.code, points };
    });
  }

  function renderRows(chart, journeys) {
    const stamp = new Intl.DateTimeFormat('zh-TW', {
      timeZone: chart.timezone, month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    return journeys.map(({ code, points }) => {
      const coordinates = points.map((point) => ({
        ...point, x: (point.minute / chart.totalMin) * 100, y: Y(point.level),
      }));
      const curves = coordinates.slice(1).map((next, index) => {
        const prev = coordinates[index];
        const midpoint = (prev.x + next.x) * 5;
        const gap = Math.floor(next.minute / MINUTES_PER_DAY) - Math.floor(prev.minute / MINUTES_PER_DAY) > 1;
        return `<path d="M${prev.x * 10} ${prev.y} C${midpoint} ${prev.y} ${midpoint} ${next.y} ${next.x * 10} ${next.y}"${gap ? ' class="mood-gap"' : ''}/>`;
      }).join('');
      const marks = coordinates.map((point) => {
        const { label } = LEVELS[point.level];
        const detail = `${code} · ${stamp.format(Date.parse(point.landingTime))} 降落 · ${label} ${point.score} 分`;
        return `<button type="button" class="mood-point mood-level-${point.level}" style="left:${point.x}%;top:${point.y}%" aria-label="${detail}" title="${detail}"><span class="mood-score" aria-hidden="true">${label} ${point.score}</span></button>`;
      }).join('');
      const contents = points.length
        ? `<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">${curves}</svg>${marks}`
        : '<span class="mood-empty">這段期間沒有心情紀錄</span>';
      return `<div class="mood-plot" role="group" aria-label="${code} 降落心情">${contents}</div>`;
    });
  }

  window.TrackingMood = { buildJourneys, renderRows };
  if (typeof document === 'undefined') return;
  const $ = (id) => document.getElementById(id);
  const section = $('mood-journey');
  if (!section) return;
  const status = $('mood-status');
  const form = $('mood-login');
  const result = $('mood-result');
  const timeline = $('chart');
  const detail = $('mood-detail');
  let chart;
  let readings;
  let sequence = 0;
  let redraw;

  $('mood-scale').innerHTML = LEVELS.map(({ face, label, range }, index) =>
    `<li class="mood-level-${index}"><span aria-hidden="true">${face}</span>${label}<small>${range}</small></li>`
  ).reverse().join('');

  function paint() {
    if (!readings || !chart) return;
    const journeys = buildJourneys(chart, readings);
    const count = journeys.reduce((sum, row) => sum + row.points.length, 0);
    status.textContent = count
      ? `${count} 筆降落心情 · ${chart.timezone === 'Asia/Taipei' ? '台北時間' : chart.timezone}`
      : '這段期間沒有可顯示的降落心情。';
    chart.moodRows = count ? renderRows(chart, journeys) : undefined;
    result.hidden = !count;
  }

  function clearPlot() {
    readings = undefined;
    if (chart) chart.moodRows = undefined;
    result.hidden = true;
    detail.textContent = '';
  }

  async function load() {
    if (!chart || !section.open) return;
    const request = ++sequence;
    const groupId = chart.groupId;
    status.textContent = '讀取降落心情中…';
    form.hidden = true;
    try {
      const response = await fetch(`${API}/tracking-moods?groupId=${encodeURIComponent(groupId)}`, { cache: 'no-store' });
      const payload = await response.json();
      if (request !== sequence) return;
      if (response.status === 401) {
        clearPlot();
        redraw?.();
        form.hidden = false;
        status.textContent = '使用 Extended 的研發者密碼查看心情。';
        return;
      }
      if (!response.ok) throw new Error(payload.error || '暫時讀不到降落心情。');
      readings = payload.points;
      paint();
      redraw?.();
    } catch (error) {
      if (request === sequence) status.textContent = error.message || '暫時讀不到降落心情。';
    }
  }

  window.TrackingMood.setChart = (updated, render) => {
    const groupChanged = updated.groupId !== chart?.groupId;
    chart = updated;
    redraw = render;
    if (groupChanged) {
      sequence++;
      clearPlot();
      void load();
    } else if (section.open) paint();
  };
  section.addEventListener('toggle', () => {
    if (section.open) void load();
    else {
      sequence++;
      clearPlot();
      redraw?.();
    }
  });
  $('refresh-btn').addEventListener('click', load);
  timeline.addEventListener('click', (event) => {
    const point = event.target.closest('.mood-point');
    if (!point) return;
    timeline.querySelector('.mood-point.selected')?.classList.remove('selected');
    point.classList.add('selected');
    detail.textContent = point.getAttribute('aria-label');
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = $('mood-password');
    const submit = form.querySelector('button');
    submit.disabled = true;
    const body = JSON.stringify({ password: password.value });
    password.value = '';
    status.textContent = '登入中…';
    try {
      const response = await fetch(`${API}/session`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      });
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.error || '無法登入研發者入口。');
      }
      await load();
    } catch (error) {
      status.textContent = error.message || '無法登入研發者入口。';
    } finally {
      submit.disabled = false;
    }
  });
})();
