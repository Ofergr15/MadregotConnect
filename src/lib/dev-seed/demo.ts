/**
 * Task 234 — the last pieces of a FULL demo club for screenshots: weekly plans, RSVPs, a poll
 * and shoes. Together with club.ts (runners, runs → feed), extras.ts (races, weekly km, academy,
 * chat) and race-live.ts (a marathon in progress), `npm run seed:demo` fills every main screen.
 *
 * Pure and deterministic like the other seed modules: fixed ids from seedId(), no network, no
 * clock (the caller passes the anchor date). Shapes follow schema.sql (weekly_plans) + 019
 * (athlete_id), 029 (workout_attendance), 068 (surveys) and 075 (shoes).
 *
 * Deliberately NOT seeded: scheduled_notifications and push_subscriptions. The dev cron would
 * pick a scheduled row up and send it; a demo seed must never cause a send.
 */
import { COACH_ID } from '@/lib/constants';
import { seedId, SEED_GROUPS, type SeedClub } from '@/lib/dev-seed/club';

type Row = Record<string, unknown>;

export interface SeedDemo {
  weekly_plans: Row[];
  workout_attendance: Row[];
  surveys: Row[];
  survey_responses: Row[];
  shoes: Row[];
}

/** Parents before children. */
export const SEED_DEMO_TABLES = ['weekly_plans', 'workout_attendance', 'surveys', 'survey_responses', 'shoes'] as const;

export const SEED_DEMO_CONFLICT: Record<(typeof SEED_DEMO_TABLES)[number], string> = {
  weekly_plans: 'id',
  workout_attendance: 'athlete_id,week_start_date,day_of_week',
  surveys: 'id',
  survey_responses: 'survey_id,athlete_id',
  shoes: 'id',
};

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Plan week = Sunday (CLAUDE.md "Week starts — TWO anchors"). */
export function seedPlanWeekStart(anchor: string): string {
  const day = new Date(`${anchor}T12:00:00Z`).getUTCDay();
  return addDays(anchor, -day);
}

/** The club's usual week: Sunday intervals, Tuesday tempo, Thursday easy, Friday long. */
function clubWeek(long: number) {
  return [
    { dayOfWeek: 0, name: 'אינטרוולים', workoutName: '8 × 400', distanceMinKm: 9, distanceMaxKm: 10, steps: [] },
    { dayOfWeek: 2, name: 'טמפו', workoutName: 'Tempo 3 × 2 km', distanceMinKm: 11, distanceMaxKm: 12, steps: [] },
    { dayOfWeek: 4, name: 'קל', workoutName: 'Easy 8 km', distanceMinKm: 8, distanceMaxKm: 8, steps: [] },
    { dayOfWeek: 5, name: 'ארוכה', workoutName: `Long run ${long} km`, distanceMinKm: long, distanceMaxKm: long, steps: [] },
  ];
}

export function buildSeedDemo(club: SeedClub, opts: { anchor: string }): SeedDemo {
  const runners = club.athletes.filter((a) => a.group_id);
  const thisWeek = seedPlanWeekStart(opts.anchor);

  // Last week and this week sent to the watches; next week still a draft the coach can review.
  const weekly_plans: Row[] = [-7, 0, 7].map((offset, i) => {
    const week = addDays(thisWeek, offset);
    return {
      id: seedId(`plan:${offset}`),
      coach_id: COACH_ID,
      athlete_id: null,
      week_start_date: week,
      original_input: `Seed plan for the week of ${week}`,
      parsed_workouts: { workouts: clubWeek(16 + i * 2) },
      status: offset < 7 ? 'pushed' : 'draft',
      created_at: `${addDays(week, -2)}T18:00:00Z`,
    };
  });

  // Tuesday's session this week: two thirds coming, a few not, the rest haven't answered.
  const workout_attendance: Row[] = runners.flatMap((a, i) => {
    if (i % 6 === 5) return [];
    const group = SEED_GROUPS[i % SEED_GROUPS.length];
    return [{
      athlete_id: a.id, week_start_date: thisWeek, day_of_week: 2,
      attending: i % 6 !== 4, group_label: i % 6 !== 4 ? group.name : null,
      created_at: `${addDays(thisWeek, 1)}T19:00:00Z`, updated_at: `${addDays(thisWeek, 1)}T19:00:00Z`,
    }];
  });

  const surveyId = seedId('survey:end-of-year');
  const surveys: Row[] = [{
    id: surveyId,
    question_he: 'לאן נוסעים למרתון הבא?',
    question_en: 'Where do we travel for the next marathon?',
    options_he: ['ולנסיה', 'ברלין', 'אתונה'],
    options_en: ['Valencia', 'Berlin', 'Athens'],
    audience_type: 'all',
    audience_id: null,
    created_by: 'seed',
    created_at: `${addDays(opts.anchor, -3)}T09:00:00Z`,
    closes_at: `${addDays(opts.anchor, 7)}T21:00:00Z`,
  }];
  const survey_responses: Row[] = runners.slice(0, 15).map((a, i) => ({
    id: seedId(`survey:end-of-year:${i}`), survey_id: surveyId, athlete_id: a.id,
    option_index: i % 5 === 0 ? 2 : i % 2, created_at: `${addDays(opts.anchor, -2)}T10:00:00Z`,
  }));

  // One pair each for ten runners, one of them retired. Runs are not linked to a shoe
  // (athlete_activities.shoe_id stays null), so every pair shows 0 km.
  const shoes: Row[] = runners.slice(0, 10).map((a, i) => ({
    id: seedId(`shoe:${i}`), athlete_id: a.id,
    name: ['Nike Pegasus 41', 'Asics Novablast 5', 'Hoka Clifton 10', 'Saucony Endorphin Speed 4', 'Adidas Adios Pro 4'][i % 5],
    distance_limit_km: 700, alert_before_km: 50, retired: i === 9,
    created_at: `${addDays(opts.anchor, -90)}T08:00:00Z`,
  }));

  return { weekly_plans, workout_attendance, surveys, survey_responses, shoes };
}
