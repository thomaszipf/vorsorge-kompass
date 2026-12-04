// Entry point: migrations, catalog, optional demo seed, then listen on 0.0.0.0:PORT.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { ensureDemoUsers, readJson, seedDemo, upsertCatalog } from './catalog.js';
import { createPool, migrate } from './db.js';
import { todayIn } from './rules.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(here, '..');

const env = process.env;
const DATABASE_URL = env.DATABASE_URL ?? 'postgres://ohs:ohs@127.0.0.1:5432/ohs';
const PORT = Number(env.PORT ?? 8080);
const CATALOG_PATH = path.resolve(backendDir, env.CATALOG_PATH ?? '../catalog/occasions.json');
const SEED_PATH = path.resolve(backendDir, env.SEED_PATH ?? '../catalog/demo-seed.json');
const STATIC_DIR = path.resolve(backendDir, env.STATIC_DIR ?? '../frontend');

async function main() {
  const pool = createPool(DATABASE_URL);
  const app = buildApp({
    pool,
    appNow: env.APP_NOW || undefined,
    sessionSecret: env.SESSION_SECRET,
    staticDir: STATIC_DIR,
    logger: { level: env.LOG_LEVEL ?? 'info' },
  });
  if (!env.SESSION_SECRET) app.log.warn('SESSION_SECRET is not set; using a random secret (sessions end at restart)');

  const applied = await migrate(pool);
  app.log.info({ applied }, 'migrations done');

  if (fs.existsSync(CATALOG_PATH)) {
    const n = await upsertCatalog(pool, await readJson(CATALOG_PATH));
    app.log.info({ CATALOG_PATH, occasions: n }, 'catalog loaded');
  } else {
    app.log.warn({ CATALOG_PATH }, 'catalog file not found; occasions unchanged');
  }

  if (env.SEED_DEMO === 'true') {
    await ensureDemoUsers(pool);
    if (fs.existsSync(SEED_PATH)) {
      const n = await seedDemo(pool, await readJson(SEED_PATH), todayIn(env.APP_NOW || undefined));
      app.log.info({ SEED_PATH, employees: n }, n ? 'demo seed loaded' : 'demo seed skipped (employees exist)');
    } else {
      app.log.warn({ SEED_PATH }, 'demo seed file not found');
    }
  }

  const close = async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', close);
  process.on('SIGINT', close);

  await app.listen({ host: '0.0.0.0', port: PORT });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
