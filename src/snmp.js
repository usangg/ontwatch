import snmp from 'net-snmp';

/**
 * Read-only SNMP adapter for PON OLTs.
 *
 * The live path is intentionally small: read system identity plus the optical
 * DDM tables, then let the shared optics engine do the diagnosis. Vendor OID
 * maps differ a lot, so Huawei has built-in defaults and every other vendor
 * can be pointed at custom OIDs through ONT_RX_OID / ONT_TX_OID.
 */

export const OID = {
  sysDescr: '1.3.6.1.2.1.1.1.0',
  sysUpTime: '1.3.6.1.2.1.1.3.0',
  sysName: '1.3.6.1.2.1.1.5.0',
};

const HUAWEI = {
  rxOid: '1.3.6.1.4.1.2011.6.128.1.1.2.51.1.4',
  txOid: '1.3.6.1.4.1.2011.6.128.1.1.2.51.1.3',
  scale: 0.01,
};

const SENSITIVITY = { rx: { min: -60, max: 5 }, tx: { min: -15, max: 15 } };

function createSession(olt) {
  return snmp.createSession(olt.host, olt.community, {
    version: olt.version === '1' ? snmp.Version1 : snmp.Version2c,
    port: olt.port,
    timeout: Math.max(500, Number(process.env.SNMP_TIMEOUT_MS) || 2500),
    retries: 1,
  });
}

function closeSession(session) {
  try {
    session.close();
  } catch {
    // ignore: the socket may already be gone
  }
}

function getVarbinds(session, oids) {
  return new Promise((resolve, reject) => {
    session.get(oids, (error, varbinds) => {
      if (error) reject(error);
      else resolve(varbinds || []);
    });
  });
}

function walkTable(session, baseOid) {
  return new Promise((resolve, reject) => {
    const rows = new Map();
    session.subtree(
      baseOid,
      24,
      (varbinds) => {
        for (const vb of varbinds || []) {
          if (!vb || typeof vb.oid !== 'string') continue;
          const suffix = vb.oid.slice(baseOid.length + 1);
          if (suffix) rows.set(suffix, vb);
        }
      },
      (error) => {
        if (error) reject(error);
        else resolve(rows);
      },
    );
  });
}

function isMissing(vb) {
  if (!vb) return true;
  return (
    vb.type === snmp.ObjectType.NoSuchObject ||
    vb.type === snmp.ObjectType.NoSuchInstance ||
    vb.type === snmp.ObjectType.EndOfMibView
  );
}

function decodeText(vb) {
  if (isMissing(vb)) return '';
  const value = vb.value;
  if (value === null || value === undefined) return '';
  if (Buffer.isBuffer(value)) return value.toString('utf8').replace(/\u0000+$/g, '').trim();
  return String(value).replace(/\u0000+$/g, '').trim();
}

function decodeNumber(vb) {
  if (isMissing(vb)) return null;
  const value = vb.value;
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return Number(value);
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function opticalDbm(vb, scale, range) {
  const raw = decodeNumber(vb);
  if (raw === null) return null;
  const dbm = raw * scale;
  if (dbm < range.min || dbm > range.max) return null;
  return Math.round(dbm * 100) / 100;
}

function envOid(name) {
  const value = process.env[name];
  return typeof value === 'string' && /^\d+(\.\d+)+$/.test(value.trim()) ? value.trim() : null;
}

export function resolveProfile(olt) {
  const vendor = String(olt.vendor || 'generic').toLowerCase();
  const customRx = envOid('ONT_RX_OID');
  const customTx = envOid('ONT_TX_OID');
  const scale = Number(process.env.ONT_OPTIC_SCALE) || 0.01;

  if (customRx) {
    return {
      vendor: vendor || 'custom',
      rxOid: customRx,
      txOid: customTx,
      scale,
      source: 'env',
    };
  }

  if (vendor === 'huawei') {
    return { vendor, ...HUAWEI, source: 'builtin' };
  }

  throw new Error(
    `нет SNMP-профиля для ${vendor}: задай ONT_RX_OID/ONT_TX_OID или включи DEMO=1`,
  );
}

/**
 * Read system identity of an OLT.
 *
 * @param {{host: string, community: string, port?: number, version?: string, name?: string}} olt
 */
export async function probeOlt(olt) {
  const session = createSession(olt);
  try {
    const [nameVb, descrVb, uptimeVb] = await getVarbinds(session, [
      OID.sysName,
      OID.sysDescr,
      OID.sysUpTime,
    ]);
    const uptime = decodeNumber(uptimeVb);
    return {
      sysName: decodeText(nameVb) || olt.name || olt.host,
      sysDescr: decodeText(descrVb).slice(0, 256),
      sysUpTimeSec: uptime === null ? null : Math.max(0, Math.round(uptime / 100)),
    };
  } finally {
    closeSession(session);
  }
}

/**
 * Read optical levels for every ONT the OLT exposes in its DDM table.
 *
 * @param {import('./store.js').Store} olt
 */
export async function readOlt(olt) {
  const profile = resolveProfile(olt);
  const session = createSession(olt);
  try {
    const uptimeVb = (await getVarbinds(session, [OID.sysUpTime]))[0];
    const [rxRows, txRows] = await Promise.all([
      walkTable(session, profile.rxOid),
      profile.txOid ? walkTable(session, profile.txOid).catch(() => new Map()) : Promise.resolve(new Map()),
    ]);

    const keys = [...new Set([...rxRows.keys(), ...txRows.keys()])];
    if (!keys.length) {
      throw new Error('OLT не отдала таблицу оптики — проверь OID профиля и community');
    }

    const now = Date.now();
    const onts = keys.map((suffix) => {
      const rxDbm = opticalDbm(rxRows.get(suffix), profile.scale, SENSITIVITY.rx);
      const txDbm = opticalDbm(txRows.get(suffix), profile.scale, SENSITIVITY.tx);
      return {
        id: `${olt.id}:${suffix}`,
        serial: suffix,
        alias: `ONT ${suffix}`,
        oltId: olt.id,
        oltName: olt.name,
        oltVendor: olt.vendor,
        ponPort: suffix,
        ontId: suffix,
        technology: olt.technology,
        splitterRatio: 8,
        fiberKm: 0,
        splices: 0,
        connectors: 0,
        topologyKnown: false,
        rxDbm,
        txDbm,
        distanceM: null,
        statusHint: rxDbm === null ? 'offline' : undefined,
        uptimeSec: 0,
        lastSeen: now,
      };
    });

    const uptime = decodeNumber(uptimeVb);
    return {
      sysUpTimeSec: uptime === null ? null : Math.max(0, Math.round(uptime / 100)),
      onts,
    };
  } finally {
    closeSession(session);
  }
}

export const liveAdapter = {
  kind: 'snmp',
  probe: probeOlt,
  read: readOlt,
};
