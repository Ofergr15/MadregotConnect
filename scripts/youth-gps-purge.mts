// One-off (owner 15.12): the GPS / location / route data ALREADY STORED for U21 youth athletes
// (athletes.is_youth OR role u21). Logic + tests: src/lib/youth/gps-purge.ts, src/__tests__/youthGpsPurge.test.ts.
//
// DRY RUN BY DEFAULT: it reads and prints counts per table / column / bucket, and changes nothing.
//   npx tsx ./scripts/youth-gps-purge.mts                 # dry run
//   npx tsx ./scripts/youth-gps-purge.mts --json          # dry run + the plan as JSON
//   npx tsx ./scripts/youth-gps-purge.mts --sql           # print the read-only SQL for the Supabase SQL editor
//   npx tsx ./scripts/youth-gps-purge.mts --execute [--backup-dir=DIR]
//       backup first (rows + GPX files to DIR), then a typed confirmation, then the purge.
// Needs .env.local (NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY) for whichever project you point it at.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { createClient } from '@supabase/supabase-js';
import { runYouthGpsPurgeCli, type YouthGpsBackup } from '@/lib/youth/gps-purge';

const argv = process.argv.slice(2);
let db = null as unknown as ReturnType<typeof createClient>;
if (!argv.includes('--sql')) {
  process.loadEnvFile('.env.local');
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) { console.error('Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local'); process.exit(1); }
  console.log(`project: ${new URL(url).host}`);
  db = createClient(url, key);
}

async function writeBackup(backup: YouthGpsBackup, dir: string): Promise<string> {
  const root = resolve(dir);
  await mkdir(join(root, 'gpx'), { recursive: true });
  const { gpx, ...rows } = backup;
  await writeFile(join(root, 'rows.json'), JSON.stringify(rows, null, 2));
  for (const f of gpx) {
    const file = join(root, 'gpx', f.bucket, f.path);
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, f.content);
  }
  return root;
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(question); } finally { rl.close(); }
}

process.exit(await runYouthGpsPurgeCli({ db, argv, log: (l) => console.log(l), ask, writeBackup }));
