// Database access. One interface (`query`, `transaction`) over two drivers:
//   - node-postgres pool when DATABASE_URL is set (production)
//   - embedded PGlite otherwise (local development and tests, nothing to install)
// Repositories only ever see `{ query(text, params) }`, so they do not know which one is running.
import { mkdirSync } from 'node:fs';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';

let driver;

async function createDriver() {
  if (config.databaseUrl) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 10,
      ssl: /localhost|127\.0\.0\.1/.test(config.databaseUrl) ? false : { rejectUnauthorized: false },
    });
    // An idle connection dropped by the database (restart, idle timeout) emits 'error' on the pool.
    // Without a listener Node would treat it as fatal and exit; the pool replaces the client itself.
    pool.on('error', (err) => logger.error('db_idle_client_error', { error: err.message }));
    return {
      kind: 'postgres',
      query: (text, params) => pool.query(text, params),
      async transaction(fn) {
        const client = await pool.connect();
        let broken = false;
        try {
          await client.query('BEGIN');
          const result = await fn({ query: (text, params) => client.query(text, params) });
          await client.query('COMMIT');
          return result;
        } catch (err) {
          // If the rollback itself fails the connection is broken: discard it, keep the real error.
          await client.query('ROLLBACK').catch(() => { broken = true; });
          throw err;
        } finally {
          client.release(broken);
        }
      },
      exec: (sql) => pool.query(sql),
      close: () => pool.end(),
    };
  }

  const { PGlite } = await import('@electric-sql/pglite');
  const inMemory = config.pgliteDir === 'memory';
  if (!inMemory) mkdirSync(config.pgliteDir, { recursive: true });
  const lite = new PGlite(inMemory ? undefined : config.pgliteDir);
  await lite.waitReady;
  return {
    kind: 'pglite',
    query: (text, params) => lite.query(text, params),
    transaction: (fn) => lite.transaction((tx) => fn({ query: (text, params) => tx.query(text, params) })),
    exec: (sql) => lite.exec(sql),
    close: () => lite.close(),
  };
}

export async function getDb() {
  if (!driver) driver = createDriver();
  return driver;
}

/** Default executor used by repositories outside a transaction. */
export const db = {
  async query(text, params) {
    return (await getDb()).query(text, params);
  },
};

/**
 * Run `fn` in one database transaction. `fn` receives `{ query, afterCommit }`.
 * Hooks registered with `afterCommit` run only once the transaction has committed, which is how
 * side effects that cannot be rolled back (live events, push) are kept out of failed writes.
 */
export async function transaction(fn) {
  const hooks = [];
  const database = await getDb();
  const result = await database.transaction((tx) => fn({ query: tx.query, afterCommit: (hook) => hooks.push(hook) }));
  for (const hook of hooks) {
    try {
      await hook();
    } catch (err) {
      logger.warn('after_commit_hook_failed', { error: err.message });
    }
  }
  return result;
}

export async function closeDb() {
  if (driver) await (await driver).close();
  driver = undefined;
}
