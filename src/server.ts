import { serve } from '@hono/node-server';
import { loadConfig } from './config';
import { createDb } from './db';
import { EvolutionClient } from './evolution/client';
import { createApp } from './http/app';
import { log } from './log';

const config = loadConfig();
const db = createDb(config.DATABASE_URL, 10);
const evo = new EvolutionClient(config.EVOLUTION_URL, config.EVOLUTION_API_KEY);
const app = createApp({ db, evo, config, now: () => new Date() });

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: '0.0.0.0' }, (info) => {
  log.info('servidor no ar', { port: info.port });
});

let closing = false;
function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  log.info('encerrando servidor', { signal });
  server.close(() => {
    void db.end({ timeout: 5 }).finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
