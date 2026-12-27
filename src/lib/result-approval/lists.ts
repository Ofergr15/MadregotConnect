import type { createServerClient } from '@/lib/supabase/server';
import { gateChampions } from '@/lib/champions/approval';
import { readResults } from '@/lib/champions/server';
import { CHAMP_DISTANCES, isMan, isWoman } from '@/lib/champions/table';
import { publicBenchmarkBests } from '@/lib/records/test2000';
import { readRoster } from '@/lib/records/server';
import { isOnTimeTable } from '@/lib/records/board';
import { israelToday } from '@/lib/utils';
import { sexOf } from './rule';

type Db = ReturnType<typeof createServerClient>;
type Standing = { athleteId: string; seconds: number; sex: 'm' | 'f' | null };

/**
 * "champions:<distance>" (all time) and "test2000:b2000" → each runner's public best, for "would be 4th" on the admin's list. Same
 * shape as publicLists there. Writes nothing. A table that was not read is absent, which is not an empty one.
 */
export async function rowLists(db: Db): Promise<Map<string, Standing[]>> {
  const out = new Map<string, Standing[]>();
  const [champions, tests, roster] = await Promise.all([
    readResults(db as never).then((read) => gateChampions(db as never, read, { readOnly: true })).catch(() => null),
    publicBenchmarkBests(db, { readOnly: true, orNull: true }), readRoster(db, israelToday()),
  ]);
  if (champions?.mode === 'on') for (const distance of CHAMP_DISTANCES) {
    const best = new Map<string, Standing>();
    for (const r of champions.rows) {
      if (r.distance !== distance || r.seconds >= (best.get(r.athleteId)?.seconds ?? Infinity)) continue;
      best.set(r.athleteId, { athleteId: r.athleteId, seconds: r.seconds, sex: isWoman(r.gender) ? 'f' : isMan(r.gender) ? 'm' : null });
    }
    out.set(`champions:${distance}`, [...best.values()].sort((a, b) => a.seconds - b.seconds));
  }
  const people = new Map(roster.filter(isOnTimeTable).map((p) => [p.id, p]));
  if (tests) out.set('test2000:b2000', tests.filter((t) => people.has(t.athleteId)).map((t) => ({ athleteId: t.athleteId, seconds: t.seconds, sex: sexOf(people.get(t.athleteId)?.gender) })).sort((a, b) => a.seconds - b.seconds));
  return out;
}
