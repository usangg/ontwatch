import fs from 'node:fs';

/**
 * Tiny .env loader: no dependency, existing environment wins.
 */
export function loadEnv(file = '.env') {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (!key || process.env[key] !== undefined) continue;
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

export function readConfig(env = process.env) {
  const demo = env.DEMO === '1' || env.DEMO === 'true';
  const auth =
    env.ONTWATCH_PASSWORD && env.ONTWATCH_PASSWORD.length > 0
      ? { username: env.ONTWATCH_USER || 'admin', password: env.ONTWATCH_PASSWORD }
      : null;

  return {
    demo,
    host: env.HOST || '0.0.0.0',
    port: Number(env.PORT) || 8080,
    inventoryFile: env.INVENTORY_FILE || './data/inventory.json',
    pollingIntervalMs: Math.max(1000, Math.min(60_000, Number(env.POLL_INTERVAL_MS) || 5000)),
    historyPoints: Math.max(12, Math.min(600, Number(env.HISTORY_POINTS) || 72)),
    auth,
    ingestToken: env.INGEST_TOKEN || null,
  };
}
