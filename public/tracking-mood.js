(function () {
  const LEVELS = [
    { face: '😢', label: '難過', range: '0–19' },
    { face: '🙁', label: '低落', range: '20–39' },
    { face: '😐', label: '平靜', range: '40–59' },
    { face: '🙂', label: '開心', range: '60–79' },
    { face: '😄', label: '大笑', range: '80–100' },
  ];
  const MINUTES_PER_DAY = 1440;
  const Y = (level) => 83 - level * 16.5;
  const API = '/api/extended/personal/researcher';
  const CARD_PAGE_SIZE = 8;

  function dateStamp(timezone) {
    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: timezone, month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
  }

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
        const detail = `${code} · ${stamp.format(Date.parse(point.landingTime))} 降落 · ${label} ${point.score} 分`;
        return `<button type="button" class="mood-point mood-level-${point.level}" style="left:${point.x}%;top:${point.y}%" aria-label="${detail}" title="${detail}"><span class="mood-face" aria-hidden="true">${face}</span><span class="mood-score" aria-hidden="true">${label} ${point.score}</span></button>`;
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
  if (!$('mood-journey')) return;
  const status = $('tracking-research-status');
  const filters = $('tracking-filters');
  const mood = $('filter-mood');
  const photos = $('filter-photos');
  const notes = $('filter-notes');
  const moodResult = $('mood-result');
  const timeline = $('chart');
  const detail = $('mood-detail');
  const gallery = $('arrival-gallery');
  const cards = $('arrival-cards');
  const more = $('arrival-more');
  let chart;
  let arrivals;
  let sequence = 0;
  let redraw;
  let cardLimit = CARD_PAGE_SIZE;
  const viewKey = new URLSearchParams(window.location.hash.slice(1)).get('view');
  if (viewKey) window.history.replaceState(null, '', window.location.pathname + window.location.search + '#mood-journey');
  const access = viewKey
    ? fetch(`${API}/tracking-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: viewKey }),
      cache: 'no-store',
    }).then((response) => response.ok ? '' : '追蹤連結無效。')
      .catch(() => '暫時無法開啟追蹤連結。')
    : Promise.resolve('');

  $('mood-scale').innerHTML = LEVELS.map(({ face, label, range }, index) =>
    `<li class="mood-level-${index}"><span aria-hidden="true">${face}</span>${label}<small>${range}</small></li>`
  ).reverse().join('');

  function paintMood() {
    if (!arrivals || !chart || !mood.checked) {
      if (chart) chart.moodRows = undefined;
      moodResult.hidden = true;
      detail.textContent = '';
      return;
    }
    const journeys = buildJourneys(chart, arrivals);
    const count = journeys.reduce((sum, row) => sum + row.points.length, 0);
    chart.moodRows = count ? renderRows(chart, journeys) : undefined;
    moodResult.hidden = !count;
  }

  function createCard({ code, arrival, event, time }, stamp) {
    const card = document.createElement('article');
    card.className = 'arrival-card';
    const heading = document.createElement('header');
    const passenger = document.createElement('strong');
    passenger.textContent = code;
    const when = document.createElement('time');
    when.dateTime = arrival.landingTime;
    when.textContent = stamp.format(time) + ' 降落';
    heading.append(passenger, when);
    if (event.arrivalLocation) {
      const place = document.createElement('span');
      place.textContent = event.arrivalLocation;
      heading.append(place);
    }
    card.append(heading);
    if (photos.checked) {
      const frame = document.createElement('figure');
      const image = document.createElement('img');
      const fallback = `/api/scenery-image?flightId=${encodeURIComponent(arrival.flightId)}`;
      const direct = /^https:\/\//i.test(arrival.photo || '');
      let triedFallback = !direct;
      image.loading = 'lazy';
      image.decoding = 'async';
      image.referrerPolicy = 'no-referrer';
      image.alt = event.arrivalLocation ? `${event.arrivalLocation}的降落風景` : '降落風景';
      image.onerror = () => {
        if (!triedFallback) {
          triedFallback = true;
          image.src = fallback;
          return;
        }
        const missing = document.createElement('figcaption');
        missing.textContent = '照片暫時無法顯示';
        frame.replaceChildren(missing);
      };
      image.src = direct ? arrival.photo : fallback;
      frame.append(image);
      card.append(frame);
    }
    if (notes.checked && arrival.note) {
      const note = document.createElement('blockquote');
      note.textContent = arrival.note;
      card.append(note);
    }
    return card;
  }

  function paintGallery(append = false) {
    gallery.hidden = !arrivals || (!photos.checked && !notes.checked);
    if (gallery.hidden) {
      cards.replaceChildren();
      return;
    }
    const byFlight = new Map(arrivals.map((arrival) => [arrival.flightId, arrival]));
    const items = chart.participants.flatMap((person) =>
      [...person.bars, ...person.ticks].flatMap((event) => {
        const arrival = byFlight.get(event.flightId);
        if (!arrival || arrival.passengerId !== person.passengerId || (!photos.checked && !arrival.note)) return [];
        const time = Date.parse(arrival.landingTime);
        return Number.isFinite(time) ? [{ code: person.code, arrival, event, time }] : [];
      })
    ).sort((a, b) => b.time - a.time);
    const stamp = dateStamp(chart.timezone);
    const visible = items.slice(append ? cards.childElementCount : 0, cardLimit)
      .map((item) => createCard(item, stamp));
    if (append) cards.append(...visible);
    else cards.replaceChildren(...visible);
    $('arrival-count').textContent = items.length
      ? `最新 ${Math.min(cardLimit, items.length)}／${items.length} 筆 · 台北時間`
      : '這段期間沒有符合篩選條件的紀錄。';
    more.hidden = items.length <= cardLimit;
  }

  async function load() {
    if (!chart) return;
    const request = ++sequence;
    const groupId = chart.groupId;
    try {
      const accessError = await access;
      if (request !== sequence) return;
      const response = await fetch(`${API}/tracking-arrivals?groupId=${encodeURIComponent(groupId)}`, { cache: 'no-store' });
      const payload = await response.json();
      if (request !== sequence) return;
      status.hidden = true;
      if (response.status === 401) {
        arrivals = undefined;
        filters.hidden = true;
        status.textContent = accessError || '請用專用追蹤連結開啟完整紀錄。';
        status.hidden = false;
        paintMood();
        paintGallery();
        redraw?.();
        return;
      }
      if (!response.ok) throw new Error(payload.error || '暫時讀不到降落紀錄。');
      arrivals = payload.arrivals;
      filters.hidden = false;
      paintMood();
      paintGallery();
      redraw?.();
    } catch (error) {
      if (request !== sequence) return;
      status.textContent = error.message || '暫時讀不到降落紀錄。';
      status.hidden = false;
    }
  }

  window.TrackingMood.setChart = (updated, render) => {
    const groupChanged = updated.groupId !== chart?.groupId;
    const rosterChanged = updated.participants.length !== chart?.participants.length;
    chart = updated;
    redraw = render;
    if (groupChanged) {
      cardLimit = CARD_PAGE_SIZE;
      arrivals = undefined;
      filters.hidden = true;
      paintMood();
      paintGallery();
      void load();
    } else {
      paintMood();
      if (rosterChanged) paintGallery();
    }
  };
  mood.addEventListener('change', () => {
    paintMood();
    redraw?.();
  });
  [photos, notes].forEach((filter) => filter.addEventListener('change', () => {
    cardLimit = CARD_PAGE_SIZE;
    paintGallery();
  }));
  more.addEventListener('click', () => {
    cardLimit += CARD_PAGE_SIZE;
    paintGallery(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void load();
  });
  $('refresh-btn').addEventListener('click', load);
  timeline.addEventListener('click', (event) => {
    const point = event.target.closest('.mood-point');
    if (!point) return;
    timeline.querySelector('.mood-point.selected')?.classList.remove('selected');
    point.classList.add('selected');
    detail.textContent = point.getAttribute('aria-label');
  });
})();
