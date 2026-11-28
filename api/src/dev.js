// Development-only tools. Mounted only when the API runs on the embedded database (never in production).
//
// The embedded database is a directory that one process owns. `npm run seed` therefore cannot
// write to it while the API is running; instead it asks the running API to reseed itself here.
// The request must carry a random token that only someone with access to this machine's files has.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { config } from './config.js';
import { forbidden } from './lib/errors.js';

export const devTokenPath = () => path.join(path.dirname(path.resolve(config.pgliteDir)), 'dev-token');

export function createDevTools() {
  if (config.env === 'production' || config.databaseUrl || config.pgliteDir === 'memory') return null;
  const token = randomBytes(24).toString('hex');
  mkdirSync(path.dirname(devTokenPath()), { recursive: true });
  writeFileSync(devTokenPath(), token, { mode: 0o600 });

  const router = Router();
  router.post('/reseed', async (req, res) => {
    const given = Buffer.from(String(req.headers['x-dev-token'] || ''));
    const expected = Buffer.from(token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw forbidden();
    const { seed } = await import('./db/seed.js');
    res.json(await seed());
  });
  return router;
}
