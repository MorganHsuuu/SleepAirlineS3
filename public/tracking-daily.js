(function () {
  const DAY_MIN = 1440;
  const START_MIN = 18 * 60;
  const AXIS_LEFT = 62;
  const AXIS_RIGHT = 44;
  const TOP = 28;
  const HEIGHT = 304;
  const BOTTOM = TOP + HEIGHT;
  const CHART_HEIGHT = BOTTOM + 16;
  const escapeAttribute = (value) => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const validScore = (score) => Number.isFinite(score) && score >= 0 && score <= 100;

  function timeOffset(time) {
    const [hour, minute] = time.split(':').map(Number);
    return (hour * 60 + minute - START_MIN + DAY_MIN) % DAY_MIN;
  }

  function timeLabel(offset) {
    const minute = (START_MIN + offset) % DAY_MIN;
    const nextDay = offset === DAY_MIN ? 'Next day ' : '';
    return `${nextDay}${String(Math.floor(minute / 60)).padStart(2, '0')}:00`;
  }

  function plotDaily(days) {
    const column = Math.max(62, ...days.map((day) => day.allEvents.length * 19 + 12));
    const points = days.flatMap((day, index) => day.allEvents.map((event, order) => {
      const start = timeOffset(event.takeoffTime);
      const arrival = start + event.endMin - event.startMin;
      const x = AXIS_LEFT + column * (index + (order + 1) / (day.allEvents.length + 1));
      const score = event.landedAt && validScore(event.moodAfter) ? event.moodAfter : null;
      return { event, index, x, start, arrival, score };
    }));
    return { points, column, width: AXIS_LEFT + days.length * column + AXIS_RIGHT };
  }

  function renderDaily(chart, person) {
    const { points, column, width } = plotDaily(person.days);
    const plotRight = width - AXIS_RIGHT;
    const timeY = (offset) => TOP + HEIGHT * offset / DAY_MIN;
    const scoreY = (score) => BOTTOM - HEIGHT * score / 100;
    const axes = [0, 240, 480, 720, 960, 1200, 1440].map((offset) => {
      const y = timeY(offset);
      return `<line class="daily-guide" x1="${AXIS_LEFT}" y1="${y}" x2="${plotRight}" y2="${y}"/>
        <text text-anchor="end" x="${AXIS_LEFT - 8}" y="${y + 4}">${timeLabel(offset)}</text>`;
    }).join('');
    const scoreAxis = [0, 20, 40, 60, 80, 100].map((score) =>
      `<text x="${plotRight + 8}" y="${scoreY(score) + 4}">${score}</text>`
    ).join('');

    const bars = points.map(({ event, x, start, arrival }) => {
      const y = timeY(start);
      const end = timeY(Math.min(arrival, DAY_MIN));
      const clipped = arrival > DAY_MIN;
      const label = `${person.code} ${event.takeoffDate} ${event.takeoffTime} Takeoff · ${event.landingTime} Landing · ${event.durationLabel}${clipped ? ' · Outside chart range' : ''}`;
      const cut = clipped ? `<path class="daily-cut" d="M${x - 3},${end - 5} L${x},${end} L${x + 3},${end - 5}"/>` : '';
      const note = event.arrivalNote ? `<circle class="daily-note-mark" cx="${x}" cy="${Math.max(TOP - 5, y - 5)}" r="3"/>` : '';
      return `<g class="daily-bar${event.open ? ' open' : ''}" tabindex="0" role="button" aria-label="${escapeAttribute(label)}" data-flight="${escapeAttribute(event.flightId)}">
        <title>${escapeAttribute(label)}</title>
        <rect class="daily-hit" x="${x - 9}" width="18" y="${y - 8}" height="${Math.max(8, end - y) + 16}"/>
        <rect class="daily-interval" x="${x - 6}" width="12" y="${y}" height="${Math.max(3, end - y)}" rx="1.5"/>
        ${cut}${note}
      </g>`;
    }).join('');

    let previous;
    const scores = points.map((point) => {
      if (point.score == null) {
        previous = undefined;
        return '';
      }
      const y = scoreY(point.score);
      const line = previous && point.index - previous.index <= 1
        ? `<line x1="${previous.x}" y1="${scoreY(previous.score)}" x2="${point.x}" y2="${y}"/>`
        : '';
      previous = point;
      return `${line}<circle cx="${point.x}" cy="${y}" r="3.6"/>`;
    }).join('');

    const tableRows = [
      ['Takeoff', (event) => event.takeoffTime],
      ['Landing', (event) => event.landingTime],
      ['Duration', (event) => event.durationLabel],
      ['Mood', (event) => event.landedAt && validScore(event.moodAfter) ? event.moodAfter : '—'],
    ].map(([label, value]) => `<tr><th scope="row">${label}</th>${person.days.map((day) =>
      `<td>${day.allEvents.map((event) => `<span>${value(event)}</span>`).join('') || '—'}</td>`
    ).join('')}<td aria-hidden="true"></td></tr>`).join('');

    return `<svg class="daily-chart" viewBox="0 0 ${width} ${CHART_HEIGHT}" role="group" aria-label="${person.code} Daily flight times and post-landing mood">
      <text x="12" y="14">Time</text><text x="${plotRight + 8}" y="14">Mood</text>
      ${axes}${scoreAxis}${bars}<g class="daily-series" aria-hidden="true">${scores}</g>
    </svg>
    <table class="daily-table" aria-label="${person.code} Daily scores and flight times" style="--day-width:${column / width * 100}%">
      <colgroup><col style="width:${AXIS_LEFT / width * 100}%">${chart.days.map(() => '<col class="daily-day-column">').join('')}<col style="width:${AXIS_RIGHT / width * 100}%"></colgroup>
      <thead><tr><th scope="col">Date</th>${chart.days.map((day) => `<th scope="col">${day.short}</th>`).join('')}<td aria-hidden="true"></td></tr></thead>
      <tbody>${tableRows}</tbody>
    </table>`;
  }

  const panel = document.getElementById('tracking-daily-panel');
  const select = document.getElementById('daily-passenger');
  const status = document.getElementById('daily-status');
  const scroll = document.getElementById('daily-scroll');
  const content = document.getElementById('daily-content');
  let chart;

  function render() {
    if (!chart || panel.hidden) return;
    const person = chart.participants.find((item) => item.passengerId === select.value);
    status.hidden = Boolean(person);
    scroll.hidden = !person;
    if (!person) {
      status.textContent = 'No participant records in this terminal.';
      return;
    }
    const left = scroll.scrollLeft;
    const { width } = plotDaily(person.days);
    content.style.minWidth = `${width}px`;
    content.innerHTML = renderDaily(chart, person);
    scroll.scrollLeft = left;
  }

  window.TrackingDaily = {
    setChart(updated) {
      chart = updated;
      const selected = select.value;
      select.replaceChildren(...chart.participants.map((person) => new Option(person.code, person.passengerId)));
      if (chart.participants.some((person) => person.passengerId === selected)) select.value = selected;
      select.disabled = !chart.participants.length;
      render();
    },
    showError(message) {
      status.textContent = message;
      status.hidden = false;
    },
  };

  select.addEventListener('change', render);
  document.addEventListener('tracking:view-shown', render);
  function openFlight(event) {
    const flight = event.target.closest?.('[data-flight]');
    if (!flight) return;
    const person = chart.participants.find((item) => item.passengerId === select.value);
    if (person) document.dispatchEvent(new CustomEvent('tracking:open-flight', {
      detail: { code: person.code, flightId: flight.getAttribute('data-flight') },
    }));
  }
  content.addEventListener('click', openFlight);
  content.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openFlight(event);
    }
  });
})();
