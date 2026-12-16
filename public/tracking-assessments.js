(function () {
  const measures = [
    {
      name: '前後測分數', source: '左表', codes: 'P1–P5', max: 20,
      rows: [['P1', 11, 10], ['P2', 13, 4], ['P3', 13, 8], ['P4', 6, 3], ['P5', 10, 5]],
    },
    {
      name: '最近兩週感受', source: '右表', codes: '001–005', max: 20,
      rows: [['001', 11, 13], ['002', 1, 2], ['003', 20, 10], ['004', 12, 14], ['005', 18, 11]],
    },
    {
      name: '短式權能', source: '右表', codes: '001–005', max: 40,
      rows: [['001', 30, 29], ['002', 36, 35], ['003', 27, 28], ['004', 33, 33], ['005', 34, 32]],
    },
  ];

  const signed = (value) => value > 0 ? `+${value}` : String(value).replace('-', '−');

  function renderMeasure({ name, source, codes, rows, max }) {
    const ticks = [0, 25, 50, 75, 100].map((percent) =>
      `<span style="left:${percent}%">${max * percent / 100}</span>`
    ).join('');
    const cells = rows.map(([id, before, after]) => {
      const start = before / max * 100;
      const end = after / max * 100;
      return `<tr>
        <th scope="row">${id}</th>
        <td><div class="assessment-plot" aria-hidden="true">
          <i class="assessment-segment" style="left:${Math.min(start, end)}%;width:${Math.abs(end - start)}%"></i>
          <i class="assessment-dot before" style="left:${start}%"></i>
          <i class="assessment-dot after" style="left:${end}%"></i>
        </div></td>
        <td>${before}</td><td>${after}</td><td class="assessment-delta">${signed(after - before)}</td>
      </tr>`;
    }).join('');
    return `<article class="assessment-card">
      <h2>${name}</h2><p>${source} · ${codes}</p>
      <table class="assessment-table" aria-label="${name}前後測分數">
        <thead><tr>
          <th scope="col">編號</th><th scope="col"><div class="assessment-axis" aria-label="分數刻度">${ticks}</div></th>
          <th scope="col">前測</th><th scope="col">後測</th><th scope="col">差值</th>
        </tr></thead>
        <tbody>${cells}</tbody>
      </table>
    </article>`;
  }

  function downloadScores() {
    const rows = [['來源', '編號', '指標', '前測', '後測', '差值']];
    for (const { source, name, rows: scores } of measures) {
      for (const [id, before, after] of scores) rows.push([source, id, name, before, after, after - before]);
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
  document.getElementById('assessment-download').addEventListener('click', downloadScores);
  window.addEventListener('hashchange', showView);
  showView();
})();
