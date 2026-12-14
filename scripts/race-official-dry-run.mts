// Official results job — offline dry run (lib/race-live/official-results.ts). No network, no DB.
//
//   npx tsx ./scripts/race-official-dry-run.mts --file src/__tests__/fixtures/valencia-2025-buscar-row.html \
//       --runner "0001|Sample Runner|male" [--runner "77|Dana Cohen|female" …]
//
// --file is a RECORDED answer of the results search (POST …/maraton-buscar.php). Each --runner is
// "bib|name|gender" (gender optional). Prints, per runner, what the job WOULD write or why it would skip.
import { readFileSync } from 'node:fs';
import { formatClock } from '@/lib/race-live/core';
import { matchOfficialRow, parseResultsHtml } from '@/lib/race-live/official-results';

const args = process.argv.slice(2);
const all = (name: string) => args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]] : []));
const file = all('file')[0];
const runners = all('runner');
if (!file || !runners.length) {
  console.error('usage: --file <recorded.html> --runner "bib|name|gender" [--runner …]');
  process.exit(2);
}

const parsed = parseResultsHtml(readFileSync(file, 'utf8'));
if ('error' in parsed) {
  console.log(`page: ${parsed.error} — the job would stop the round and write nothing`);
  process.exit(1);
}
console.log(`page: ${parsed.rows.length} row(s): ${parsed.rows.map((r) => `#${r.bib} ${r.chipSec === null ? '—' : formatClock(r.chipSec)}`).join(', ')}`);
for (const spec of runners) {
  const [bib = '', name = '', gender = ''] = spec.split('|');
  const m = matchOfficialRow(parsed.rows, { athleteId: `dry-${bib}`, bib, name, gender: gender || null });
  console.log(m.ok
    ? `bib ${bib}: WOULD WRITE finish ${formatClock(m.chipSec)} (source manual = official chip time) + finisher card + 1 staff push`
    : `bib ${bib}: skip (${m.reason})`);
}
