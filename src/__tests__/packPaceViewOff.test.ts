import { expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { loadFeedPlanVerdicts } from '@/lib/feed/plan-verdicts';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb } from './helpers/memory-db';

/**
 * While `pack_pace_view` is off the feed's grading is what it was before the pack's card: the same answer and the same reads. This file runs as it is
 * on the commit before the card too (0c8b14d6b), where the answer below was taken from.
 */
type Row = Record<string, any>;
vi.hoisted(() => { process.env.TZ = 'UTC'; });
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const step = (type: string, m: number, pace: number) => ({ type, durationType: 'distance', durationValue: m, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace + 10 });
const lap = (m: number, pace: number) => ({ distance: m, duration: Math.round((m * pace) / 1000), averagePace: pace });

it('the feed grades a tempo, repeats and an easy run as before, by the same reads', async () => {
  const reads: string[] = [];
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => { reads.push(`${q.op} ${q.table}`); return null; } });
  ['2:30', '2:45', '3:00'].forEach((goal, i) => db.tables.groups.push({ id: id(901 + i), coach_id: COACH_ID, name: `Group ${i + 1}`, created_at: `2026-01-0${i + 1}T00:00:00Z`, pace_profile: { marathonGoal: `SUB ${goal}` } }));
  db.tables.athletes.push({ id: id(1), coach_id: COACH_ID, name: 'p1', group_id: id(901), status: 'active', approved: true, is_academy: false, birth_date: '1980-01-01', is_youth: false });
  db.tables.weekly_plans.push({ id: id(500), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-20', status: 'pushed', created_at: '2026-12-20T00:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts: [
    { dayOfWeek: 0, name: 'טמפו', distanceMinKm: 10, steps: [step('warmup', 2000, 350), step('active', 8000, 280)] },
    { dayOfWeek: 2, name: '6x1000', distanceMinKm: 9, steps: [step('warmup', 2000, 350), { type: 'repeat', durationType: 'distance', durationValue: 0, targetType: 'no_target', repeatCount: 6, repeatSteps: [step('interval', 1000, 220), { type: 'recovery', durationType: 'distance', durationValue: 200, targetType: 'no_target' }] }] },
    { dayOfWeek: 3, name: 'קלה', distanceMinKm: 8, steps: [step('active', 8000, 340)] },
  ] }) });
  const run = (n: number, date: string, laps: Row[]) => {
    const distance = laps.reduce((s, l) => s + l.distance, 0), duration = laps.reduce((s, l) => s + l.duration, 0);
    const r = { id: id(n), athlete_id: id(1), start_time: `${date}T06:00:00Z`, distance, duration, moving_duration: duration, average_pace: Math.round(duration / (distance / 1000)), activity_type: 'running', source: 'garmin', laps };
    db.tables.athlete_activities.push(r);
    return r;
  };
  const rows = [
    run(11, '2026-12-20', [lap(1000, 355), lap(1000, 355), ...Array.from({ length: 8 }, () => lap(1000, 304))]),
    run(12, '2026-12-22', [lap(2000, 355), ...[225, 225, 233, 245, 225, 225].flatMap((p) => [lap(1000, p), lap(200, 450)])]),
    run(13, '2026-12-23', Array.from({ length: 8 }, () => lap(1000, 345))),
  ];
  const got = await loadFeedPlanVerdicts(db.client as never, rows, { athleteId: id(1), isStaff: false });
  expect(Object.fromEntries(got)).toMatchInlineSnapshot(`
    {
      "00000000-0000-4000-9000-000000000011": {
        "activityId": "00000000-0000-4000-9000-000000000011",
        "blockPaceSec": 304,
        "direction": "too_slow",
        "laneSource": "assigned",
        "mainBlock": {
          "plannedKm": 8,
          "ranKm": 8,
        },
        "matchedLane": 1,
        "plannedKm": 10,
        "plannedType": "tempo",
        "reps": null,
        "score": 96,
        "status": "graded",
        "targetPaceSec": 285,
        "workoutName": "טמפו",
      },
      "00000000-0000-4000-9000-000000000012": {
        "activityId": "00000000-0000-4000-9000-000000000012",
        "blockPaceSec": 230,
        "direction": "too_slow",
        "laneSource": "assigned",
        "mainBlock": null,
        "matchedLane": 1,
        "plannedKm": 9,
        "plannedType": "intervals",
        "reps": {
          "inBand": 5,
          "total": 6,
        },
        "score": 98,
        "status": "graded",
        "targetPaceSec": 225,
        "workoutName": "6x1000",
      },
      "00000000-0000-4000-9000-000000000013": {
        "activityId": "00000000-0000-4000-9000-000000000013",
        "blockPaceSec": 345,
        "direction": "on_target",
        "laneSource": "assigned",
        "mainBlock": null,
        "matchedLane": 1,
        "plannedKm": 8,
        "plannedType": "easy",
        "reps": null,
        "score": 100,
        "status": "graded",
        "targetPaceSec": 345,
        "workoutName": "קלה",
      },
    }
  `);
  expect(reads).toMatchInlineSnapshot(`
    [
      "select athlete_pack_history",
      "select athletes",
      "select athletes",
      "select groups",
      "select academy_settings",
      "select feature_enablements",
      "select athlete_activities",
      "select activity_plan_matches",
      "select feature_enablements",
      "select feature_enablements",
      "select feature_enablements",
      "select athletes",
      "select pack_attendance",
      "select groups",
      "select weekly_plans",
      "select weekly_plans",
    ]
  `);
});
