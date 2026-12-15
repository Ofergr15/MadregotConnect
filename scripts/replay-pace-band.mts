// READ-ONLY. This script only ever SELECTs: it never inserts, updates, deletes, upserts or calls
// an RPC, and it writes nothing to the database. Its only output is stdout and one local JSON file.
//
// Pace band replay (owner 13.12, flag `pace_band_setting`): before the flag is switched on, grade
// last week's planned runs twice — with today's band (academy_settings tolerances.paceSec, ±10 by
// default) and with each runner's resolved band (trainee > pack > club > default 2 s/km) — and show
// per runner, per pack and in total how the scores and verdicts change.
//
// Grading is `summariesFromRows` (lib/plan-execution/resolve.ts), the same pure path
// GET /api/plan-execution grades with, on the same tables: athlete_activities,
// activity_plan_matches, weekly_plans, plus athletes / groups / academy_settings / pace_band_settings.
//
// Usage (Ofer runs it himself; needs .env.local with the service key):
//   npx tsx ./scripts/replay-pace-band.mts                         # last plan week (Sun..Sat)
//   npx tsx ./scripts/replay-pace-band.mts --from 2026-12-06 --to 2026-12-12
//   npx tsx ./scripts/replay-pace-band.mts --club 3                # simulate a club band of ±3
//   npx tsx ./scripts/replay-pace-band.mts --json /tmp/pace-band-replay.json
//   npx tsx ./scripts/replay-pace-band.mts --fixtures scripts/fixtures/pace-band-replay.fixture.json   # no DB at all
//
// The JSON (default ./pace-band-replay.json) is what the mockup's replay screen displays:
// open ~/.cache/madregot/mockups/f1-pace-band.html and drop the file on the replay section.

import { readFileSync, writeFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { DEFAULT_TOLERANCES } from '@/lib/academy/adherence';
import { normalizeSettings } from '@/lib/academy/settings';
import { COACH_ID } from '@/lib/constants';
import { ACTIVITY_SELECT, type ActivityRow, type StoredPlanMatch } from '@/lib/plan-execution/resolve';
import { PACE_BAND_TABLE } from '@/lib/pace-band/resolve';
import { replayPaceBand, replayTable, type ReplayInput } from '@/lib/pace-band/replay';
import { activityLocalDateStr, addDaysToDateStr, planWeekStartOf } from '@/lib/utils';
import { fetchAllRows } from '@/lib/supabase/paginate';

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const clubArg = arg('club');
const clubOverride = clubArg == null ? null : Number(clubArg);
if (clubOverride != null && !(Number.isInteger(clubOverride) && clubOverride >= 0 && clubOverride <= 30)) {
  console.error('--club must be a whole number 0..30');
  process.exit(1);
}
const jsonOut = arg('json') || './pace-band-replay.json';

async function fromDb(from: string, to: string): Promise<ReplayInput> {
  process.loadEnvFile('.env.local');
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });
  const must = <T,>(label: string, r: { data: T | null; error: { message: string } | null }): T => {
    if (r.error) throw new Error(`${label}: ${r.error.message}`);
    return (r.data ?? []) as T;
  };

  // SELECT 1: today's tolerances (what every run is graded with now).
  const settingsRes = await sb.from('academy_settings').select('settings').eq('coach_id', COACH_ID).maybeSingle();
  const today = settingsRes.error || !settingsRes.data ? DEFAULT_TOLERANCES : normalizeSettings(settingsRes.data.settings).tolerances;

  // SELECT 2-3: the club roster and the packs.
  const athletes = must('athletes', await sb.from('athletes').select('id, name, group_id').eq('coach_id', COACH_ID));
  const groups = must('groups', await sb.from('groups').select('id, name'));

  // SELECT 4: the window's runs (Israel-local days, padded by a day on each side, cut below), paged.
  const roster = new Set((athletes as Array<{ id: string }>).map((a) => a.id));
  const activities = (await fetchAllRows<ActivityRow>((lo, hi) => sb.from('athlete_activities')
    .select(ACTIVITY_SELECT)
    .gte('start_time', `${addDaysToDateStr(from, -1)}T00:00:00`)
    .lt('start_time', `${addDaysToDateStr(to, 2)}T00:00:00`)
    .order('id')
    .range(lo, hi) as unknown as PromiseLike<{ data: ActivityRow[] | null; error: { message: string } | null }>))
    .filter((a) => roster.has(a.athlete_id))
    .filter((a) => activityLocalDateStr(a.start_time) >= from && activityLocalDateStr(a.start_time) <= to);

  // SELECT 5: their stored plan matches, in chunks (URL length).
  const matches: StoredPlanMatch[] = [];
  const ids = activities.map((a) => a.id);
  for (let i = 0; i < ids.length; i += 200) {
    matches.push(...must<StoredPlanMatch[]>('activity_plan_matches', await sb.from('activity_plan_matches')
      .select('activity_id, weekly_plan_id, workout_key, group_number').in('activity_id', ids.slice(i, i + 200))));
  }

  // SELECT 6: the plans those matches point at.
  const planIds = [...new Set(matches.map((m) => m.weekly_plan_id))];
  const plans: Array<{ id: string; parsed_workouts: unknown }> = [];
  for (let i = 0; i < planIds.length; i += 200) {
    plans.push(...must<Array<{ id: string; parsed_workouts: unknown }>>('weekly_plans', await sb.from('weekly_plans')
      .select('id, parsed_workouts').in('id', planIds.slice(i, i + 200))));
  }

  // SELECT 7: the stored band layers. Before migration 416 the table is not there → no layers.
  const bandRes = await sb.from(PACE_BAND_TABLE).select('scope, scope_key, sec_per_km');
  const bandRows = bandRes.error ? [] : (bandRes.data ?? []);
  if (bandRes.error) console.error(`(${PACE_BAND_TABLE} not readable — ${bandRes.error.message}; every runner resolves to the club/default band)`);

  return {
    from, to, today, athletes: athletes as ReplayInput['athletes'], groups: groups as ReplayInput['groups'],
    activities, matches, plans, bandRows: bandRows as ReplayInput['bandRows'],
  };
}

const fixtures = arg('fixtures');
let input: ReplayInput;
if (fixtures) {
  input = JSON.parse(readFileSync(fixtures, 'utf8')) as ReplayInput;
} else {
  // Last plan week: the Sunday..Saturday before the current one (planWeekStartOf, Israel dates).
  const thisWeek = planWeekStartOf();
  const from = arg('from') || addDaysToDateStr(thisWeek, -7);
  const to = arg('to') || addDaysToDateStr(from, 6);
  input = await fromDb(from, to);
}
if (clubOverride != null) input.clubOverride = clubOverride;

const report = replayPaceBand(input);
console.log(replayTable(report));
writeFileSync(jsonOut, JSON.stringify({ generatedAt: new Date().toISOString(), clubOverride, ...report }, null, 2));
console.log(`\nJSON → ${jsonOut}`);
