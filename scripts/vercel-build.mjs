// Assembles Vercel's Build Output (https://vercel.com/docs/build-output-api):
// the web app as static files and, unless VITE_CLOUD=off, the API as one
// Node.js function that the site's /v1/* requests are rewritten to.
// Runs after `turbo run build` has built the web app and the API's packages.
import { build } from 'esbuild';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.vercel/output');
const withApi = process.env.VITE_CLOUD !== 'off';
// The function runs next to the database; Supabase project is in Singapore.
const region = process.env.API_REGION || 'sin1';

await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'static'), { recursive: true });
await cp(join(root, 'apps/web/dist'), join(out, 'static'), { recursive: true });

if (withApi) {
  const fn = join(out, 'functions/v1.func');
  await mkdir(fn, { recursive: true });
  await build({
    entryPoints: [join(root, 'apps/api/src/serverless.ts')],
    outfile: join(fn, 'index.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    // Only reached without DATABASE_URL (embedded Postgres) or with the native pg driver; never on Vercel.
    external: ['@electric-sql/pglite', 'pg-native'],
    define: { 'process.env.NODE_ENV': '"production"' },
    // Bundled CommonJS packages call require(); give the ES module one.
    banner: { js: "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);" },
    logLevel: 'warning',
  });
  await writeFile(join(fn, '.vc-config.json'), JSON.stringify({
    runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 60, regions: [region],
  }, null, 2));
}

const cache = (src, value) => ({ src, headers: { 'Cache-Control': value }, continue: true });
await writeFile(join(out, 'config.json'), JSON.stringify({
  version: 3,
  routes: [
    cache('^/sw\\.js$', 'no-cache'),
    cache('^/assets/(.*)$', 'public, max-age=31536000, immutable'),
    ...(withApi ? [
      { src: '^/(v1/.*|healthz)$', dest: '/v1?__p=/$1' },
    ] : []),
    { handle: 'filesystem' },
  ],
}, null, 2));

console.log(`Vercel output ready: site${withApi ? ` + API function (${region})` : ' only'}`);
