import path from 'node:path';
import { loadEnv, readConfig } from './config.js';
import { Store } from './store.js';
import { Poller } from './poller.js';
import { createApp } from './app.js';
import { liveAdapter } from './snmp.js';
import { createDemoAdapter, demoOltConfigs } from './demo.js';

loadEnv();
const config = readConfig();

const store = new Store(config.demo ? null : path.resolve(config.inventoryFile), {
  seed: config.demo ? demoOltConfigs() : undefined,
});
const adapter = config.demo
  ? createDemoAdapter()
  : liveAdapter;
const poller = new Poller(store, { adapter, historyPoints: config.historyPoints });

poller.start();

const app = createApp({
  store,
  poller,
  adapter,
  demo: config.demo,
  auth: config.auth,
});

const server = app.listen(config.port, config.host, () => {
  const where = `http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`;
  console.log(`ontwatch ${config.demo ? '[DEMO]' : ''} → ${where}`);
});

function shutdown(signal) {
  console.log(`ontwatch: ${signal}, останавливаюсь`);
  poller.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 4000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
