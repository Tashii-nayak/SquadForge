// Forward-only migrations: every .sql file in ./migrations runs once, in name order.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getDb, closeDb } from './index.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export async function migrate() {
  const database = await getDb();
  await database.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  );
  const { rows } = await database.query('SELECT name FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.name));
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const ran = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(path.join(dir, file), 'utf8');
    await database.exec(`BEGIN;\n${sql}\nINSERT INTO schema_migrations(name) VALUES ('${file}');\nCOMMIT;`);
    ran.push(file);
  }
  return ran;
}

// Run directly (`node src/db/...`)? Compared as URLs so it also works with Windows paths.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ran = await migrate();
  console.log(ran.length ? `Applied: ${ran.join(', ')}` : 'Database is up to date');
  await closeDb();
}
