import { EventEmitter } from 'node:events';
import { evaluateOnt, summarizeOnts } from './optics.js';

function friendlyError(error) {
  const message = String(error?.message || error || 'неизвестная ошибка');
  if (/timed?\s*out|timeout/i.test(message)) return 'SNMP не ответил (таймаут)';
  if (/NoSuchName|NoSuchObject/i.test(message)) return 'SNMP: нет такого OID — проверь профиль вендора';
  if (/RequestFailed/i.test(message)) return 'SNMP: устройство отклонило запрос';
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/i.test(message)) return 'OLT недоступна по сети';
  if (/профил/i.test(message)) return message;
  return message.slice(0, 200);
}

const STATUS_RANK = { offline: 0, degraded: 1, online: 2 };

function evaluateSeed(raw, fallback) {
  const evaluated = evaluateOnt(raw);
  const history = (raw.history || []).slice();
  const events = (raw.events || []).slice();
  return {
    ...evaluated,
    oltName: raw.oltName || fallback.name,
    history,
    events,
    spark: sparkFrom(history),
  };
}

function sparkFrom(history, points = 24) {
  return history
    .slice(-points)
    .map((point) => (typeof point.rx === 'number' ? point.rx : null))
    .filter((value) => value !== null)
    .map((value) => Math.round(value * 10) / 10);
}

function mergeHistory(previous, raw, now, historyPoints) {
  const history = (previous?.history || []).slice();
  history.push({ t: now, rx: raw.rxDbm ?? null, tx: raw.txDbm ?? null });
  if (history.length > historyPoints) history.splice(0, history.length - historyPoints);
  return history;
}

/**
 * Polls every OLT on its own interval, evaluates optical health of each ONT
 * and keeps a short in-memory history. Emits `update` after each poll so the
 * HTTP layer can push fresh snapshots over SSE.
 */
export class Poller extends EventEmitter {
  /**
   * @param {import('./store.js').Store} store
   * @param {{ adapter: { kind: string, read: Function, seed?: Function },
   *           historyPoints?: number }} options
   */
  constructor(store, { adapter, historyPoints = 72 }) {
    super();
    if (!adapter || typeof adapter.read !== 'function') {
      throw new Error('Poller: adapter с методом read обязателен');
    }
    this.store = store;
    this.adapter = adapter;
    this.historyPoints = Math.max(12, Math.min(600, historyPoints));
    this.runtime = new Map();
    this.timers = new Map();
  }

  get demo() {
    return this.adapter.kind === 'demo';
  }

  start() {
    for (const olt of this.store.list()) this.startOlt(olt);
  }

  startOlt(olt) {
    this.stopOlt(olt.id);
    const runtime = {
      status: 'pending',
      error: null,
      lastPoll: null,
      sysUpTimeSec: null,
      inFlight: false,
      onts: new Map(),
    };

    if (typeof this.adapter.seed === 'function') {
      try {
        for (const raw of this.adapter.seed(olt) || []) {
          const ont = evaluateSeed(raw, olt);
          runtime.onts.set(ont.id, ont);
        }
        if (runtime.onts.size) {
          runtime.status = 'ok';
          runtime.lastPoll = Date.now();
        }
      } catch {
        // seeding is best-effort; the first real poll still works
      }
    }

    this.runtime.set(olt.id, runtime);

    const timer = setInterval(() => {
      void this.poll(olt.id);
    }, olt.interval * 1000);
    timer.unref?.();
    this.timers.set(olt.id, timer);
    setTimeout(() => void this.poll(olt.id), 120).unref?.();
    this.emit('update', olt.id);
  }

  stopOlt(id) {
    const timer = this.timers.get(id);
    if (timer) clearInterval(timer);
    this.timers.delete(id);
    this.runtime.delete(id);
  }

  stop() {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
    this.runtime.clear();
  }

  async poll(id) {
    const olt = this.store.find(id);
    if (!olt) return;
    const runtime = this.runtime.get(id);
    if (!runtime || runtime.inFlight) return;
    runtime.inFlight = true;
    const startedAt = Date.now();

    try {
      const result = await this.adapter.read(olt);
      const now = Date.now();
      const next = new Map();
      for (const raw of result.onts || []) {
        const previous = runtime.onts.get(raw.id);
        const evaluated = evaluateOnt(raw);
        const history = mergeHistory(previous, raw, now, this.historyPoints);
        next.set(raw.id, {
          ...evaluated,
          oltName: raw.oltName || olt.name,
          history,
          events: (raw.events || previous?.events || []).slice(0, 20),
          spark: sparkFrom(history),
        });
      }
      runtime.onts = next;
      runtime.status = 'ok';
      runtime.error = null;
      runtime.lastPoll = now;
      if (result.sysUpTimeSec !== null && result.sysUpTimeSec !== undefined) {
        runtime.sysUpTimeSec = result.sysUpTimeSec;
      }
    } catch (error) {
      runtime.status = 'down';
      runtime.error = friendlyError(error);
      runtime.lastPoll = Date.now();
    } finally {
      runtime.inFlight = false;
      this.emit('update', { id, elapsedMs: Date.now() - startedAt });
    }
  }

  snapshot() {
    const olts = this.store.list();
    const onts = [];
    const oltViews = olts.map((olt) => {
      const runtime = this.runtime.get(olt.id);
      const items = [...(runtime?.onts.values() || [])];
      const summary = summarizeOnts(items);
      onts.push(...items.map((ont) => ({ ...ont, oltId: olt.id, oltName: olt.name })));
      return {
        id: olt.id,
        name: olt.name,
        host: olt.host,
        vendor: olt.vendor,
        model: olt.model,
        technology: olt.technology,
        location: olt.location,
        interval: olt.interval,
        status: runtime?.status ?? 'pending',
        error: runtime?.error ?? null,
        lastPoll: runtime?.lastPoll ?? null,
        sysUpTimeSec: runtime?.sysUpTimeSec ?? null,
        summary,
      };
    });

    onts.sort(
      (a, b) =>
        (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) ||
        (a.oltName || '').localeCompare(b.oltName || '') ||
        (a.alias || '').localeCompare(b.alias || ''),
    );

    return {
      demo: this.demo,
      updatedAt: Date.now(),
      historyPoints: this.historyPoints,
      summary: summarizeOnts(onts),
      olts: oltViews,
      onts: onts.map(publicOnt),
    };
  }

  ontDetail(id) {
    for (const olt of this.store.list()) {
      const runtime = this.runtime.get(olt.id);
      const ont = runtime?.onts.get(id);
      if (!ont) continue;
      return {
        ...publicOnt({ ...ont, oltId: olt.id, oltName: olt.name }),
        olt: {
          id: olt.id,
          name: olt.name,
          host: olt.host,
          vendor: olt.vendor,
          model: olt.model,
          technology: olt.technology,
          location: olt.location,
          status: runtime.status,
          error: runtime.error,
        },
        history: ont.history,
        events: ont.events,
        issues: ont.issues,
      };
    }
    return null;
  }
}

function publicOnt(ont) {
  const issues = ont.issues || [];
  return {
    id: ont.id,
    serial: ont.serial,
    alias: ont.alias,
    address: ont.address || '',
    oltId: ont.oltId,
    oltName: ont.oltName,
    oltVendor: ont.oltVendor || '',
    ponPort: ont.ponPort,
    ontId: ont.ontId,
    technology: ont.technology,
    model: ont.model || '',
    firmware: ont.firmware || '',
    splitterRatio: ont.splitterRatio,
    fiberKm: ont.fiberKm,
    distanceM: ont.distanceM,
    rxDbm: ont.rxDbm,
    txDbm: ont.txDbm,
    status: ont.status,
    adminState: ont.adminState || 'up',
    authState: ont.authState || 'authorized',
    lastDownCause: ont.lastDownCause || null,
    uptimeSec: ont.uptimeSec || 0,
    lastSeen: ont.lastSeen || null,
    budget: ont.budget,
    issues: issues.slice(0, 3),
    issueCount: issues.length,
    spark: ont.spark || [],
  };
}
