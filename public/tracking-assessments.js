(function () {
  // Paired by questionnaire ID and submission date in the supplied response sheet.
  const source = '11/11 前測・12/2–12/4 後測';
  const measures = [
    {
      name: '貝克憂鬱量表第二版（BDI-II）', source, min: 0, max: 63,
      description: '21 題，各 0–3 分。分數越高，代表過去兩週自陳的憂鬱症狀程度越高。',
      ticks: [0, 15, 30, 45, 63],
      rows: [['001', 11, 13], ['002', 1, 2], ['003', 20, 10], ['004', 12, 14], ['005', 18, 11]],
    },
    {
      name: '短式權能量表', source, min: 9, max: 45,
      description: '9 題，各 1–5 分，第 2、8 題反向計分。分數越高，代表自陳的權能感越高。',
      ticks: [9, 18, 27, 36, 45],
      rows: [['001', 30, 29], ['002', 36, 35], ['003', 27, 28], ['004', 33, 33], ['005', 34, 32]],
    },
  ];
  const unconfirmed = {
    name: '原圖分數（量表名稱待確認）', source: '先前提供的截圖',
    rows: [['P1', 11, 10], ['P2', 13, 4], ['P3', 13, 8], ['P4', 6, 3], ['P5', 10, 5]],
  };

  const responseStyles = [
    ['反芻反應', 23, 21.2, '反覆思考負面感受、成因與處境的頻率'],
    ['分心反應', 26.6, 25.4, '透過活動或轉移注意力因應低落的頻率'],
  ];

  const sleepChanges = [
    ['比平常睡得少一些', 4, 2],
    ['比平常睡得多一些', 1, 3],
    ['與平常相同', 0, 0],
  ];

  const themes = [
    ['旅程期待與起床動機', '3 / 5', '明確提到期待目的地或窗外景色。一些人也提到方向選擇帶來探索感。'],
    ['睡前與起床的轉換', '5 / 5', '回覆中出現睡前放鬆、留意當下感受、醒來先看降落地點、聽廣播等不同經驗。'],
    ['新鮮感與文化探索', '1 / 5', '有回覆提到新鮮感隨重複內容減弱，期待更具當地特色、時差與生活差異的資訊。'],
    ['操作與紀錄問題', '5 / 5', '回覆提及 Wi-Fi、音量或聲音、旋鈕與按鍵操作、日期與航班歸類錯誤。'],
  ];

  const signed = (value) => value > 0 ? `+${value}` : String(value).replace('-', '−');
  const mean = (rows, index) => rows.reduce((sum, row) => sum + row[index], 0) / rows.length;
  const rounded = (value) => Number(value.toFixed(1));

  function renderMeasure({ name, source, description, rows, min, max, ticks }) {
    const position = (score) => (score - min) / (max - min) * 100;
    const axis = ticks.map((score) =>
      `<span style="left:${position(score)}%">${score}</span>`
    ).join('');
    const cells = rows.map(([id, before, after]) => {
      const start = position(before);
      const end = position(after);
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
    const beforeMean = mean(rows, 1);
    const afterMean = mean(rows, 2);
    const lower = rows.filter(([, before, after]) => after < before).length;
    const higher = rows.filter(([, before, after]) => after > before).length;
    return `<article class="assessment-card">
      <h2>${name}</h2>
      <p>${source}・${min}–${max} 分・n=${rows.length}</p>
      <p class="assessment-description">${description}</p>
      <div class="assessment-summary">
        <div><small>平均分數</small><strong>${rounded(beforeMean)} → ${rounded(afterMean)}</strong></div>
        <div><small>平均差值</small><strong>${signed(rounded(afterMean - beforeMean))}</strong></div>
      </div>
      <table class="assessment-table" aria-label="${name}前後測分數">
        <thead><tr>
          <th scope="col">編號</th><th scope="col"><div class="assessment-axis" aria-label="分數刻度">${axis}</div></th>
          <th scope="col">前測</th><th scope="col">後測</th><th scope="col">差值</th>
        </tr></thead>
        <tbody>${cells}</tbody>
      </table>
      <p class="assessment-counts">降低 ${lower} 人・持平 ${rows.length - lower - higher} 人・升高 ${higher} 人</p>
    </article>`;
  }

  function renderResponseStyles() {
    return `<article class="assessment-card">
      <h2>中文反應風格量表短版（CRSQ-SF）</h2>
      <p>20 題・兩個分量表各 10 題・各 10–40 分・n=5</p>
      <p class="assessment-description">分數越高代表該反應方式越頻繁，兩種反應方式可以同時出現。</p>
      ${responseStyles.map(([name, before, after, description]) => `
        <div class="assessment-style">
          <h3>${name}</h3><p>${description}</p>
          <div class="assessment-summary">
            <div><small>前測 → 後測平均</small><strong>${before} → ${after}</strong></div>
            <div><small>平均差值</small><strong>${signed(rounded(after - before))}</strong></div>
          </div>
        </div>`).join('')}
      <p class="assessment-counts">依題意對照 10 題反芻、10 題分心，採 1–4 分加總。正式報告請核對原量表計分鍵。</p>
    </article>`;
  }

  function renderSleepChanges() {
    return `<article class="assessment-card">
      <h2>與平常相比的睡眠習慣</h2>
      <p>BDI-II 第 16 題・人數・n=5</p>
      <p class="assessment-description">填答時對睡眠多寡的自陳比較。多睡或少睡本身無法判定睡眠品質。</p>
      <table class="assessment-sleep-table">
        <thead><tr><th scope="col">回答</th><th scope="col">前測</th><th scope="col">後測</th></tr></thead>
        <tbody>${sleepChanges.map(([label, before, after]) => `<tr><th scope="row">${label}</th><td>${before} 人</td><td>${after} 人</td></tr>`).join('')}</tbody>
      </table>
    </article>`;
  }

  function renderUnconfirmed() {
    const rows = unconfirmed.rows.map(([id, before, after]) => `<tr>
      <th scope="row">${id}</th><td>${before}</td><td>${after}</td><td class="assessment-delta">${signed(after - before)}</td>
    </tr>`).join('');
    return `<details class="assessment-card assessment-unconfirmed">
      <summary>${unconfirmed.name}・P1–P5</summary>
      <p>先前提供的截圖未標示量表名稱、計分範圍及 P1–P5 與 001–005 的對照。保留原數字供核對。</p>
      <table class="assessment-sleep-table">
        <thead><tr><th scope="col">編號</th><th scope="col">前測</th><th scope="col">後測</th><th scope="col">差值</th></tr></thead>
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
    const rows = [['資料類型', '來源', '編號', '指標', '前測', '後測', '差值', '分數範圍或單位']];
    for (const { source, name, rows: scores, min, max } of measures) {
      for (const [id, before, after] of scores) rows.push(['配對量表', source, id, name, before, after, after - before, `${min}–${max} 分`]);
    }
    for (const [name, before, after] of responseStyles) {
      rows.push(['平均分數（n=5）', source, '', `CRSQ-SF ${name}（計分鍵待核）`, before, after, rounded(after - before), '10–40 分']);
    }
    for (const [name, before, after] of sleepChanges) {
      rows.push(['人數（n=5）', source, '', `BDI-II 第16題：${name}`, before, after, after - before, '人']);
    }
    for (const [id, before, after] of unconfirmed.rows) {
      rows.push(['待核對', unconfirmed.source, id, unconfirmed.name, before, after, after - before, '待確認']);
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

  document.getElementById('assessment-charts').innerHTML = measures.map(renderMeasure).join('') + renderResponseStyles() + renderSleepChanges();
  document.getElementById('assessment-unconfirmed').innerHTML = renderUnconfirmed();
  document.getElementById('assessment-themes').innerHTML = renderThemes();
  document.getElementById('assessment-download').addEventListener('click', downloadScores);
  window.addEventListener('hashchange', showView);
  showView();
})();
