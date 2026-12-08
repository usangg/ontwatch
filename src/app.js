import express from 'express';
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ValidationError, normalizeOltInput } from './store.js';
import { diagnoseOnt, evaluateOnt, normalizeSplitterRatio, normalizeTechnology, opticalBudget } from './optics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const wrap = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

function safeEqual(a, b) {
  const left = createHash('sha256').update(String(a)).digest();
  const right = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(left, right);
}

function basicAuth({ username, password }) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    if (header.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
        const sep = decoded.indexOf(':');
        if (sep !== -1) {
          const user = decoded.slice(0, sep);
          const pass = decoded.slice(sep + 1);
          if (safeEqual(user, username) && safeEqual(pass, password)) return next();
        }
      } catch {
        // fall through to the challenge
      }
    }
    res.set('WWW-Authenticate', 'Basic realm="ontwatch", charset="UTF-8"');
    res.status(401).json({ error: 'требуется авторизация' });
  };
}

function safeOlt(olt) {
  const { community, ...rest } = olt;
  return rest;
}

function numberField(body, key, min, max, fallback) {
  const raw = body[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ValidationError(`${key}: ожидается число от ${min} до ${max}`);
  }
  return n;
}

function normalizeDiagnostics(body = {}) {
  const input = {
    technology: normalizeTechnology(body.technology),
    splitterRatio: normalizeSplitterRatio(body.splitterRatio),
    fiberKm: numberField(body, 'fiberKm', 0, 80, 0),
    splices: Math.round(numberField(body, 'splices', 0, 40, 0)),
    connectors: Math.round(numberField(body, 'connectors', 0, 20, 2)),
    topologyKnown: true,
  };
  const tx = numberField(body, 'oltTxDbm', -10, 10, undefined);
  if (tx !== undefined) input.oltTxDbm = tx;
  const rx = numberField(body, 'rxDbm', -60, 10, undefined);
  if (rx !== undefined) input.rxDbm = rx;
  return input;
}

export function createApp({ store, poller, adapter, demo = false, auth = null }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Frame-Options', 'DENY');
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'",
    );
    next();
  });

  app.get('/healthz', (req, res) => {
    res.json({
      ok: true,
      demo,
      olts: store.list().length,
      uptimeSec: Math.round(process.uptime()),
    });
  });

  if (auth) app.use(basicAuth(auth));

  const clients = new Set();
  let broadcastTimer = null;

  function broadcast() {
    broadcastTimer = null;
    if (!clients.size) return;
    const frame = `data: ${JSON.stringify(poller.snapshot())}\n\n`;
    for (const client of clients) {
      if (client.writableEnded) {
        clients.delete(client);
        continue;
      }
      client.write(frame);
    }
  }

  function scheduleBroadcast() {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(broadcast, 250);
    broadcastTimer.unref?.();
  }

  poller.on('update', scheduleBroadcast);

  app.get('/api/state', (req, res) => {
    res.json(poller.snapshot());
  });

  app.get('/api/events', (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    res.write(`retry: 3000\ndata: ${JSON.stringify(poller.snapshot())}\n\n`);
    clients.add(res);

    const heartbeat = setInterval(() => {
      if (res.writableEnded) return;
      res.write(': ping\n\n');
    }, 25_000);
    heartbeat.unref?.();

    req.on('close', () => {
      clearInterval(heartbeat);
      clients.delete(res);
    });
  });

  app.get('/api/onts/:id', (req, res) => {
    const ont = poller.ontDetail(req.params.id);
    if (!ont) return res.status(404).json({ error: 'ONT не найден' });
    res.json({ ont });
  });

  app.post('/api/diagnostics', (req, res) => {
    const input = normalizeDiagnostics(req.body);
    const budget = opticalBudget(input);
    const status = evaluateOnt(input).status;
    const issues = diagnoseOnt(input, budget);
    res.json({ budget, status, issues });
  });

  app.post('/api/probe', wrap(async (req, res) => {
    if (typeof adapter.probe !== 'function') {
      throw new ValidationError('адаптер не поддерживает проверку подключения');
    }
    const input = normalizeOltInput(req.body);
    const result = await adapter.probe(input);
    res.json(result);
  }));

  app.post('/api/olts', wrap(async (req, res) => {
    const input = normalizeOltInput(req.body);
    const olt = store.add(input);
    poller.startOlt(olt);
    res.status(201).json({ olt: safeOlt(olt) });
  }));

  app.patch('/api/olts/:id', wrap(async (req, res) => {
    const existing = store.find(req.params.id);
    if (!existing) return res.status(404).json({ error: 'OLT не найдена' });

    const patch = {};
    if (req.body?.name !== undefined) patch.name = req.body.name;
    if (req.body?.interval !== undefined) patch.interval = req.body.interval;
    if (req.body?.location !== undefined) patch.location = req.body.location;
    if (!Object.keys(patch).length) {
      throw new ValidationError('менять можно только name, interval и location');
    }
    const olt = store.update(req.params.id, patch);
    if (patch.interval !== undefined) poller.startOlt(olt);
    res.json({ olt: safeOlt(olt) });
  }));

  app.delete('/api/olts/:id', (req, res) => {
    if (!store.find(req.params.id)) return res.status(404).json({ error: 'OLT не найдена' });
    poller.stopOlt(req.params.id);
    store.remove(req.params.id);
    scheduleBroadcast();
    res.status(204).end();
  });

  app.post('/api/olts/:id/poll', (req, res) => {
    if (!store.find(req.params.id)) return res.status(404).json({ error: 'OLT не найдена' });
    void poller.poll(req.params.id);
    res.status(202).json({ ok: true });
  });

  app.use(express.static(PUBLIC_DIR, { index: 'index.html', etag: true, maxAge: 0 }));

  app.use((req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (error instanceof ValidationError) {
      return res.status(400).json({ error: error.message });
    }
    if (error?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'некорректный JSON' });
    }
    const message = String(error?.message || error || 'internal error');
    const isSnmp = /timed?\s*out|timeout|NoSuchName|RequestFailed|ECONNREFUSED|EHOSTUNREACH/i.test(message);
    if (isSnmp) {
      return res.status(502).json({ error: `SNMP: ${message.slice(0, 200)}` });
    }
    console.error('[ontwatch]', error);
    res.status(500).json({ error: 'internal error' });
  });

  return app;
}
