import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { Poller } from '../src/poller.js';
import { createDemoAdapter, demoOltConfigs } from '../src/demo.js';

async function boot() {
  const store = new Store(null, { seed: demoOltConfigs() });
  const adapter = createDemoAdapter();
  const poller = new Poller(store, { adapter, historyPoints: 24 });
  const app = createApp({ store, poller, adapter, demo: true });
  poller.start();
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    poller,
    async close() {
      poller.stop();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

let ctx;

test.before(async () => {
  ctx = await boot();
});

test.after(async () => {
  await ctx?.close();
});

test('GET /healthz отдаёт статус демо', async () => {
  const res = await fetch(`${ctx.base}/healthz`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.demo, true);
  assert.equal(body.olts, 3);
});

test('GET / отдаёт собранный дашборд', async () => {
  const res = await fetch(`${ctx.base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /ontwatch/);
  assert.match(html, /Калькулятор оптического бюджета/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy') || '', /default-src 'self'/);
});

test('GET /api/state отдаёт полный снимок', async () => {
  const res = await fetch(`${ctx.base}/api/state`);
  assert.equal(res.status, 200);
  const snap = await res.json();
  assert.equal(snap.demo, true);
  assert.equal(snap.olts.length, 3);
  assert.equal(snap.onts.length, 48);
  assert.equal(snap.summary.total, 48);
  assert.equal(snap.summary.online + snap.summary.degraded + snap.summary.offline, 48);
  assert.ok(snap.onts.every((ont) => Array.isArray(ont.spark)));
});

test('GET /api/onts/:id отдаёт карточку, а неизвестный id — 404', async () => {
  const snap = await (await fetch(`${ctx.base}/api/state`)).json();
  const ont = snap.onts.find((item) => item.status === 'degraded');

  const res = await fetch(`${ctx.base}/api/onts/${encodeURIComponent(ont.id)}`);
  assert.equal(res.status, 200);
  const { ont: detail } = await res.json();
  assert.equal(detail.id, ont.id);
  assert.ok(detail.history.length > 0);
  assert.ok(Array.isArray(detail.events));
  assert.ok(detail.olt.name);

  const missing = await fetch(`${ctx.base}/api/onts/nope`);
  assert.equal(missing.status, 404);
});

test('POST /api/diagnostics считает бюджет и проблемы', async () => {
  const res = await fetch(`${ctx.base}/api/diagnostics`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      technology: 'GPON',
      splitterRatio: 16,
      fiberKm: 3.2,
      splices: 2,
      connectors: 2,
      oltTxDbm: 3.5,
      rxDbm: -18.5,
    }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'degraded');
  assert.equal(body.budget.expectedRxDbm, -12.62);
  assert.equal(body.budget.verdict, 'worse');
  assert.ok(body.issues.some((issue) => issue.code === 'budget-drift'));
});

test('POST /api/diagnostics валидирует вход', async () => {
  const res = await fetch(`${ctx.base}/api/diagnostics`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fiberKm: 900 }),
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /fiberKm/);
});

test('POST /api/olts валидирует и добавляет OLT', async () => {
  const bad = await fetch(`${ctx.base}/api/olts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ host: 'not a host', community: 'ro' }),
  });
  assert.equal(bad.status, 400);

  const res = await fetch(`${ctx.base}/api/olts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ host: '192.0.2.44', community: 'secret', name: 'OLT-TEST' }),
  });
  assert.equal(res.status, 201);
  const { olt } = await res.json();
  assert.equal(olt.name, 'OLT-TEST');
  assert.equal('community' in olt, false, 'community не утекает в ответ');

  const list = await (await fetch(`${ctx.base}/api/state`)).json();
  assert.equal(list.olts.length, 4);
});

test('SSE /api/events отдаёт первый снимок', async () => {
  const controller = new AbortController();
  const res = await fetch(`${ctx.base}/api/events`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const reader = res.body.getReader();
  const { value } = await reader.read();
  controller.abort();
  const chunk = new TextDecoder().decode(value);
  assert.match(chunk, /^retry: 3000/m);
  assert.match(chunk, /^data: \{/m);
});

test('неизвестный маршрут — JSON 404', async () => {
  const res = await fetch(`${ctx.base}/api/nope`);
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.error, 'not found');
});
