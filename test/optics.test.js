import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyStatus,
  diagnoseOnt,
  evaluateOnt,
  normalizeSplitterRatio,
  normalizeTechnology,
  opticalBudget,
  splitterLossDb,
  summarizeOnts,
  thresholdsFor,
} from '../src/optics.js';
import { createDemoInventory } from '../src/demo.js';

const close = (actual, expected, epsilon = 0.001) => {
  assert.ok(Math.abs(actual - expected) < epsilon, `${actual} != ${expected}`);
};

test('normalizeTechnology: GPON, EPON и XGS-PON', () => {
  assert.equal(normalizeTechnology('gpon'), 'GPON');
  assert.equal(normalizeTechnology('epon'), 'EPON');
  assert.equal(normalizeTechnology('xgs-pon'), 'XGS-PON');
  assert.equal(normalizeTechnology('xgspon'), 'XGS-PON');
  assert.equal(normalizeTechnology('что-то'), 'GPON');
});

test('normalizeSplitterRatio и потери сплиттеров', () => {
  assert.equal(normalizeSplitterRatio('1:16'), 16);
  assert.equal(normalizeSplitterRatio('1x32'), 32);
  assert.equal(normalizeSplitterRatio(8), 8);
  assert.equal(normalizeSplitterRatio('нет'), 8);
  assert.equal(splitterLossDb(2), 3.6);
  assert.equal(splitterLossDb(16), 13.8);
  assert.equal(splitterLossDb(64), 20.5);
});

test('opticalBudget: расчёт потерь, запаса и вердикта', () => {
  const budget = opticalBudget({
    technology: 'GPON',
    oltTxDbm: 3.5,
    splitterRatio: 16,
    fiberKm: 3.2,
    splices: 2,
    connectors: 2,
    rxDbm: -18.5,
  });

  close(budget.totalLossDb, 16.12);
  close(budget.expectedRxDbm, -12.62);
  close(budget.marginDb, 14.38);
  close(budget.deltaDb, -5.88);
  assert.equal(budget.verdict, 'worse');
  assert.equal(budget.topologyKnown, true);
  assert.equal(budget.items.length, 5);
});

test('opticalBudget: без топологии не выдумывает расчёт', () => {
  const budget = opticalBudget({
    technology: 'GPON',
    rxDbm: -18,
    topologyKnown: false,
  });

  assert.equal(budget.expectedRxDbm, null);
  assert.equal(budget.marginDb, null);
  assert.equal(budget.deltaDb, null);
  assert.equal(budget.verdict, 'unknown');
  assert.equal(classifyStatus({ technology: 'GPON', rxDbm: -18, topologyKnown: false }, budget), 'online');
});

test('classifyStatus: пороги Rx, Tx и деградация бюджета', () => {
  const flat = { technology: 'GPON', rxDbm: -18, topologyKnown: false };
  assert.equal(classifyStatus(flat, opticalBudget(flat)), 'online');

  const low = opticalBudget({ technology: 'GPON', rxDbm: -25.5 });
  assert.equal(classifyStatus({ technology: 'GPON', rxDbm: -25.5 }, low), 'degraded');

  const critical = opticalBudget({ technology: 'GPON', rxDbm: -27.5 });
  assert.equal(classifyStatus({ technology: 'GPON', rxDbm: -27.5 }, critical), 'degraded');

  const highTx = { technology: 'GPON', rxDbm: -18, txDbm: 7.2, topologyKnown: false };
  assert.equal(classifyStatus(highTx, opticalBudget(highTx)), 'degraded');
});

test('diagnoseOnt: offline и причины падения', () => {
  const gasping = evaluateOnt({
    technology: 'GPON',
    statusHint: 'offline',
    lastDownCause: 'dying-gasp',
  });
  assert.equal(gasping.status, 'offline');
  assert.equal(gasping.issues[0].code, 'dying-gasp');

  const auth = evaluateOnt({
    technology: 'GPON',
    statusHint: 'offline',
    authState: 'denied',
  });
  assert.equal(auth.issues[0].code, 'auth-fail');

  const los = evaluateOnt({
    technology: 'GPON',
    statusHint: 'offline',
    lastDownCause: 'los',
  });
  assert.equal(los.issues[0].code, 'los');
});

test('diagnoseOnt: низкий Rx, дрейф бюджета и исчерпанный бюджет', () => {
  const lowRx = evaluateOnt({ technology: 'GPON', rxDbm: -25.6 });
  assert.equal(lowRx.status, 'degraded');
  assert.ok(lowRx.issues.some((issue) => issue.code === 'rx-low'));

  const drift = evaluateOnt({
    technology: 'GPON',
    rxDbm: -18,
    oltTxDbm: 3.5,
    splitterRatio: 16,
    fiberKm: 3.2,
    splices: 2,
    connectors: 2,
  });
  assert.equal(drift.status, 'degraded');
  assert.ok(drift.issues.some((issue) => issue.code === 'budget-drift'));

  const exhausted = evaluateOnt({
    technology: 'GPON',
    splitterRatio: 64,
    fiberKm: 28,
    splices: 15,
    connectors: 4,
  });
  assert.ok(exhausted.issues.some((issue) => issue.code === 'budget-exhausted'));
});

test('summarizeOnts: агрегаты для дашборда', () => {
  const summary = summarizeOnts([
    { status: 'online', rxDbm: -18, issues: [] },
    { status: 'degraded', rxDbm: -25.4, issues: [{ severity: 'warning' }] },
    { status: 'offline', rxDbm: null, issues: [{ severity: 'critical' }] },
    { status: 'offline', rxDbm: null, issues: [{ severity: 'critical' }] },
  ]);

  assert.equal(summary.total, 4);
  assert.equal(summary.online, 1);
  assert.equal(summary.degraded, 1);
  assert.equal(summary.offline, 2);
  assert.equal(summary.withIssues, 3);
  assert.equal(summary.withCritical, 2);
  assert.equal(summary.healthPct, 25);
  close(summary.avgRxDbm, -21.7, 0.01);
  assert.equal(summary.worstRxDbm, -25.4);
});

test('thresholdsFor отдаёт пороги по технологии', () => {
  assert.equal(thresholdsFor('GPON').sensitivityDbm, -27);
  assert.equal(thresholdsFor('EPON').sensitivityDbm, -24);
  assert.equal(thresholdsFor('XGS-PON').warnRxDbm, -26);
});

test('demo inventory: 3 OLT, 48 ONT и стабильные идентификаторы', () => {
  const first = createDemoInventory(1_700_000_000_000);
  const second = createDemoInventory(1_700_000_000_000);

  assert.equal(first.olts.length, 3);
  assert.equal(first.onts.length, 48);
  assert.deepEqual(
    first.onts.map((ont) => ont.id),
    second.onts.map((ont) => ont.id),
  );

  const evaluated = first.onts.map((ont) => evaluateOnt(ont));
  const statuses = evaluated.reduce((acc, ont) => {
    acc[ont.status] = (acc[ont.status] || 0) + 1;
    return acc;
  }, {});
  assert.ok(statuses.offline >= 4, 'в демо есть упавшие ONT');
  assert.ok(statuses.degraded >= 4, 'в демо есть деградация');
  assert.ok(statuses.online >= 30, 'большая часть ONT в сети');

  const serials = new Set(first.onts.map((ont) => ont.serial));
  assert.equal(serials.size, 48);
});
