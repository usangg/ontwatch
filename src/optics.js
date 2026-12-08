/**
 * Optical domain logic for PON/EPON ONTs.
 *
 * Everything here is pure: no network, no time, no storage. That makes the
 * budget math and diagnostics easy to test and reuse in collectors.
 */

export const TECHNOLOGIES = {
  GPON: {
    label: 'GPON',
    sensitivityDbm: -27,
    warnRxDbm: -25,
    criticalRxDbm: -27,
    txMinDbm: 0.5,
    txMaxDbm: 5,
    defaultOltTxDbm: 3.5,
  },
  EPON: {
    label: 'EPON',
    sensitivityDbm: -24,
    warnRxDbm: -23,
    criticalRxDbm: -25,
    txMinDbm: 0,
    txMaxDbm: 4,
    defaultOltTxDbm: 2.5,
  },
  'XGS-PON': {
    label: 'XGS-PON',
    sensitivityDbm: -28,
    warnRxDbm: -26,
    criticalRxDbm: -28,
    txMinDbm: 1,
    txMaxDbm: 5,
    defaultOltTxDbm: 4,
  },
};

const SPLITTER_LOSS = {
  2: 3.6,
  4: 7.2,
  8: 10.5,
  16: 13.8,
  32: 17.1,
  64: 20.5,
};

const FIBER_LOSS_PER_KM = 0.35;
const SPLICE_LOSS = 0.1;
const CONNECTOR_LOSS = 0.5;

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

const DOWN_CAUSES = {
  'dying-gasp': 'dying gasp: пропало питание ONT',
  los: 'LOS: нет оптического сигнала',
  'auth-fail': 'auth fail: ONT не авторизован',
  'admin-down': 'admin down: порт выключен вручную',
  'link-down': 'link down: порт ONT не в сети',
};

export function normalizeTechnology(value) {
  const text = String(value || 'GPON').trim().toUpperCase();
  if (text === 'XGS-PON' || text === 'XGSPON' || text === 'XGS') return 'XGS-PON';
  if (text === 'EPON') return 'EPON';
  return 'GPON';
}

export function thresholdsFor(technology) {
  return TECHNOLOGIES[normalizeTechnology(technology)];
}

export function normalizeSplitterRatio(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ratio = Math.round(value);
    return SPLITTER_LOSS[ratio] ? ratio : 8;
  }
  const text = String(value || '').trim().toLowerCase();
  const match = text.match(/(?:1\s*[:x/]\s*)?(\d+)/);
  const ratio = match ? Number(match[1]) : 8;
  return SPLITTER_LOSS[ratio] ? ratio : 8;
}

export function splitterLossDb(value) {
  const ratio = normalizeSplitterRatio(value);
  return SPLITTER_LOSS[ratio];
}

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Expected Rx = OLT Tx minus splitter, fiber, splice and connector losses.
 * Margin is the remaining headroom down to the receiver sensitivity.
 */
export function opticalBudget(input = {}) {
  const technology = normalizeTechnology(input.technology);
  const tech = TECHNOLOGIES[technology];
  const oltTxDbm = round(num(input.oltTxDbm, tech.defaultOltTxDbm), 2);
  const splitterRatio = normalizeSplitterRatio(input.splitterRatio);
  const splitterLoss = splitterLossDb(splitterRatio);
  const fiberKm = Math.max(0, num(input.fiberKm, 0));
  const splices = Math.max(0, Math.round(num(input.splices, 0)));
  const connectors = Math.max(0, Math.round(num(input.connectors, 2)));
  const fiberLoss = round(fiberKm * FIBER_LOSS_PER_KM, 2);
  const spliceLoss = round(splices * SPLICE_LOSS, 2);
  const connectorLoss = round(connectors * CONNECTOR_LOSS, 2);
  const topologyKnown = input.topologyKnown !== false;
  const totalLoss = round(splitterLoss + fiberLoss + spliceLoss + connectorLoss, 2);
  const expectedRxDbm = topologyKnown ? round(oltTxDbm - totalLoss, 2) : null;
  const marginDb =
    expectedRxDbm === null ? null : round(expectedRxDbm - tech.sensitivityDbm, 2);
  const measuredRxDbm =
    input.rxDbm === null || input.rxDbm === undefined || input.rxDbm === ''
      ? null
      : round(num(input.rxDbm, 0), 2);
  const deltaDb =
    measuredRxDbm === null || expectedRxDbm === null
      ? null
      : round(measuredRxDbm - expectedRxDbm, 2);
  const verdict =
    deltaDb === null ? 'unknown' : deltaDb <= -2 ? 'worse' : deltaDb >= 2 ? 'better' : 'ok';

  return {
    technology,
    topologyKnown,
    oltTxDbm,
    splitterRatio,
    splitterLossDb: splitterLoss,
    fiberKm: round(fiberKm, 2),
    fiberLossDb: fiberLoss,
    splices,
    spliceLossDb: spliceLoss,
    connectors,
    connectorLossDb: connectorLoss,
    totalLossDb: totalLoss,
    expectedRxDbm,
    measuredRxDbm,
    marginDb,
    sensitivityDbm: tech.sensitivityDbm,
    deltaDb,
    verdict,
    items: [
      { code: 'olt-tx', label: 'OLT Tx', db: oltTxDbm, direction: 'source' },
      { code: 'splitter', label: `Сплиттер 1:${splitterRatio}`, db: -splitterLoss, direction: 'loss' },
      { code: 'fiber', label: `Волокно ${fiberKm.toFixed(2)} км`, db: -fiberLoss, direction: 'loss' },
      { code: 'splice', label: `Сварки × ${splices}`, db: -spliceLoss, direction: 'loss' },
      { code: 'connector', label: `Коннекторы × ${connectors}`, db: -connectorLoss, direction: 'loss' },
    ],
  };
}

export function classifyStatus(input = {}, budget = opticalBudget(input)) {
  const tech = thresholdsFor(input.technology);
  const hint = String(input.statusHint || input.status || '').toLowerCase();
  if (hint === 'offline') return 'offline';
  if (String(input.adminState || '').toLowerCase() === 'down') return 'offline';
  if (String(input.authState || '').toLowerCase() === 'denied') return 'offline';
  if (input.rxDbm === null || input.rxDbm === undefined) return 'offline';
  if (hint === 'degraded') return 'degraded';

  const rx = num(input.rxDbm, 0);
  const tx = input.txDbm === null || input.txDbm === undefined ? null : num(input.txDbm, 0);
  if (rx <= tech.criticalRxDbm) return 'degraded';
  if (rx <= tech.warnRxDbm) return 'degraded';
  if (tx !== null && (tx < tech.txMinDbm || tx > tech.txMaxDbm)) return 'degraded';
  if (budget.marginDb !== null && budget.marginDb < 0) return 'degraded';
  if (budget.deltaDb !== null && budget.deltaDb <= -2) return 'degraded';
  return 'online';
}

/**
 * Returns human-readable issues ordered by severity. A healthy ONT gets [].
 * The first issue is the most important one and is shown in the table.
 */
export function diagnoseOnt(input = {}, budget = opticalBudget(input)) {
  const tech = thresholdsFor(input.technology);
  const status = classifyStatus(input, budget);
  const issues = [];
  const push = (severity, code, title, detail) => issues.push({ severity, code, title, detail });

  if (status === 'offline') {
    const cause = String(input.lastDownCause || '').toLowerCase();
    if (cause.includes('dying') || cause.includes('gasp')) {
      push('critical', 'dying-gasp', 'Пропало питание ONT', 'Последняя причина: dying gasp. Проверь питание и ИБП у абонента.');
    } else if (cause.includes('auth') || String(input.authState || '').toLowerCase() === 'denied') {
      push('critical', 'auth-fail', 'ONT не авторизован', 'Устройство не прошло авторизацию на OLT. Проверь серийник и профиль.');
    } else if (String(input.adminState || '').toLowerCase() === 'down') {
      push('warning', 'admin-down', 'ONT выключен административно', 'Порт выключен на OLT. Включи его, если абонент должен быть в сети.');
    } else if (cause.includes('los')) {
      push('critical', 'los', 'Нет оптического сигнала', 'LOS: проверь волокно, коннектор и уровень на PON-порту.');
    } else {
      push('critical', 'offline', 'ONT не в сети', 'Устройство не отвечает. Проверь питание, оптику и последние события.');
    }
  }

  if (input.rxDbm !== null && input.rxDbm !== undefined) {
    const rx = num(input.rxDbm, 0);
    if (rx <= tech.criticalRxDbm) {
      push('critical', 'rx-critical', 'Критически низкий Rx', `Rx ${rx.toFixed(1)} dBm при пороге ${tech.criticalRxDbm} dBm. Ещё немного — и ONT отвалится.`);
    } else if (rx <= tech.warnRxDbm) {
      push('warning', 'rx-low', 'Низкий уровень Rx', `Rx ${rx.toFixed(1)} dBm ниже комфортных ${tech.warnRxDbm} dBm. Проверь затухание и коннекторы.`);
    }
  }

  if (input.txDbm !== null && input.txDbm !== undefined) {
    const tx = num(input.txDbm, 0);
    if (tx > tech.txMaxDbm) {
      push('warning', 'tx-high', 'Высокий Tx ONT', `Tx ${tx.toFixed(1)} dBm выше ${tech.txMaxDbm} dBm. Возможен изгиб волокна или грязный коннектор.`);
    } else if (tx < tech.txMinDbm) {
      push('warning', 'tx-low', 'Низкий Tx ONT', `Tx ${tx.toFixed(1)} dBm ниже ${tech.txMinDbm} dBm. Проверь оптический модуль.`);
    }
  }

  if (budget.deltaDb !== null && budget.deltaDb <= -2) {
    push(
      'warning',
      'budget-drift',
      'Затухание выше расчётного',
      `Измерено ${budget.measuredRxDbm} dBm, расчёт ${budget.expectedRxDbm} dBm, разница ${budget.deltaDb} dB.`,
    );
  }

  if (budget.marginDb !== null && budget.marginDb < 0) {
    push('critical', 'budget-exhausted', 'Оптический бюджет исчерпан', `Расчётный Rx ${budget.expectedRxDbm} dBm ниже чувствительности ${tech.sensitivityDbm} dBm.`);
  } else if (budget.marginDb !== null && budget.marginDb < 3 && status !== 'offline') {
    push('warning', 'budget-tight', 'Малый запас PON', `До чувствительности осталось ${budget.marginDb} dB — меньше рекомендованных 3 dB.`);
  }

  if (num(input.distanceM, 0) > 15_000) {
    push('info', 'long-line', 'Длинная линия', `Расстояние ${(num(input.distanceM, 0) / 1000).toFixed(1)} км. Следи за бюджетом при добавлении сплиттеров.`);
  }

  return issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

export function evaluateOnt(input = {}) {
  const budget = opticalBudget(input);
  const status = classifyStatus(input, budget);
  const issues = diagnoseOnt(input, budget);
  return { ...input, budget, status, issues };
}

export function summarizeOnts(onts = []) {
  const total = onts.length;
  const online = onts.filter((ont) => ont.status === 'online').length;
  const offline = onts.filter((ont) => ont.status === 'offline').length;
  const degraded = onts.filter((ont) => ont.status === 'degraded').length;
  const withIssues = onts.filter((ont) => (ont.issues || []).length > 0).length;
  const withCritical = onts.filter((ont) => (ont.issues || []).some((issue) => issue.severity === 'critical')).length;
  const rxValues = onts
    .filter((ont) => ont.status !== 'offline' && typeof ont.rxDbm === 'number')
    .map((ont) => ont.rxDbm);
  const avgRxDbm = rxValues.length
    ? round(rxValues.reduce((sum, value) => sum + value, 0) / rxValues.length, 2)
    : null;
  const worstRxDbm = rxValues.length ? Math.min(...rxValues) : null;

  return {
    total,
    online,
    offline,
    degraded,
    withIssues,
    withCritical,
    avgRxDbm,
    worstRxDbm,
    healthPct: total ? round((online / total) * 100, 1) : 100,
  };
}

export function downCauseLabel(cause) {
  if (!cause) return '—';
  return DOWN_CAUSES[String(cause).toLowerCase()] || String(cause);
}
