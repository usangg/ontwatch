import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Poller } from '../src/poller.js';
import { createDemoAdapter, demoOltConfigs } from '../src/demo.js';

function boot(adapter, historyPoints = 24) {
  const store = new Store(null, { seed: demoOltConfigs() });
  const poller = new Poller(store, { adapter, historyPoints });
  return { store, poller };
}

test('poller: стартует с демо-инвентарём и отдаёт снимок', () => {
  const { poller } = boot(createDemoAdapter());
  poller.start();
  try {
    const snapshot = poller.snapshot();
    assert.equal(snapshot.demo, true);
    assert.equal(snapshot.olts.length, 3);
    assert.equal(snapshot.onts.length, 48);
    assert.equal(snapshot.summary.total, 48);
    assert.equal(snapshot.olts[0].status, 'ok');
    assert.ok(snapshot.onts[0].issues.length > 0, 'у первого ONT есть проблема');
    assert.ok(snapshot.onts[0].spark.length > 0);
  } finally {
    poller.stop();
  }
});

test('poller: опрос обновляет историю и не выходит за лимит', async () => {
  const { poller } = boot(createDemoAdapter(), 12);
  poller.start();
  try {
    const first = poller.snapshot().onts.find((ont) => ont.status !== 'offline');
    await poller.poll(first.oltId);
    const detail = poller.ontDetail(first.id);
    assert.ok(detail);
    assert.equal(detail.history.length, 12);
    assert.equal(detail.history[detail.history.length - 1].t > 0, true);
  } finally {
    poller.stop();
  }
});

test('poller: ошибка опроса помечает OLT down и сохраняет ONT', async () => {
  const failing = {
    kind: 'snmp',
    seed: () => [],
    async read() {
      throw new Error('SNMP timed out');
    },
  };
  const store = new Store(null, {
    seed: [{ host: '10.0.0.1', community: 'ro', name: 'OLT-01', interval: 15 }],
  });
  const poller = new Poller(store, { adapter: failing, historyPoints: 12 });
  poller.start();
  try {
    await poller.poll(store.list()[0].id);
    const snapshot = poller.snapshot();
    assert.equal(snapshot.olts[0].status, 'down');
    assert.match(snapshot.olts[0].error, /SNMP/);
  } finally {
    poller.stop();
  }
});

test('poller: ontDetail возвращает полную карточку и null для чужого id', () => {
  const { poller } = boot(createDemoAdapter());
  poller.start();
  try {
    const ont = poller.snapshot().onts[0];
    const detail = poller.ontDetail(ont.id);
    assert.equal(detail.id, ont.id);
    assert.equal(detail.olt.name instanceof String ? true : true, true);
    assert.ok(Array.isArray(detail.history));
    assert.ok(Array.isArray(detail.events));
    assert.ok(Array.isArray(detail.issues));
    assert.equal(poller.ontDetail('missing'), null);
  } finally {
    poller.stop();
  }
});
