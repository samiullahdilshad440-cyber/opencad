import { config } from './config';
import { buildServer } from './server';

const app = buildServer();
app.listen({ port: config.API_PORT, host: '0.0.0.0' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
