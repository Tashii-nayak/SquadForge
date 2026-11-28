// Copies the bridge contract into both clients. Edit shared/bridge.ts only, then run this.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const banner = '// GENERATED COPY of shared/bridge.ts. Do not edit here: change the source and run `npm run sync:bridge`.\n';
const source = readFileSync(path.join(root, 'shared/bridge.ts'), 'utf8');
for (const target of ['web/src/lib/bridge.ts', 'mobile/src/bridge.ts']) {
  writeFileSync(path.join(root, target), banner + source);
  console.log(`synced ${target}`);
}
