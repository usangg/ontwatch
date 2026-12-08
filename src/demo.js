import { normalizeTechnology, opticalBudget, thresholdsFor } from './optics.js';

/**
 * Deterministic demo network: three OLTs, eight PON ports, 48 ONTs.
 * No SNMP and no real customer data. The same seed produces the same
 * dashboard, which keeps screenshots and tests stable.
 */

const OLT_BLUEPRINTS = [
  {
    id: 'olt-north',
    name: 'OLT-01 · Север',
    vendor: 'Huawei',
    model: 'MA5800-X7',
    technology: 'GPON',
    host: '10.10.0.11',
    location: 'АРТУС · Север',
    ponPorts: [
      { id: '0/1', splitterRatio: 8, count: 6 },
      { id: '0/2', splitterRatio: 16, count: 6 },
      { id: '0/3', splitterRatio: 32, count: 6 },
    ],
  },
  {
    id: 'olt-center',
    name: 'OLT-02 · Центр',
    vendor: 'ZTE',
    model: 'C320',
    technology: 'GPON',
    host: '10.10.0.12',
    location: 'АРТУС · Центр',
    ponPorts: [
      { id: '1/1', splitterRatio: 8, count: 6 },
      { id: '1/2', splitterRatio: 16, count: 6 },
      { id: '1/3', splitterRatio: 64, count: 6 },
    ],
  },
  {
    id: 'olt-south',
    name: 'OLT-03 · Юг',
    vendor: 'BDCOM',
    model: 'P3310C',
    technology: 'EPON',
    host: '10.10.0.13',
    location: 'АРТУС · Юг',
    ponPorts: [
      { id: '0/1', splitterRatio: 16, count: 6 },
      { id: '0/2', splitterRatio: 8, count: 6 },
    ],
  },
];

const STREETS = [
  'ул. Советская',
  'ул. Ленина',
  'пр-т Октябрьский',
  'ул. Гагарина',
  'ул. Мира',
  'пер. Школьный',
  'ул. Победы',
  'ул. Кирова',
  'ул. Артёма',
  'ул. Луганская',
];

const BUILDINGS = [3, 7, 12, 18, 23, 34, 48, 64, 77, 105, 14, 29];

const SURNAMES = [
  'Иванов',
  'Петрова',
  'Сидоров',
  'Кузнецов',
  'Смирнова',
  'Волков',
  'Морозов',
  'Фёдорова',
  'Соколов',
  'Попова',
  'Лебедев',
  'Козлова',
  'Новиков',
  'Егорова',
  'Максимов',
  'Павлова',
];

const COMPANIES = ['Сбербанк', 'Аптека', 'Пятёрочка', 'МФЦ', 'Почта', 'Кофейня'];
const SHOPS = ['Магнит', 'DNS', 'Fix Price', 'Wildberries', 'Оптика'];

const MODELS = {
  Huawei: ['HG8245H', 'HG8145V5', 'HN8255Ws'],
  ZTE: ['F660', 'F670L', 'F601'],
  BDCOM: ['EP-ONU-1G', 'EP-ONU-2G', 'EP-ONU-4G'],
};

const FIRMWARE = {
  Huawei: ['V5R020C10S120', 'V5R021C00S160', 'V6R021C10S310'],
  ZTE: ['V6.0.0P1N12', 'V6.0.0P2N8', 'V5.2.0P1T3'],
  BDCOM: ['2.0.3', '2.1.1', '1.9.8'],
};

/**
 * Scenario positions in the global ONT list. A fixed set of sick ONTs makes
 * the dashboard tell a story without random state changes on every refresh.
 */
const SCENARIOS = {
  7: { penalty: -4.2, note: 'low-rx' },
  12: { offline: 'dying-gasp' },
  15: { offline: 'admin-down' },
  19: { penalty: -3.1, note: 'low-rx' },
  22: { txBoost: 3.0, note: 'high-tx' },
  26: { offline: 'link-down' },
  28: { offline: 'auth-fail' },
  33: { penalty: -6.8, note: 'low-rx' },
  37: { offline: 'los' },
  41: { penalty: -3.8, note: 'low-rx' },
  44: { penalty: -4.9, note: 'low-rx' },
};

const HISTORY_POINTS = 36;
const HISTORY_STEP_MS = 5 * 60 * 1000;

function hashString(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function mulberry32(seed) {
  let value = seed >>> 0;
  return function next() {
    value += 0x6d2b79f5;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function serialFor(vendor, index) {
  const prefix = vendor === 'Huawei' ? 'HWTC' : vendor === 'ZTE' ? 'ZTEG' : 'BDCM';
  return `${prefix}${(0x10000000 + index * 0x1a2b3c).toString(16).toUpperCase().slice(-8)}`;
}

function aliasFor(index) {
  if (index % 11 === 0) return `офис · ${COMPANIES[index % COMPANIES.length]}`;
  if (index % 13 === 0) return `магазин · ${SHOPS[index % SHOPS.length]}`;
  return `кв. ${12 + index * 7} · ${SURNAMES[index % SURNAMES.length]}`;
}

function addressFor(index) {
  return `${STREETS[index % STREETS.length]}, ${BUILDINGS[index % BUILDINGS.length]}`;
}

function historyFor({ now, rxBase, txBase, offline, seed }) {
  const random = mulberry32(seed);
  const history = [];
  const offlineAt = HISTORY_POINTS - 6;
  for (let i = 0; i < HISTORY_POINTS; i += 1) {
    const t = now - (HISTORY_POINTS - 1 - i) * HISTORY_STEP_MS;
    if (offline && i >= offlineAt) {
      history.push({ t, rx: null, tx: null });
      continue;
    }
    const wave = Math.sin((t + seed * 997) / 1_800_000) * 0.16;
    const noise = (random() - 0.5) * 0.12;
    history.push({
      t,
      rx: round(rxBase + wave + noise, 2),
      tx: round(txBase + (random() - 0.5) * 0.08, 2),
    });
  }
  return history;
}

function eventsFor({ now, scenario, status, serial }) {
  const events = [];
  if (scenario.offline) {
    events.push({
      t: now - 18 * 60 * 1000,
      type: 'critical',
      message: scenario.offline === 'dying-gasp'
        ? 'dying gasp: пропало питание ONT'
        : scenario.offline === 'auth-fail'
          ? 'auth fail: серийник не авторизован'
          : scenario.offline === 'los'
            ? 'LOS: потеря оптического сигнала'
            : 'link down: ONT ушёл из сети',
    });
    events.push({ t: now - 42 * 60 * 1000, type: 'info', message: `ONT ${serial} был в сети` });
  } else if (status === 'degraded') {
    events.push({
      t: now - 26 * 60 * 1000,
      type: 'warning',
      message: scenario.note === 'high-tx' ? 'Tx выше нормы: проверь коннектор' : 'Rx ниже комфортного порога',
    });
    events.push({ t: now - 3 * 60 * 60 * 1000, type: 'info', message: 'ONT зарегистрирован на OLT' });
  } else {
    events.push({ t: now - 9 * 60 * 60 * 1000, type: 'info', message: 'ONT зарегистрирован на OLT' });
  }
  return events;
}

export function createDemoInventory(now = Date.now()) {
  const olts = OLT_BLUEPRINTS.map((blueprint) => ({
    ...blueprint,
    status: 'online',
    uptimeSec: 86_400 * 14 + hashString(blueprint.id) % 86_400,
  }));

  const onts = [];
  let globalIndex = 0;

  for (const olt of olts) {
    const tech = thresholdsFor(olt.technology);
    for (const port of olt.ponPorts) {
      for (let i = 0; i < port.count; i += 1) {
        const index = globalIndex;
        globalIndex += 1;
        const scenario = SCENARIOS[index] || {};
        const random = mulberry32(hashString(`${olt.id}:${port.id}:${i}`));
        const ratio = port.splitterRatio;
        const far = ratio >= 32;
        const fiberKm = round(0.35 + random() * (far ? 12 : 6.5), 1);
        const splices = 1 + Math.floor(random() * 3);
        const connectors = 2;
        const oltTxDbm = tech.defaultOltTxDbm;
        const budget = opticalBudget({
          technology: olt.technology,
          oltTxDbm,
          splitterRatio: ratio,
          fiberKm,
          splices,
          connectors,
          rxDbm: null,
        });
        const baseRx = budget.expectedRxDbm + (random() * 1.3 - 0.5);
        const txBase = (olt.technology === 'EPON' ? 1.1 : 2.2) + random() * 0.7;
        const offline = Boolean(scenario.offline);
        const rx = offline ? null : round(baseRx + (scenario.penalty || 0), 2);
        const tx = offline ? null : round(txBase + (scenario.txBoost || 0), 2);
        const serial = serialFor(olt.vendor, index);
        const statusHint = offline ? 'offline' : scenario.penalty || scenario.txBoost ? 'degraded' : undefined;
        const modelList = MODELS[olt.vendor] || MODELS.Huawei;
        const firmwareList = FIRMWARE[olt.vendor] || FIRMWARE.Huawei;

        onts.push({
          id: `${olt.id}:${port.id}:${i + 1}`,
          serial,
          alias: aliasFor(index),
          address: addressFor(index),
          oltId: olt.id,
          oltName: olt.name,
          oltVendor: olt.vendor,
          ponPort: port.id,
          ontId: String(i + 1),
          technology: normalizeTechnology(olt.technology),
          model: modelList[index % modelList.length],
          firmware: firmwareList[index % firmwareList.length],
          splitterRatio: ratio,
          fiberKm,
          splices,
          connectors,
          oltTxDbm,
          rxDbm: rx,
          txDbm: tx,
          distanceM: Math.round(fiberKm * 1000 * (1.06 + random() * 0.06)),
          statusHint,
          adminState: scenario.offline === 'admin-down' ? 'down' : 'up',
          authState: scenario.offline === 'auth-fail' ? 'denied' : 'authorized',
          lastDownCause: scenario.offline || null,
          uptimeSec: offline ? 0 : Math.round(3_600 + random() * 86_400 * 24),
          lastSeen: offline ? now - 18 * 60 * 1000 : now,
          history: historyFor({ now, rxBase: rx ?? baseRx, txBase, offline, seed: hashString(serial) }),
          events: eventsFor({ now, scenario, status: statusHint || 'online', serial }),
        });
      }
    }
  }

  return { generatedAt: now, olts, onts };
}

/**
 * Store seed for the demo: OLT configs without exposing them as real hosts.
 */
export function demoOltConfigs(now = Date.now()) {
  return createDemoInventory(now).olts.map((olt) => ({
    ...olt,
    community: 'demo',
    port: 161,
    version: '2c',
    interval: 5,
  }));
}

function cloneOnt(ont) {
  return {
    ...ont,
    history: (ont.history || []).map((point) => ({ ...point })),
    events: (ont.events || []).map((event) => ({ ...event })),
  };
}

/**
 * Demo adapter: reads from the synthetic inventory, adds a gentle optical
 * drift so the UI looks alive, and keeps every identifier stable.
 */
export function createDemoAdapter({ now = Date.now() } = {}) {
  const inventory = createDemoInventory(now);
  const byOlt = new Map();
  for (const ont of inventory.onts) {
    if (!byOlt.has(ont.oltId)) byOlt.set(ont.oltId, []);
    byOlt.get(ont.oltId).push(ont);
  }

  const oltById = new Map(inventory.olts.map((olt) => [olt.id, olt]));

  function liveOnt(ont, tick) {
    if (ont.rxDbm === null) return cloneOnt(ont);
    const phase = hashString(ont.id);
    const wave = Math.sin((tick + phase) / 9) * 0.18 + Math.sin((tick + phase) / 31) * 0.07;
    return {
      ...cloneOnt(ont),
      rxDbm: round(ont.rxDbm + wave, 2),
      txDbm:
        ont.txDbm === null
          ? null
          : round(ont.txDbm + Math.sin((tick + hashString(ont.serial)) / 13) * 0.05, 2),
      lastSeen: Date.now(),
    };
  }

  return {
    kind: 'demo',

    seed(olt) {
      return (byOlt.get(olt.id) || []).map((ont) => cloneOnt(ont));
    },

    async probe(input) {
      const olt = [...oltById.values()].find((item) => item.host === input.host);
      return {
        sysName: olt?.name || input.name || input.host,
        sysDescr: `${olt?.vendor || 'Demo'} ${olt?.model || 'OLT'} (demo)`,
        sysUpTimeSec: 86_400 * 14,
      };
    },

    async read(olt) {
      const tick = Math.floor(Date.now() / 5000);
      const base = oltById.get(olt.id);
      return {
        sysUpTimeSec: base?.uptimeSec ?? null,
        onts: (byOlt.get(olt.id) || []).map((ont) => liveOnt(ont, tick)),
      };
    },
  };
}
