import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeTechnology } from './optics.js';

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
  }
}

const HOST_RE = /^[a-zA-Z0-9._:[\]-]+$/;
const VENDORS = new Set(['huawei', 'zte', 'bdcom', 'eltex', 'generic']);
const MAX_OLTS = 64;

function asInt(value, field, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ValidationError(`${field}: ожидается целое число от ${min} до ${max}`);
  }
  return n;
}

function asText(value, field, max, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new ValidationError(`${field}: обязательное поле`);
    return '';
  }
  if (typeof value !== 'string') throw new ValidationError(`${field}: ожидается строка`);
  const text = value.trim();
  if (required && !text) throw new ValidationError(`${field}: обязательное поле`);
  if (text.length > max) throw new ValidationError(`${field}: не длиннее ${max} символов`);
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    throw new ValidationError(`${field}: содержит недопустимые символы`);
  }
  return text;
}

/**
 * Validate and normalize OLT connection fields.
 *
 * @param {Record<string, unknown>} input
 * @param {{ partial?: boolean }} [options]
 */
export function normalizeOltInput(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object') throw new ValidationError('ожидается JSON-объект');
  const out = {};

  if (!partial || input.host !== undefined) {
    out.host = asText(input.host, 'host', 253, { required: true });
    if (!HOST_RE.test(out.host)) {
      throw new ValidationError('host: допустимы буквы, цифры, точка, двоеточие, дефис и подчёркивание');
    }
  }

  if (!partial || input.name !== undefined) {
    out.name = asText(input.name, 'name', 64);
  }

  if (!partial || input.community !== undefined) {
    out.community = asText(input.community, 'community', 128, { required: true });
  }

  if (!partial || input.vendor !== undefined) {
    const vendor = String(input.vendor || 'generic').trim().toLowerCase();
    if (!VENDORS.has(vendor)) {
      throw new ValidationError(`vendor: поддерживаются ${[...VENDORS].join(', ')}`);
    }
    out.vendor = vendor;
  }

  if (!partial || input.technology !== undefined) {
    out.technology = normalizeTechnology(input.technology);
  }

  if (!partial || input.model !== undefined) {
    out.model = asText(input.model, 'model', 64);
  }

  if (!partial || input.location !== undefined) {
    out.location = asText(input.location, 'location', 80);
  }

  if (!partial || input.port !== undefined) {
    out.port = input.port === undefined || input.port === '' ? 161 : asInt(input.port, 'port', 1, 65535);
  }

  if (!partial || input.version !== undefined) {
    const version = input.version === undefined ? '2c' : String(input.version);
    if (version !== '1' && version !== '2c') {
      throw new ValidationError('version: поддерживаются 1 и 2c');
    }
    out.version = version;
  }

  if (!partial || input.interval !== undefined) {
    out.interval = input.interval === undefined || input.interval === ''
      ? 60
      : asInt(input.interval, 'interval', 15, 3600);
  }

  if (out.name !== undefined && !out.name) out.name = out.host;
  return out;
}

function sanitizeOlt(olt) {
  return {
    id: olt.id,
    name: asText(olt.name, 'name', 64) || olt.host,
    host: olt.host,
    community: olt.community,
    vendor: olt.vendor || 'generic',
    technology: normalizeTechnology(olt.technology),
    model: olt.model || '',
    location: olt.location || '',
    port: olt.port || 161,
    version: olt.version || '2c',
    interval: olt.interval || 60,
    createdAt: olt.createdAt || new Date().toISOString(),
  };
}

/**
 * Tiny JSON-backed OLT inventory. ONT state and optical history stay in
 * memory inside the poller; only connection settings are persisted.
 */
export class Store {
  /**
   * @param {string|null} file path to inventory.json, or null for memory-only
   * @param {{ seed?: Array<Record<string, unknown>> }} [options]
   */
  constructor(file, { seed } = {}) {
    this.file = file;
    this.olts = [];
    if (seed) {
      this.olts = seed.map((olt) => sanitizeOlt({
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        ...olt,
      }));
    } else if (file) {
      this.load();
    }
  }

  load() {
    if (!this.file || !fs.existsSync(this.file)) return;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (error) {
      throw new Error(`не удалось прочитать ${this.file}: ${error.message}`);
    }
    const list = Array.isArray(parsed) ? parsed : parsed.olts;
    if (!Array.isArray(list)) throw new Error(`${this.file}: ожидается массив olts`);
    this.olts = list
      .filter((olt) => olt && typeof olt === 'object' && olt.host && olt.community)
      .map((olt) => sanitizeOlt(olt))
      .slice(0, MAX_OLTS);
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, olts: this.olts }, null, 2)}\n`, {
      mode: 0o600,
    });
    fs.renameSync(tmp, this.file);
  }

  list() {
    return structuredClone(this.olts);
  }

  find(id) {
    const olt = this.olts.find((item) => item.id === id);
    return olt ? structuredClone(olt) : null;
  }

  add(input) {
    if (this.olts.length >= MAX_OLTS) {
      throw new ValidationError(`достигнут лимит ${MAX_OLTS} OLT`);
    }
    const normalized = normalizeOltInput(input);
    if (this.olts.some((olt) => olt.host.toLowerCase() === normalized.host.toLowerCase())) {
      throw new ValidationError(`OLT ${normalized.host} уже добавлена`);
    }
    const olt = sanitizeOlt({
      ...normalized,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    });
    this.olts.push(olt);
    this.save();
    return structuredClone(olt);
  }

  update(id, patch) {
    const index = this.olts.findIndex((olt) => olt.id === id);
    if (index === -1) return null;
    const normalized = normalizeOltInput(patch, { partial: true });
    const next = { ...this.olts[index], ...normalized };
    if (!next.name) next.name = next.host;
    this.olts[index] = sanitizeOlt(next);
    this.save();
    return structuredClone(this.olts[index]);
  }

  remove(id) {
    const index = this.olts.findIndex((olt) => olt.id === id);
    if (index === -1) return false;
    this.olts.splice(index, 1);
    this.save();
    return true;
  }
}
