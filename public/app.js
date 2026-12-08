const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const staticMode = new URLSearchParams(location.search).has('static');
if (staticMode) document.body.dataset.static = '1';

const DONUT_CIRCUMFERENCE = 2 * Math.PI * 48;

const state = {
  snap: null,
  filter: 'all',
  search: '',
  sort: 'status',
  calcToken: 0,
};

const STATUS = {
  online: { label: 'online', cls: 'ok', ru: 'в сети' },
  degraded: { label: 'degraded', cls: 'warn', ru: 'деградация' },
  offline: { label: 'offline', cls: 'bad', ru: 'не в сети' },
  pending: { label: 'pending', cls: 'info', ru: 'ожидание' },
  down: { label: 'down', cls: 'bad', ru: 'нет связи' },
};

const ICONS = {
  layers: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m10 2.8 7 3.4-7 3.4-7-3.4 7-3.4Z"/><path d="m3 10 7 3.4 7-3.4"/><path d="m3 13.8 7 3.4 7-3.4"/></svg>',
  check: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.2"/><path d="m7 10.2 2 2 4-4.2"/></svg>',
  activity: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 11.5h3l2-5.5 3 9 2-6 1.5 2.5h3.5"/></svg>',
  off: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 3.5 17 17"/><path d="M7.2 9.1a5.5 5.5 0 0 1 7.4.6"/><path d="M5 11.2a8.4 8.4 0 0 1 2.5-1.4"/><path d="M10 14.6h.01"/></svg>',
  wave: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 11.2c2.4 0 2.4-4.7 4.8-4.7s2.4 6.2 4.8 6.2 2.4-4.4 4.8-4.4c.8 0 1.4.3 1.6.8"/></svg>',
  alert: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.2 17.2 16H2.8L10 3.2Z"/><path d="M10 8v3.5"/><path d="M10 14.2h.01"/></svg>',
};

boot();

async function boot() {
  bindUi();
  await loadState();
  if (!staticMode) connectEvents();
  updateCalculator();
}

function bindUi() {
  $('#refreshBtn').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    await loadState();
    setTimeout(() => { button.disabled = false; }, 350);
    toast('Снимок обновлён');
  });

  $('#addOltBtn').addEventListener('click', () => {
    if (state.snap?.demo) {
      toast('Демо-режим: инвентарь синтетический. Запусти сервер без DEMO=1, чтобы подключить OLT.');
      return;
    }
    $('#oltError').textContent = '';
    $('#oltDialog').showModal();
  });

  $('#oltForm').addEventListener('submit', async (event) => {
    if (event.submitter?.value === 'cancel') return;
    event.preventDefault();
    await addOlt();
  });

  $('#ontDialog').addEventListener('click', (event) => {
    if (event.target === $('#ontDialog')) $('#ontDialog').close();
  });

  $('#searchInput').addEventListener('input', (event) => {
    state.search = event.target.value.trim().toLowerCase();
    renderTable();
  });

  $('#statusFilter').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-filter]');
    if (!button) return;
    state.filter = button.dataset.filter;
    $$('#statusFilter button').forEach((item) => item.classList.toggle('active', item === button));
    renderTable();
  });

  $('#sortSelect').addEventListener('change', (event) => {
    state.sort = event.target.value;
    renderTable();
  });

  $('#showAllProblems').addEventListener('click', () => {
    state.filter = 'all';
    $$('#statusFilter button').forEach((item) => item.classList.toggle('active', item.dataset.filter === 'all'));
    renderTable();
    $('#inventory').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  $('#calcForm').addEventListener('input', () => scheduleCalculator());

  $('#ontRows').addEventListener('click', (event) => {
    const row = event.target.closest('tr[data-id]');
    if (row) openOnt(row.dataset.id);
  });

  $('#issueList').addEventListener('click', (event) => {
    const item = event.target.closest('button[data-id]');
    if (item) openOnt(item.dataset.id);
  });

  $('#ontDetail').addEventListener('click', (event) => {
    if (event.target.closest('[data-close]')) $('#ontDialog').close();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('#ontDialog').open) $('#ontDialog').close();
  });
}

async function loadState() {
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    setSnapshot(await res.json());
    setLive(true, staticMode ? 'static' : 'live');
  } catch {
    setLive(false, 'нет связи');
  }
}

let events = null;

function connectEvents() {
  events = new EventSource('/api/events');
  events.onopen = () => setLive(true, 'live');
  events.onerror = () => setLive(false, 'переподключение…');
  events.onmessage = (event) => {
    try {
      setSnapshot(JSON.parse(event.data));
      setLive(true, 'live');
    } catch {
      // ignore malformed frames
    }
  };
}

function setLive(ok, text) {
  $('#liveState').classList.toggle('off', !ok);
  $('#liveText').textContent = text;
}

function setSnapshot(snap) {
  state.snap = snap;
  renderAll();
}

function renderAll() {
  const snap = state.snap;
  if (!snap) return;

  $('#demoBadge').classList.toggle('hidden', !snap.demo);
  $('#metaOlts').textContent = snap.olts.length;
  $('#metaOnts').textContent = snap.onts.length;
  $('#metaUpdated').textContent = clock(snap.updatedAt);

  renderHealth();
  renderKpis();
  renderProblems();
  renderFleet();
  renderOlts();
  renderTable();
}

/* ---------- renderers ---------- */

function renderHealth() {
  const snap = state.snap;
  const summary = snap.summary;
  const pct = summary.healthPct ?? 0;
  const color = pct >= 85 ? 'var(--green)' : pct >= 60 ? 'var(--amber)' : 'var(--red)';
  const circle = $('#donutValue');

  circle.style.strokeDasharray = `${((pct / 100) * DONUT_CIRCUMFERENCE).toFixed(1)} ${DONUT_CIRCUMFERENCE.toFixed(1)}`;
  circle.style.stroke = color;
  $('#healthPct').textContent = `${Math.round(pct)}%`;
  $('#healthTrend').textContent = summary.withIssues
    ? `${summary.withIssues} проблем`
    : 'всё чисто';

  const legend = $('#healthLegend');
  legend.innerHTML = [
    ['ok', 'в сети', summary.online],
    ['warn', 'деградация', summary.degraded],
    ['bad', 'не в сети', summary.offline],
  ].map(([tone, label, value]) => (
    `<li><span class="dot ${tone}"></span><span>${label}</span><b>${value}</b></li>`
  )).join('');

  $('#healthAvg').textContent = dbm(summary.avgRxDbm);
  $('#healthWorst').textContent = dbm(summary.worstRxDbm);
}

function renderKpis() {
  const snap = state.snap;
  const summary = snap.summary;
  const total = summary.total || 0;
  const ports = new Set(
    snap.onts.map((ont) => `${ont.oltId}:${ont.ponPort}`),
  ).size;

  const cards = [
    {
      label: 'всего ONT',
      value: total,
      unit: '',
      meta: `${snap.olts.length} OLT · ${ports} PON`,
      tone: 'info',
      icon: 'layers',
      meter: 100,
    },
    {
      label: 'в сети',
      value: summary.online,
      unit: `/ ${total}`,
      meta: `${share(summary.online, total)}% парка`,
      tone: 'ok',
      icon: 'check',
      meter: share(summary.online, total),
    },
    {
      label: 'деградация',
      value: summary.degraded,
      unit: '',
      meta: `${share(summary.degraded, total)}% требуют осмотра`,
      tone: 'warn',
      icon: 'activity',
      meter: share(summary.degraded, total),
    },
    {
      label: 'не в сети',
      value: summary.offline,
      unit: '',
      meta: `${share(summary.offline, total)}% недоступны`,
      tone: 'bad',
      icon: 'off',
      meter: share(summary.offline, total),
    },
    {
      label: 'средний Rx',
      value: dbmValue(summary.avgRxDbm),
      unit: 'dBm',
      meta: `${summary.online + summary.degraded} измеренных линий`,
      tone: 'neutral',
      icon: 'wave',
      meter: clamp(((summary.avgRxDbm ?? -30) + 30) / 30 * 100, 0, 100),
    },
    {
      label: 'худший Rx',
      value: dbmValue(summary.worstRxDbm),
      unit: 'dBm',
      meta: 'порог GPON −27 dBm',
      tone: (summary.worstRxDbm ?? 0) <= -27 ? 'bad' : (summary.worstRxDbm ?? 0) <= -25 ? 'warn' : 'ok',
      icon: 'alert',
      meter: clamp(((summary.worstRxDbm ?? -30) + 30) / 30 * 100, 0, 100),
    },
  ];

  $('#kpis').innerHTML = cards.map((card) => `
    <article class="kpi" data-tone="${card.tone}">
      <div class="kpi-top">
        <span class="kpi-label">${card.label}</span>
        <span class="kpi-icon">${ICONS[card.icon]}</span>
      </div>
      <div class="kpi-value">${card.value}${card.unit ? `<span class="kpi-unit">${card.unit}</span>` : ''}</div>
      <div class="kpi-meta">${card.meta}</div>
      <div class="kpi-meter"><span style="width:${clamp(card.meter, 0, 100)}%"></span></div>
    </article>
  `).join('');
}

function renderProblems() {
  const snap = state.snap;
  const problems = snap.onts
    .filter((ont) => ont.issues?.length)
    .sort((a, b) => severityRank(a) - severityRank(b) || (a.rxDbm ?? 0) - (b.rxDbm ?? 0));

  $('#problemCount').textContent = problems.length;
  const list = $('#issueList');

  if (!problems.length) {
    list.innerHTML = '<div class="empty-state"><span class="dot ok"></span> Все ONT в норме — ни одной проблемы.</div>';
    return;
  }

  list.innerHTML = problems.slice(0, 8).map((ont) => {
    const issue = ont.issues[0];
    const side = ont.rxDbm === null
      ? '<b>—</b>нет сигнала'
      : `<b>${dbmValue(ont.rxDbm)}</b>dBm`;
    return `
      <button class="issue" type="button" data-id="${esc(ont.id)}">
        <span class="sev sev-${issue.severity}"></span>
        <span>
          <span class="issue-title">${esc(issue.title)}</span>
          <span class="issue-sub">${esc(ont.alias)} · ${esc(ont.oltName)} ${esc(ont.ponPort)}</span>
          <span class="issue-detail">${esc(issue.detail)}</span>
        </span>
        <span class="issue-side">${side}</span>
        <span class="issue-chev">›</span>
      </button>
    `;
  }).join('');
}

function renderFleet() {
  const snap = state.snap;
  const measured = snap.onts
    .map((ont) => ont.rxDbm)
    .filter((rx) => typeof rx === 'number');

  const bands = [
    { label: '≥ −20 dBm', cls: 'ok', count: measured.filter((rx) => rx >= -20).length },
    { label: '−20…−23', cls: 'ok', count: measured.filter((rx) => rx < -20 && rx >= -23).length },
    { label: '−23…−25', cls: 'warn', count: measured.filter((rx) => rx < -23 && rx >= -25).length },
    { label: '−25…−27', cls: 'warn', count: measured.filter((rx) => rx < -25 && rx >= -27).length },
    { label: '< −27 dBm', cls: 'bad', count: measured.filter((rx) => rx < -27).length },
  ];
  const max = Math.max(1, ...bands.map((band) => band.count));

  $('#rxBands').innerHTML = bands.map((band) => `
    <div class="band-row">
      <span class="band-label">${band.label}</span>
      <div class="band-track">
        <div class="band-fill ${band.cls === 'ok' ? '' : band.cls}" style="width:${Math.max(1.5, (band.count / max) * 100)}%"></div>
      </div>
      <b>${band.count}</b>
    </div>
  `).join('');

  $('#oltBars').innerHTML = snap.olts.map((olt) => `
    <div class="olt-bar-row" title="${esc(olt.name)} · ${olt.summary.online} из ${olt.summary.total} в сети">
      <span class="olt-bar-name"><b>${esc(olt.name)}</b> · ${olt.summary.total} ONT</span>
      <div class="olt-bar-track"><span style="width:${clamp(olt.summary.healthPct, 0, 100)}%"></span></div>
      <span class="olt-bar-pct">${Math.round(olt.summary.healthPct)}%</span>
    </div>
  `).join('');
}

function renderOlts() {
  const snap = state.snap;
  const byOlt = new Map();
  for (const ont of snap.onts) {
    if (!byOlt.has(ont.oltId)) byOlt.set(ont.oltId, []);
    byOlt.get(ont.oltId).push(ont);
  }

  const ports = new Set(snap.onts.map((ont) => `${ont.oltId}:${ont.ponPort}`));
  $('#oltsNote').textContent = `${snap.olts.length} OLT · ${ports.size} PON-портов`;

  $('#oltGrid').innerHTML = snap.olts.map((olt) => {
    const onts = byOlt.get(olt.id) || [];
    const status = STATUS[olt.status] || STATUS.pending;
    const vendor = olt.vendor || 'generic';
    const grouped = new Map();
    for (const ont of onts) {
      if (!grouped.has(ont.ponPort)) grouped.set(ont.ponPort, []);
      grouped.get(ont.ponPort).push(ont);
    }
    const portKeys = [...grouped.keys()].sort((a, b) => String(a).localeCompare(String(b), 'ru', { numeric: true }));

    const portCards = portKeys.map((port) => {
      const list = grouped.get(port);
      const rxs = list.map((ont) => ont.rxDbm).filter((rx) => typeof rx === 'number');
      const margins = list.map((ont) => ont.budget?.marginDb).filter((m) => typeof m === 'number');
      const avgRx = rxs.length ? rxs.reduce((sum, rx) => sum + rx, 0) / rxs.length : null;
      const avgMargin = margins.length ? margins.reduce((sum, m) => sum + m, 0) / margins.length : null;
      const tone = avgMargin === null ? 'dim' : avgMargin < 3 ? 'bad' : avgMargin < 8 ? 'warn' : '';
      const width = avgMargin === null ? 0 : clamp((avgMargin / 20) * 100, 4, 100);
      const down = list.filter((ont) => ont.status === 'offline').length;
      return `
        <div class="port" title="${port}: ${list.length} ONT${down ? `, ${down} offline` : ''}">
          <div class="port-top"><b>${esc(port)}</b><span>${list.length} ONT</span></div>
          <div class="port-meta">${avgRx === null ? 'нет Rx' : dbm(avgRx)}${down ? ` · ${down} down` : ''}</div>
          <div class="port-bar"><span class="${tone}" style="width:${width}%"></span></div>
        </div>
      `;
    }).join('');

    return `
      <article class="olt-card">
        <header>
          <span class="vendor-avatar ${esc(vendor)}">${esc(vendor[0].toUpperCase())}</span>
          <span style="min-width:0">
            <span class="olt-name">${esc(olt.name)}</span>
            <span class="olt-sub">${esc(olt.model || vendor)} · ${esc(olt.technology)}${olt.location ? ` · ${esc(olt.location)}` : ''}</span>
          </span>
          <span class="pill ${status.cls}">${status.label}</span>
        </header>
        <div class="olt-stats">
          <div><span>всего</span><b>${olt.summary.total}</b></div>
          <div><span>в сети</span><b>${olt.summary.online}</b></div>
          <div><span>проблемы</span><b class="${olt.summary.withIssues ? 'warn' : ''}">${olt.summary.withIssues}</b></div>
          <div><span>средний Rx</span><b>${dbmValue(olt.summary.avgRxDbm)}</b></div>
        </div>
        ${olt.error ? `<div class="issue-mini critical" title="${esc(olt.error)}">${esc(olt.error)}</div>` : ''}
        <div class="port-grid">${portCards || '<div class="muted-note">нет PON-портов</div>'}</div>
      </article>
    `;
  }).join('');
}

function renderTable() {
  const snap = state.snap;
  const total = snap.onts.length;

  $('#countAll').textContent = total;
  $('#countOnline').textContent = snap.onts.filter((ont) => ont.status === 'online').length;
  $('#countDegraded').textContent = snap.onts.filter((ont) => ont.status === 'degraded').length;
  $('#countOffline').textContent = snap.onts.filter((ont) => ont.status === 'offline').length;

  const filtered = snap.onts.filter((ont) => {
    if (state.filter !== 'all' && ont.status !== state.filter) return false;
    if (!state.search) return true;
    return [
      ont.alias,
      ont.serial,
      ont.address,
      ont.oltName,
      ont.model,
      ont.ponPort,
    ].join(' ').toLowerCase().includes(state.search);
  });

  filtered.sort((a, b) => {
    if (state.sort === 'rx') return (a.rxDbm ?? 99) - (b.rxDbm ?? 99);
    if (state.sort === 'alias') return String(a.alias).localeCompare(String(b.alias), 'ru');
    if (state.sort === 'olt') {
      return String(a.oltName).localeCompare(String(b.oltName), 'ru')
        || String(a.ponPort).localeCompare(String(b.ponPort), 'ru', { numeric: true });
    }
    return statusRank(a) - statusRank(b) || (a.rxDbm ?? 99) - (b.rxDbm ?? 99);
  });

  const rows = filtered.map((ont) => {
    const status = STATUS[ont.status] || STATUS.pending;
    const margin = ont.budget?.marginDb;
    const marginTone = margin === null || margin === undefined ? 'dim' : margin < 3 ? 'bad' : margin < 8 ? 'warn' : '';
    const marginWidth = margin === null || margin === undefined ? 100 : clamp(((margin + 4) / 24) * 100, 4, 100);
    const issue = ont.issues?.[0];
    const txTone = ont.txDbm !== null && (ont.txDbm > 5 || ont.txDbm < 0.5) ? 'warn' : '';
    return `
      <tr data-id="${esc(ont.id)}" tabindex="0">
        <td>
          <div class="ont-name">
            <b>${esc(ont.alias)}</b>
            <span>${esc(ont.serial)}</span>
          </div>
        </td>
        <td>
          <div class="olt-cell">
            <b>${esc(ont.oltName)}</b>
            <span>${esc(ont.ponPort)} · ${esc(ont.technology)}</span>
          </div>
        </td>
        <td><span class="pill ${status.cls}">${status.label}</span></td>
        <td class="num"><span class="val ${rxTone(ont.rxDbm)}">${dbm(ont.rxDbm)}</span></td>
        <td class="num"><span class="val ${txTone}">${dbm(ont.txDbm)}</span></td>
        <td>
          <div class="budget-cell" title="${ont.budget?.topologyKnown === false ? 'топология неизвестна' : `запас до чувствительности ${formatSigned(margin)} дБ`}">
            <div class="budget-bar"><span class="${marginTone}" style="width:${marginWidth}%"></span></div>
            <em>${margin === null || margin === undefined ? '—' : formatSigned(margin)}</em>
          </div>
        </td>
        <td class="num"><span class="val dim">${ont.fiberKm ? `${formatNumber(ont.fiberKm, 1)} км` : '—'}</span></td>
        <td>${issue ? `<span class="issue-mini ${issue.severity}" title="${esc(issue.detail)}">${esc(issue.title)}</span>` : '<span class="val dim">—</span>'}</td>
      </tr>
    `;
  }).join('');

  $('#ontRows').innerHTML = rows;
  $('#tableEmpty').classList.toggle('hidden', filtered.length > 0);
  $('#tableFoot').textContent = state.search
    ? `${filtered.length} из ${total} ONT · поиск: «${state.search}»`
    : `${filtered.length} из ${total} ONT`;
}

/* ---------- ONT drawer ---------- */

async function openOnt(id) {
  try {
    const res = await fetch(`/api/onts/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { ont } = await res.json();
    $('#ontDetail').innerHTML = detailHtml(ont);
    const dialog = $('#ontDialog');
    if (!dialog.open) dialog.showModal();
    $('#ontDialog').scrollTop = 0;
  } catch {
    toast('Не удалось открыть карточку ONT');
  }
}

function detailHtml(ont) {
  const status = STATUS[ont.status] || STATUS.pending;
  const budget = ont.budget || {};
  const issues = ont.issues || [];
  const marginTone = budget.marginDb !== null && budget.marginDb !== undefined
    ? budget.marginDb < 3 ? 'bad' : budget.marginDb < 8 ? 'warn' : 'ok'
    : '';

  const facts = [
    ['OLT', `${ont.olt.name} · ${ont.olt.host}`],
    ['PON-порт', ont.ponPort],
    ['Технология', ont.technology],
    ['Модель', ont.model || '—'],
    ['Сплиттер', `1:${ont.splitterRatio}`],
    ['Серийник', ont.serial],
    ['Прошивка', ont.firmware || '—'],
    ['Адрес', ont.address || '—'],
    ['Линия', ont.distanceM ? `${formatNumber(ont.distanceM / 1000, 2)} км` : '—'],
    ['Uptime', uptime(ont.uptimeSec)],
    ['Admin / auth', `${ont.adminState} / ${ont.authState}`],
    ['Последний раз', ont.lastSeen ? relayTime(ont.lastSeen) : '—'],
  ];

  const budgetRows = (budget.items || []).map((item) => {
    const width = Math.min(100, Math.abs(item.db) / 22 * 100);
    return `
      <div class="budget-row">
        <span>${esc(item.label)}</span>
        <div class="budget-track"><span class="${item.direction === 'source' ? 'positive' : ''}" style="width:${width}%"></span></div>
        <b>${item.db > 0 ? '+' : ''}${formatNumber(item.db, 2)}</b>
      </div>
    `;
  }).join('');

  return `
    <header class="drawer-head">
      <div class="drawer-title">
        <span class="pill ${status.cls}">${status.label}</span>
        <h2 style="margin-top:8px">${esc(ont.alias)}</h2>
        <p>${esc(ont.serial)}${ont.address ? ` · ${esc(ont.address)}` : ''}</p>
      </div>
      <button class="icon-btn" type="button" data-close aria-label="Закрыть">✕</button>
    </header>

    <div class="drawer-facts">
      ${facts.map(([label, value]) => `<div class="fact"><span>${label}</span><b>${esc(value)}</b></div>`).join('')}
    </div>

    <section class="detail-section">
      <h3>Оптика <span>${budget.topologyKnown === false ? 'топология неизвестна' : 'расчёт + измерение'}</span></h3>
      <div class="optics-head">
        <div>
          <div class="optics-big">${dbm(ont.rxDbm)}<small>dBm Rx</small></div>
          <div class="muted-note" style="margin-top:4px">Tx ${dbm(ont.txDbm)} dBm · ${esc(ont.technology)}</div>
        </div>
        <div class="optics-side">
          ${budget.expectedRxDbm !== null && budget.expectedRxDbm !== undefined
            ? `расчёт <b>${dbm(budget.expectedRxDbm)}</b>`
            : 'расчёт <b>—</b>'}
          <span class="pill ${marginTone === 'bad' ? 'bad' : marginTone === 'warn' ? 'warn' : 'ok'}" style="margin-top:6px">запас ${budget.marginDb === null || budget.marginDb === undefined ? '—' : formatSigned(budget.marginDb)} дБ</span>
        </div>
      </div>
      <div class="budget-list">${budgetRows || '<div class="muted-note">нет данных о топологии</div>'}</div>
      ${budget.deltaDb !== null && budget.deltaDb !== undefined
        ? `<p class="muted-note" style="margin:10px 0 0">Измерено ${dbm(budget.measuredRxDbm)} dBm, расчёт ${dbm(budget.expectedRxDbm)} dBm, разница ${formatSigned(budget.deltaDb)} дБ.</p>`
        : ''}
    </section>

    <section class="detail-section">
      <h3>История Rx <span>${ont.history.length} точек</span></h3>
      ${historyChart(ont.history)}
    </section>

    <section class="detail-section">
      <h3>Проблемы <span>${issues.length || 'нет'}</span></h3>
      ${issues.length
        ? `<div class="issues">${issues.map((issue) => `
            <div class="issue-card ${issue.severity}">
              <b>${esc(issue.title)}</b>
              <p>${esc(issue.detail)}</p>
            </div>
          `).join('')}</div>`
        : '<div class="empty-state"><span class="dot ok"></span> ONT в норме по оптике и состоянию.</div>'}
    </section>

    <section class="detail-section">
      <h3>События <span>${ont.events.length || 'нет'}</span></h3>
      ${ont.events.length
        ? `<div class="events">${ont.events.map((event) => `
            <div class="event">
              <time>${relayTime(event.t)}</time>
              <span class="event-dot ${event.type}"></span>
              <span>${esc(event.message)}</span>
            </div>
          `).join('')}</div>`
        : '<div class="muted-note">Событий пока нет.</div>'}
    </section>
  `;
}

function historyChart(history = []) {
  if (!history.length) return '<div class="muted-note">История ещё не накоплена.</div>';

  const width = 520;
  const height = 132;
  const pad = 6;
  const values = history.map((point) => point.rx).filter((rx) => typeof rx === 'number');
  if (!values.length) return '<div class="muted-note">Нет измерений Rx в истории.</div>';

  let min = Math.min(...values, -28);
  let max = Math.max(...values, -8);
  min = Math.floor(min - 1);
  max = Math.ceil(max + 1);
  const span = max - min || 1;

  const xAt = (index) => pad + (index / Math.max(1, history.length - 1)) * (width - pad * 2);
  const yAt = (rx) => pad + ((max - rx) / span) * (height - pad * 2);

  const segments = [];
  let current = [];
  history.forEach((point, index) => {
    if (typeof point.rx === 'number') {
      current.push([xAt(index), yAt(point.rx), point.rx]);
    } else if (current.length) {
      segments.push(current);
      current = [];
    }
  });
  if (current.length) segments.push(current);

  const lines = segments.map((segment) => {
    const d = segment.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    return `<path d="${d}" fill="none" stroke="url(#rxLine)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');

  const lastSegment = segments[segments.length - 1] || [];
  const last = lastSegment[lastSegment.length - 1];
  const threshold = yAt(-27);
  const grid = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const y = pad + ratio * (height - pad * 2);
    return `<line x1="${pad}" y1="${y.toFixed(1)}" x2="${width - pad}" y2="${y.toFixed(1)}" stroke="rgba(140,170,220,.09)" stroke-width="1"/>`;
  }).join('');

  return `
    <div class="history-chart">
      <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="История уровня Rx">
        <defs>
          <linearGradient id="rxLine" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stop-color="#5eead4"/>
            <stop offset="0.6" stop-color="#7c9cff"/>
            <stop offset="1" stop-color="#c4b5fd"/>
          </linearGradient>
        </defs>
        ${grid}
        <line x1="${pad}" y1="${threshold.toFixed(1)}" x2="${width - pad}" y2="${threshold.toFixed(1)}" stroke="rgba(251,113,133,.55)" stroke-width="1" stroke-dasharray="4 4"/>
        ${lines}
        ${last ? `<circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3" fill="#5eead4" stroke="#081018" stroke-width="2"/>` : ''}
      </svg>
      <div class="history-axis">
        <span>${clock(history[0]?.t)}</span>
        <span>мин ${dbm(Math.min(...values))} · макс ${dbm(Math.max(...values))} dBm</span>
        <span>${clock(history[history.length - 1]?.t)}</span>
      </div>
    </div>
  `;
}

/* ---------- calculator ---------- */

let calcTimer = null;

function scheduleCalculator() {
  clearTimeout(calcTimer);
  calcTimer = setTimeout(updateCalculator, 180);
}

async function updateCalculator() {
  const form = $('#calcForm');
  const data = Object.fromEntries(new FormData(form).entries());
  const token = ++state.calcToken;
  try {
    const res = await fetch('/api/diagnostics', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const result = await res.json();
    if (token !== state.calcToken) return;
    renderCalculator(result);
  } catch {
    if (token === state.calcToken) {
      $('#calcExpected').textContent = '—';
      $('#calcVerdict').textContent = 'нет связи';
      $('#calcVerdict').className = 'calc-verdict bad';
    }
  }
}

function renderCalculator({ budget, status, issues }) {
  const verdict = budget.verdict;
  const verdictText = verdict === 'ok'
    ? 'в допуске'
    : verdict === 'worse'
      ? 'хуже расчёта'
      : verdict === 'better'
        ? 'лучше расчёта'
        : 'нет измерения';
  const verdictClass = verdict === 'worse' || status === 'degraded' ? 'bad' : verdict === 'ok' ? 'ok' : 'warn';

  $('#calcExpected').textContent = budget.expectedRxDbm === null ? '—' : `${dbmValue(budget.expectedRxDbm)} dBm`;
  $('#calcVerdict').textContent = verdictText;
  $('#calcVerdict').className = `calc-verdict ${verdictClass}`;
  $('#calcMargin').textContent = budget.marginDb === null ? '—' : `${formatSigned(budget.marginDb)} дБ`;
  $('#calcDelta').textContent = budget.deltaDb === null ? '—' : `${formatSigned(budget.deltaDb)} дБ`;
  $('#calcLoss').textContent = `${formatNumber(budget.totalLossDb, 2)} дБ`;

  const maxLoss = Math.max(1, ...budget.items.filter((item) => item.db < 0).map((item) => Math.abs(item.db)));
  $('#calcWaterfall').innerHTML = budget.items.map((item) => {
    const width = item.direction === 'source' ? 100 : Math.min(100, Math.abs(item.db) / maxLoss * 100);
    return `
      <div class="wf-row">
        <span class="wf-label">${esc(item.label)}</span>
        <div class="wf-track"><span class="wf-fill ${item.direction === 'source' ? 'source' : ''}" style="width:${width}%"></span></div>
        <b>${item.db > 0 ? '+' : ''}${formatNumber(item.db, 2)}</b>
      </div>
    `;
  }).join('');

  if (issues?.length) {
    $('#calcVerdict').title = issues.map((issue) => issue.title).join(' · ');
  } else {
    $('#calcVerdict').title = 'Проблем не найдено';
  }
}

/* ---------- add OLT ---------- */

async function addOlt() {
  const form = $('#oltForm');
  const body = Object.fromEntries(new FormData(form).entries());
  $('#oltError').textContent = '';
  const button = $('#oltSubmit');
  button.disabled = true;

  try {
    const res = await fetch('/api/olts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(payload.error || `HTTP ${res.status}`);
    $('#oltDialog').close();
    form.reset();
    form.elements.interval.value = '60';
    await loadState();
    toast(`OLT ${payload.olt?.name || body.name || body.host} добавлена`);
  } catch (error) {
    $('#oltError').textContent = String(error.message || error);
  } finally {
    button.disabled = false;
  }
}

/* ---------- helpers ---------- */

function severityRank(ont) {
  const severity = ont.issues?.[0]?.severity;
  if (severity === 'critical') return 0;
  if (severity === 'warning') return 1;
  if (speedRank(ont)) return 2;
  return 3;
}

function statusRank(ont) {
  if (ont.status === 'offline') return 0;
  if (ont.status === 'degraded') return 1;
  return 2;
}

function speedRank(ont) {
  return ont.issues?.length ? 1 : 0;
}

function rxTone(rx) {
  if (typeof rx !== 'number') return 'dim';
  if (rx <= -27) return 'bad';
  if (rx <= -25) return 'warn';
  return '';
}

function share(part, total) {
  return total ? Math.round((part / total) * 1000) / 10 : 0;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function dbm(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${formatNumber(value, 1)} dBm` : '—';
}

function dbmValue(value) {
  return typeof value === 'number' && Number.isFinite(value) ? formatNumber(value, 1) : '—';
}

function formatNumber(value, digits = 1) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value.toFixed(digits).replace('-', '−');
}

function formatSigned(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const text = value.toFixed(1).replace('-', '−');
  return value > 0 ? `+${text}` : text;
}

function clock(timestamp) {
  if (!timestamp) return '—';
  return new Date(timestamp).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function relayTime(timestamp) {
  if (!timestamp) return '—';
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return `${seconds} с назад`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} ч назад`;
  return `${Math.round(hours / 24)} дн назад`;
}

function uptime(seconds) {
  if (!seconds) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  if (days) return `${days} дн ${hours} ч`;
  return `${hours} ч`;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

let toastTimer = null;

function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 3200);
}
