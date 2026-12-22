import { loadConfig } from './config';
import { createDeps } from './deps';
import { buildServer } from './server';

const config = loadConfig();
const deps = await createDeps(config);
const app = await buildServer(deps);
app.log.info(`storage=${deps.store.kind} db=${deps.sql.kind} queue=${deps.queue.kind}`);

const shutdown = async () => { await app.close(); await deps.close(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: config.API_PORT, host: config.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1' });
