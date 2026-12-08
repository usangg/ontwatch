import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, ValidationError, normalizeOltInput } from '../src/store.js';

test('normalizeOltInput: значения по умолчанию и нормализация', () => {
  const olt = normalizeOltInput({
    host: '10.10.0.11',
    community: 'readonly',
    name: '  OLT-01  ',
    vendor: 'HUAWEI',
    technology: 'gpon',
  });

  assert.equal(olt.host, '10.10.0.11');
  assert.equal(olt.name, 'OLT-01');
  assert.equal(olt.vendor, 'huawei');
  assert.equal(olt.technology, 'GPON');
  assert.equal(olt.port, 161);
  assert.equal(olt.version, '2c');
  assert.equal(olt.interval, 60);
});

test('normalizeOltInput: имя по умолчанию равно host', () => {
  const olt = normalizeOltInput({ host: 'olt.example.net', community: 'ro' });
  assert.equal(olt.name, 'olt.example.net');
});

test('normalizeOltInput: отвергает плохие данные', () => {
  assert.throws(() => normalizeOltInput({ community: 'ro' }), ValidationError);
  assert.throws(() => normalizeOltInput({ host: 'bad host!', community: 'ro' }), ValidationError);
  assert.throws(() => normalizeOltInput({ host: '10.0.0.1' }), ValidationError);
  assert.throws(() => normalizeOltInput({ host: '10.0.0.1', community: 'ro', vendor: 'nokia' }), ValidationError);
  assert.throws(() => normalizeOltInput({ host: '10.0.0.1', community: 'ro', interval: 3 }), ValidationError);
  assert.throws(() => normalizeOltInput({ host: '10.0.0.1', community: 'ro', version: '3' }), ValidationError);
});

test('normalizeOltInput: partial меняет только переданные поля', () => {
  const patch = normalizeOltInput({ interval: 120, location: 'АРТУС' }, { partial: true });
  assert.deepEqual(patch, { interval: 120, location: 'АРТУС' });
});

test('Store: добавление, поиск, обновление и удаление', () => {
  const store = new Store(null);
  const olt = store.add({ host: '10.0.0.1', community: 'ro', name: 'OLT-01' });

  assert.equal(store.list().length, 1);
  assert.equal(store.find(olt.id).name, 'OLT-01');
  assert.equal(store.add({ host: '10.0.0.2', community: 'ro' }).name, '10.0.0.2');
  assert.throws(() => store.add({ host: '10.0.0.1', community: 'ro' }), ValidationError);

  const updated = store.update(olt.id, { name: 'OLT-01 · Север', interval: 120 });
  assert.equal(updated.name, 'OLT-01 · Север');
  assert.equal(updated.interval, 120);

  assert.equal(store.remove(olt.id), true);
  assert.equal(store.find(olt.id), null);
  assert.equal(store.remove('missing'), false);
});

test('Store: сохраняет и перечитывает inventory.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ontwatch-'));
  const file = path.join(dir, 'inventory.json');
  try {
    const store = new Store(file);
    const olt = store.add({ host: '10.0.0.5', community: 'secret', name: 'OLT-05' });
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }

    const reloaded = new Store(file);
    const list = reloaded.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, olt.id);
    assert.equal(list[0].community, 'secret');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
