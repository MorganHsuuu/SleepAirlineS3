(function () {
  // Paired by questionnaire ID and submission date in the supplied response sheet.
  const source = 'Pre 11/11 · Post 12/2–12/4';
  const measures = [
    {
      name: 'Beck Depression Inventory-II (BDI-II)', title: 'Depressive symptoms', source, min: 0, max: 63,
      description: 'Higher scores indicate more severe self-reported symptoms over the past two weeks.',
      meaning: ['symptom scores decreased', 'symptom scores increased'],
      scoring: '21 items, each scored 0–3.',
      rows: [['001', 11, 13], ['002', 1, 2], ['003', 20, 10], ['004', 12, 14], ['005', 18, 11]],
    },
    {
      name: 'Short Empowerment Scale', title: 'Perceived agency and empowerment', source, min: 9, max: 45,
      description: 'Higher scores indicate stronger perceived ability to influence life and take action.',
      meaning: ['empowerment scores decreased', 'empowerment scores increased'],
      scoring: '9 items, scored 1–5; items 2 and 8 are reverse-scored.',
      rows: [['001', 30, 29], ['002', 36, 35], ['003', 27, 28], ['004', 33, 33], ['005', 34, 32]],
    },
  ];
  // These P labels are for the assessment cohort.
  const participantProfiles = {
    '001': {
      label: 'P1', background: 'Design, master’s year 1 · Woman',
      schedule: 'Sleeps around 02:00, wakes 10:00–11:00',
      details: [
        ['Before bed', 'A heavy course load makes it difficult to stop working. Starts listening to AI short stories while getting ready for bed, then listens until falling asleep.'],
        ['Waking up', 'Keeps a basic routine on class days; allows extra sleep after a particularly productive day.'],
        ['Priorities', 'Values sleep quality over duration. A thick duvet, plush toy and pillows supporting the limbs provide comfort.'],
      ],
    },
    '002': {
      label: 'P2', background: 'Design, undergraduate year 4 · Woman',
      schedule: 'Bed 23:30–01:00, up 08:30–09:30',
      details: [
        ['Before bed', 'Often scrolls on the phone and sometimes stays up talking. After busy days, delays bedtime to make time for herself.'],
        ['Stress and sleep', 'Moderate stress delays sleep. When overwhelmed, chooses sleep and leaves work until tomorrow. Writes down the next day’s tasks and schedule to reduce rumination.'],
        ['Waking up', 'Usually wakes naturally; an alarm sets the latest wake-up time. Sometimes records waking time to review bedtime habits.'],
      ],
    },
    '003': {
      label: 'P3', background: 'Electrical engineering · Woman',
      schedule: 'Sleeps around 00:30, recently wakes around 07:00; weekends about 10:00',
      details: [
        ['Before bed', 'Keeps a fairly regular schedule, aiming to sleep before 01:00 for about six hours before a 07:00 wake-up.'],
        ['Waking up', 'Admissions or school-related stress can lead to early waking. Snoozes once at most on class days, up to four or five times on free days.'],
        ['Priorities', 'Previously tracked sleep with a watch; now relies primarily on how she feels when waking.'],
      ],
    },
    '004': {
      label: 'P4', background: 'Design, master’s year 2 · Man',
      schedule: 'Sleeps around 01:00; weekdays up 08:30, weekends 09:00',
      details: [
        ['Before bed', 'Scrolls Instagram while lying on his side. Uses a warm bedside light, then prefers complete darkness for sleep.'],
        ['Waking up', 'Hears the first alarm and gets up at the second one five minutes later. Exam preparation disrupts his routine, but he reports falling asleep easily.'],
        ['Priorities', 'Sees sleep as rest and stress relief. Has not tracked sleep and hopes for eight hours when his schedule allows.'],
      ],
    },
    '005': {
      label: 'P5', background: 'Electrical engineering, undergraduate year 4 · Man',
      schedule: 'Busy days: sleeps around 03:00, up after 06:00 for early classes or about 09:00 without classes',
      details: [
        ['Before bed', 'During admissions, project and exam periods, works past 02:00 and watches videos in bed until sleepy. Light enters near the bed; air conditioning helps in summer.'],
        ['Waking up', 'Sets several alarms and a phone shortcut that raises the volume and plays music. Ideally goes to bed shortly after midnight and wakes naturally around 08:00 on weekends.'],
        ['Priorities', 'Values next-day alertness. Previously used Apple Watch to compare awakenings, deep sleep and daytime energy; now mostly relies on personal experience.'],
      ],
    },
  };
  const unconfirmed = {
    name: 'Earlier scores (scale unconfirmed)', source: 'Earlier screenshot',
    rows: [['P1', 11, 10], ['P2', 13, 4], ['P3', 13, 8], ['P4', 6, 3], ['P5', 10, 5]],
  };

  const responseStyles = [
    ['Rumination', 23, 21.2, 'Frequency of repeatedly thinking about negative feelings and their causes'],
    ['Distraction', 26.6, 25.4, 'Frequency of shifting attention through other activities'],
  ];

  const sleepChanges = [
    ['Less than usual', 4, 2],
    ['More than usual', 1, 3],
    ['Same as usual', 0, 0],
  ];

  const themes = [
    ['Anticipation and motivation to wake', '3 / 5', 'Explicitly anticipated destinations or window views. Some also described exploration through choosing a heading.'],
    ['Bedtime and waking transitions', '5 / 5', 'Responses described winding down, noticing present feelings, checking arrival destinations and listening to announcements.'],
    ['Novelty and cultural exploration', '1 / 5', 'One response described fading novelty and wanted more local culture, time-zone and everyday-life details.'],
    ['Interaction and recording issues', '5 / 5', 'Responses mentioned Wi-Fi, sound or volume, dial or button interaction, and incorrect date or flight categorization.'],
  ];

  const signed = (value) => value > 0 ? `+${value}` : String(value).replace('-', '−');
  const mean = (rows, index) => rows.reduce((sum, row) => sum + row[index], 0) / rows.length;
  const rounded = (value) => Number(value.toFixed(1));

  function changeText(value) {
    if (value === 0) return 'No change';
    return `${value < 0 ? '↓ Down' : '↑ Up'} ${Math.abs(value)} ${Math.abs(value) === 1 ? 'pt' : 'pts'}`;
  }

  function renderMeasure({ name, title, description, rows, min, max, meaning, scoring }) {
    const bar = (value, phase) => `<div class="assessment-score-bar">
      <span class="assessment-phase">${phase === 'before' ? 'Pre' : 'Post'}</span>
      <div class="assessment-bar-track" aria-hidden="true"><i class="${phase}" style="width:${(value - min) / (max - min) * 100}%"></i></div>
      <strong>${value}</strong>
    </div>`;
    const cells = rows.map(([id, before, after]) => {
      const delta = after - before;
      return `<tr>
        <th scope="row">${participantProfiles[id].label}<small class="assessment-questionnaire-id">${id}</small></th>
        <td>${bar(before, 'before')}${bar(after, 'after')}</td>
        <td><span class="assessment-change ${delta === 0 ? 'flat' : delta < 0 ? 'down' : 'up'}">${changeText(delta)}</span></td>
      </tr>`;
    }).join('');
    const beforeMean = rounded(mean(rows, 1));
    const afterMean = rounded(mean(rows, 2));
    const deltaMean = rounded(afterMean - beforeMean);
    const lower = rows.filter(([, before, after]) => after < before).length;
    const higher = rows.filter(([, before, after]) => after > before).length;
    const unchanged = rows.length - lower - higher;
    return `<article class="assessment-card assessment-measure">
      <div class="assessment-measure-title">
        <div><h2>${title}</h2><p>${name}</p></div>
        <span class="assessment-range">${min}–${max} pts</span>
      </div>
      <p class="assessment-description">${description}</p>
      <div class="assessment-group-result">
        <div class="assessment-average"><small>Pre-test mean</small><strong>${beforeMean}</strong></div>
        <span class="assessment-average-arrow" aria-hidden="true">→</span>
        <div class="assessment-average after"><small>Post-test mean</small><strong>${afterMean}</strong></div>
        <div class="assessment-average-delta"><small>Mean change</small><strong>${changeText(deltaMean)}</strong></div>
      </div>
      <div class="assessment-distribution">
        <span><b>${lower}</b> ${meaning[0]}</span>
        <span><b>${higher}</b> ${meaning[1]}</span>
        <span><b>${unchanged}</b> unchanged</span>
      </div>
      <table class="assessment-comparison" aria-label="${name} pre/post score comparison">
        <thead><tr>
          <th scope="col">ID</th><th scope="col">Pre / post <small>（${min}–${max} pts）</small></th><th scope="col">Change</th>
        </tr></thead>
        <tbody>${cells}</tbody>
      </table>
      <details class="assessment-method"><summary>Scoring</summary><p>${scoring}</p></details>
    </article>`;
  }

  function renderParticipantChanges() {
    const [depression, empowerment] = measures;
    const empowermentById = new Map(empowerment.rows.map(([id, before, after]) => [id, [before, after]]));
    const direction = (delta) => delta < 0 ? 'decreased' : delta > 0 ? 'increased' : 'unchanged';
    return depression.rows.map(([id, before, after]) => {
      const [powerBefore, powerAfter] = empowermentById.get(id);
      const { label, background, schedule, details } = participantProfiles[id];
      const symptomDelta = after - before;
      const powerDelta = powerAfter - powerBefore;
      return `<article class="assessment-card assessment-person">
        <header class="assessment-person-header">
          <h3>${label}</h3><span>Survey ${id}</span>
        </header>
        <p class="assessment-person-background">${background}</p>
        <p class="assessment-person-schedule">${schedule}</p>
        <div class="assessment-person-score">
          <span>Depressive symptoms</span>
          <strong>${before} → ${after}</strong>
          <small>${changeText(symptomDelta)}</small>
        </div>
        <div class="assessment-person-score">
          <span>Empowerment</span>
          <strong>${powerBefore} → ${powerAfter}</strong>
          <small>${changeText(powerDelta)}</small>
        </div>
        <p>Self-reported depressive symptoms ${direction(symptomDelta)}; empowerment ${direction(powerDelta)}.</p>
        <details class="assessment-profile">
          <summary>Baseline interview</summary>
          <dl>${details.map(([heading, text]) => `<dt>${heading}</dt><dd>${text}</dd>`).join('')}</dl>
        </details>
      </article>`;
    }).join('');
  }

  function renderResponseStyles() {
    return `<article class="assessment-card">
      <h2>Coping with low mood</h2>
      <p>Chinese Response Styles Questionnaire, Short Form (CRSQ-SF) · 10–40 points per subscale · Preliminary scoring</p>
      <p class="assessment-description">Higher scores reflect more frequent use of each coping style. Both styles may coexist.</p>
      ${responseStyles.map(([name, before, after, description]) => `
        <div class="assessment-style">
          <h3>${name}</h3><p>${description}</p>
          <div class="assessment-summary">
            <div><small>Pre → post mean</small><strong>${before} → ${after}</strong></div>
            <div><small>Mean change</small><strong>${changeText(rounded(after - before))}</strong></div>
          </div>
        </div>`).join('')}
      <p class="assessment-counts">Preliminary grouping of 10 rumination and 10 distraction items, scored 1–4. Verify the original scoring key before reporting.</p>
    </article>`;
  }

  function renderSleepChanges() {
    return `<article class="assessment-card">
      <h2>Sleep compared with usual habits</h2>
      <p>BDI-II item 16 · Count · n=5</p>
      <p class="assessment-description">Self-reported sleep amount compared with usual habits. Sleep amount alone does not determine quality.</p>
      <table class="assessment-sleep-table">
        <thead><tr><th scope="col">Response</th><th scope="col">Pre-test</th><th scope="col">Post-test</th></tr></thead>
        <tbody>${sleepChanges.map(([label, before, after]) => `<tr><th scope="row">${label}</th><td>${before} people</td><td>${after} people</td></tr>`).join('')}</tbody>
      </table>
    </article>`;
  }

  function renderUnconfirmed() {
    const rows = unconfirmed.rows.map(([id, before, after]) => `<tr>
      <th scope="row">${id}</th><td>${before}</td><td>${after}</td><td class="assessment-delta">${signed(after - before)}</td>
    </tr>`).join('');
    return `<details class="assessment-card assessment-unconfirmed">
      <summary>${unconfirmed.name}・P1–P5</summary>
      <p>The earlier screenshot did not identify its instrument, score range or correspondence with survey IDs. Original scores are retained for verification.</p>
      <table class="assessment-sleep-table">
        <thead><tr><th scope="col">ID</th><th scope="col">Pre-test</th><th scope="col">Post-test</th><th scope="col">Difference</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </details>`;
  }

  function renderThemes() {
    return themes.map(([name, count, description]) => `<article class="assessment-card assessment-theme">
      <div><h3>${name}</h3><strong>${count}</strong></div>
      <p>${description}</p>
    </article>`).join('');
  }

  function downloadScores() {
    const rows = [['Data type', 'Source', 'ID', 'Measure', 'Pre-test', 'Post-test', 'Difference', 'Range or unit']];
    for (const { source, name, rows: scores, min, max } of measures) {
      for (const [id, before, after] of scores) rows.push(['Paired scale', source, id, name, before, after, after - before, `${min}–${max} pts`]);
    }
    for (const [name, before, after] of responseStyles) {
      rows.push(['Mean score (n=5)', source, '', `CRSQ-SF ${name} (key unconfirmed)`, before, after, rounded(after - before), '10–40 pts']);
    }
    for (const [name, before, after] of sleepChanges) {
      rows.push(['Count (n=5)', source, '', `BDI-II item 16: ${name}`, before, after, after - before, 'People']);
    }
    for (const [id, before, after] of unconfirmed.rows) {
      rows.push(['Unconfirmed', unconfirmed.source, id, unconfirmed.name, before, after, after - before, 'Pending verification']);
    }
    const csv = rows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'sleep-airline-pre-post-scores.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const views = [
    { key: 'flight-log', link: 'timeline-link', panel: 'tracking-timeline-panel' },
    { key: 'daily', link: 'daily-link', panel: 'tracking-daily-panel' },
    { key: 'pre-post', link: 'assessment-link', panel: 'tracking-assessment-panel' },
  ];

  function showView() {
    const selected = views.find((view) => `#${view.key}` === window.location.hash) || views[0];
    for (const view of views) {
      const active = view === selected;
      document.getElementById(view.panel).hidden = !active;
      const link = document.getElementById(view.link);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    document.dispatchEvent(new Event('tracking:view-shown'));
  }

  document.getElementById('assessment-charts').innerHTML = measures.map(renderMeasure).join('');
  document.getElementById('assessment-participants').innerHTML = renderParticipantChanges();
  document.getElementById('assessment-additional').innerHTML = renderSleepChanges() + renderResponseStyles();
  document.getElementById('assessment-unconfirmed').innerHTML = renderUnconfirmed();
  document.getElementById('assessment-themes').innerHTML = renderThemes();
  document.getElementById('assessment-download').addEventListener('click', downloadScores);
  window.addEventListener('hashchange', showView);
  showView();
})();
