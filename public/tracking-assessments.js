(function () {
  // Paired by questionnaire ID and submission date in the supplied response sheet.
  const source = '11/11 前測・12/2–12/4 後測';
  const measures = [
    {
      name: '貝克憂鬱量表第二版（BDI-II）', title: '最近兩週的憂鬱症狀', source, min: 0, max: 63,
      description: '分數越高，代表自陳的憂鬱症狀越多或程度越高。',
      meaning: ['症狀分數下降', '症狀分數上升'],
      scoring: '21 題，每題 0–3 分加總。',
      rows: [['001', 11, 13], ['002', 1, 2], ['003', 20, 10], ['004', 12, 14], ['005', 18, 11]],
    },
    {
      name: '短式權能量表', title: '對自身能力與行動的感受', source, min: 9, max: 45,
      description: '分數越高，代表越認同自己有能力和影響生活、採取行動。',
      meaning: ['權能分數下降', '權能分數上升'],
      scoring: '9 題，每題 1–5 分，第 2、8 題反向計分。',
      rows: [['001', 30, 29], ['002', 36, 35], ['003', 27, 28], ['004', 33, 33], ['005', 34, 32]],
    },
  ];
  // These P labels are for the assessment cohort.
  const participantProfiles = {
    '001': {
      label: 'P1', background: '設計碩一・女',
      schedule: '約 02:00 入睡，10:00–11:00 起床',
      details: [
        ['睡前', '課業量大，工作做到一半有時難以收尾。刷牙洗臉時開始聽 AI 短故事，躺下後繼續聽到睡著。'],
        ['起床', '上課日大致能維持作息。前一天做得比較多時，會允許自己多睡一會兒。'],
        ['重視的事', '比起睡多久，更在意睡得好不好。厚被、娃娃和用來墊手腳的枕頭能讓身體更舒服。'],
      ],
    },
    '002': {
      label: 'P2', background: '設計系大四・女',
      schedule: '23:30–01:00 上床，08:30–09:30 起床',
      details: [
        ['睡前', '常在房間滑手機，偶爾因通話而晚睡。白天行程太滿時，會想晚點睡，留一點自己的時間。'],
        ['壓力與睡眠', '壓力中等時較難入睡。事情太多時反而會先睡，把待辦留到隔天。會把隔天的待辦和時間表寫下來，減少睡前反覆想。'],
        ['起床', '平常多半自然醒，鬧鐘用來設定最晚起床時間。偶爾記下起床時間，回看自己前晚是否太晚睡。'],
      ],
    },
    '003': {
      label: 'P3', background: '電機系・女',
      schedule: '約 00:30 入睡，近期約 07:00 醒，假日接近 10:00 起床',
      details: [
        ['睡前', '作息大致固定，盡量在 01:00 前睡，以 07:00 起床回推，希望有約六小時睡眠。'],
        ['起床', '甄試或學校事務帶來壓力時較容易早醒。有課時鬧鐘最多多響一次，沒課時可能延後四、五次。'],
        ['重視的事', '曾用手錶記錄睡眠，現在較少看紀錄，主要依起床時的身體感受判斷睡得好不好。'],
      ],
    },
    '004': {
      label: 'P4', background: '設計碩二・男',
      schedule: '約 01:00 入睡，平日 08:30、假日 09:00 起床',
      details: [
        ['睡前', '常側躺滑 Instagram。睡前用手邊的暖色燈，睡覺時喜歡全黑。'],
        ['起床', '聽得到第一個鬧鐘，五分鐘後的第二個鬧鐘響便會起床。備考會打亂作息，但自述仍能順利入睡。'],
        ['重視的事', '把睡覺當成休息與抒壓，沒記錄過睡眠。若行程允許，希望睡滿八小時。'],
      ],
    },
    '005': {
      label: 'P5', background: '電機系大四・男',
      schedule: '忙時約 03:00 入睡，有早課 06:00 多起床，沒課約 09:00 離床',
      details: [
        ['睡前', '甄試、專題與考試集中時，常做報告到凌晨兩點多，上床後用手機看影片等睡意。床邊透光，夏天開冷氣較好入睡。'],
        ['起床', '設多個鬧鐘，也設手機捷徑定時調大音量並播音樂。理想是午夜過後上床，假日約 08:00 自然醒來吃早餐。'],
        ['重視的事', '較在意隔天有沒有精神。曾用 Apple Watch 對照夜醒、深睡與隔天精神，現在主要憑自身感受判斷。'],
      ],
    },
  };
  const unconfirmed = {
    name: '原圖分數（量表名稱待確認）', source: '先前提供的截圖',
    rows: [['P1', 11, 10], ['P2', 13, 4], ['P3', 13, 8], ['P4', 6, 3], ['P5', 10, 5]],
  };

  const responseStyles = [
    ['反芻反應', 23, 21.2, '反覆思考負面感受與原因的頻率'],
    ['分心反應', 26.6, 25.4, '透過其他活動轉移注意力的頻率'],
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

  function changeText(value) {
    if (value === 0) return '持平 0 分';
    return `${value < 0 ? '↓ 減少' : '↑ 增加'} ${Math.abs(value)} 分`;
  }

  function renderMeasure({ name, title, description, rows, min, max, meaning, scoring }) {
    const bar = (value, phase) => `<div class="assessment-score-bar">
      <span class="assessment-phase">${phase === 'before' ? '前' : '後'}</span>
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
        <span class="assessment-range">${min}–${max} 分</span>
      </div>
      <p class="assessment-description">${description}</p>
      <div class="assessment-group-result">
        <div class="assessment-average"><small>前測平均</small><strong>${beforeMean}</strong></div>
        <span class="assessment-average-arrow" aria-hidden="true">→</span>
        <div class="assessment-average after"><small>後測平均</small><strong>${afterMean}</strong></div>
        <div class="assessment-average-delta"><small>平均變化</small><strong>${changeText(deltaMean)}</strong></div>
      </div>
      <div class="assessment-distribution">
        <span><b>${lower}</b> 人 ${meaning[0]}</span>
        <span><b>${higher}</b> 人 ${meaning[1]}</span>
        <span><b>${unchanged}</b> 人持平</span>
      </div>
      <table class="assessment-comparison" aria-label="${name}前後測分數比較">
        <thead><tr>
          <th scope="col">參與者</th><th scope="col">前測與後測 <small>（${min}–${max} 分）</small></th><th scope="col">分數變化</th>
        </tr></thead>
        <tbody>${cells}</tbody>
      </table>
      <details class="assessment-method"><summary>計分方式</summary><p>${scoring}</p></details>
    </article>`;
  }

  function renderParticipantChanges() {
    const [depression, empowerment] = measures;
    const empowermentById = new Map(empowerment.rows.map(([id, before, after]) => [id, [before, after]]));
    const direction = (delta) => delta < 0 ? '下降' : delta > 0 ? '上升' : '持平';
    return depression.rows.map(([id, before, after]) => {
      const [powerBefore, powerAfter] = empowermentById.get(id);
      const { label, background, schedule, details } = participantProfiles[id];
      const symptomDelta = after - before;
      const powerDelta = powerAfter - powerBefore;
      return `<article class="assessment-card assessment-person">
        <header class="assessment-person-header">
          <h3>${label}</h3><span>問卷 ${id}</span>
        </header>
        <p class="assessment-person-background">${background}</p>
        <p class="assessment-person-schedule">${schedule}</p>
        <div class="assessment-person-score">
          <span>憂鬱症狀</span>
          <strong>${before} → ${after}</strong>
          <small>${changeText(symptomDelta)}</small>
        </div>
        <div class="assessment-person-score">
          <span>權能感</span>
          <strong>${powerBefore} → ${powerAfter}</strong>
          <small>${changeText(powerDelta)}</small>
        </div>
        <p>自陳憂鬱症狀分數${direction(symptomDelta)}，權能分數${direction(powerDelta)}。</p>
        <details class="assessment-profile">
          <summary>前訪基本資料</summary>
          <dl>${details.map(([heading, text]) => `<dt>${heading}</dt><dd>${text}</dd>`).join('')}</dl>
        </details>
      </article>`;
    }).join('');
  }

  function renderResponseStyles() {
    return `<article class="assessment-card">
      <h2>心情低落時的因應方式</h2>
      <p>中文反應風格量表短版（CRSQ-SF）・各 10–40 分・初步計分</p>
      <p class="assessment-description">分數越高代表該反應方式越頻繁，兩種反應方式可以同時出現。</p>
      ${responseStyles.map(([name, before, after, description]) => `
        <div class="assessment-style">
          <h3>${name}</h3><p>${description}</p>
          <div class="assessment-summary">
            <div><small>前測 → 後測平均</small><strong>${before} → ${after}</strong></div>
            <div><small>平均變化</small><strong>${changeText(rounded(after - before))}</strong></div>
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

  document.getElementById('assessment-charts').innerHTML = measures.map(renderMeasure).join('');
  document.getElementById('assessment-participants').innerHTML = renderParticipantChanges();
  document.getElementById('assessment-additional').innerHTML = renderSleepChanges() + renderResponseStyles();
  document.getElementById('assessment-unconfirmed').innerHTML = renderUnconfirmed();
  document.getElementById('assessment-themes').innerHTML = renderThemes();
  document.getElementById('assessment-download').addEventListener('click', downloadScores);
  window.addEventListener('hashchange', showView);
  showView();
})();
