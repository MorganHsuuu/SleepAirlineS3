(function () {
  const LEVELS = [
    { face: '😢', label: 'Sad', range: '0–19' },
    { face: '🙁', label: 'Low', range: '20–39' },
    { face: '😐', label: 'Neutral', range: '40–59' },
    { face: '🙂', label: 'Happy', range: '60–79' },
    { face: '😄', label: 'Delighted', range: '80–100' },
  ];
  const MINUTES_PER_DAY = 1440;
  const Y = (level) => 83 - level * 16.5;

  function dateStamp(timezone) {
    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: timezone, month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
  }

  function buildJourneys(chart) {
    return chart.participants.map((person) => {
      const points = [...person.bars, ...person.ticks].flatMap((event) => {
        const { moodAfter: score, landedAt: landingTime, endMin: minute } = event;
        if (!landingTime || !Number.isFinite(score) || score < 0 || score > 100 ||
          !Number.isFinite(minute) || minute < 0 || minute >= chart.totalMin) return [];
        const level = Math.min(4, Math.floor(score / 20));
        return [{ score, level, minute, landingTime }];
      }).sort((a, b) => a.minute - b.minute);
      return { code: person.code, points };
    });
  }

  function renderRows(chart, journeys) {
    const stamp = dateStamp(chart.timezone);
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
        const { label, face } = LEVELS[point.level];
        const detail = `${code} · ${stamp.format(Date.parse(point.landingTime))} Landing · ${label} ${point.score} pts`;
        return `<button type="button" class="mood-point mood-level-${point.level}" style="left:${point.x}%;top:${point.y}%" aria-label="${detail}" title="${detail}"><span class="mood-face" aria-hidden="true">${face}</span><span class="mood-score" aria-hidden="true">${label} ${point.score}</span></button>`;
      }).join('');
      const contents = points.length
        ? `<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">${curves}</svg>${marks}`
        : '<span class="mood-empty">No mood records for this period</span>';
      return `<div class="mood-plot" role="group" aria-label="${code} Arrival mood">${contents}</div>`;
    });
  }

  window.TrackingMood = { buildJourneys, renderRows };
  if (typeof document === 'undefined') return;
  const $ = (id) => document.getElementById(id);
  if (!$('mood-journey')) return;
  const mood = $('filter-mood');
  const photos = $('filter-photos');
  const notes = $('filter-notes');
  const moodResult = $('mood-result');
  const timeline = $('chart');
  const detail = $('mood-detail');
  let chart;
  let redraw;

  $('mood-scale').innerHTML = LEVELS.map(({ face, label, range }, index) =>
    `<li class="mood-level-${index}"><span aria-hidden="true">${face}</span>${label}<small>${range}</small></li>`
  ).reverse().join('');

  function updateLayers() {
    if (!chart) return;
    chart.showPhotos = photos.checked;
    chart.showNotes = notes.checked;
    const journeys = mood.checked ? buildJourneys(chart) : [];
    const hasMood = journeys.some((row) => row.points.length > 0);
    chart.moodRows = hasMood ? renderRows(chart, journeys) : undefined;
    moodResult.hidden = !hasMood;
    if (!hasMood) detail.textContent = '';
  }

  window.TrackingMood.setChart = (updated, render) => {
    chart = updated;
    redraw = render;
    updateLayers();
  };
  [mood, photos, notes].forEach((filter) => filter.addEventListener('change', () => {
    updateLayers();
    redraw?.();
  }));
  timeline.addEventListener('click', (event) => {
    const point = event.target.closest('.mood-point');
    if (!point) return;
    timeline.querySelector('.mood-point.selected')?.classList.remove('selected');
    point.classList.add('selected');
    detail.textContent = point.getAttribute('aria-label');
  });
})();
