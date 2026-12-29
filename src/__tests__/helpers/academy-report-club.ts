import { vi } from 'vitest';
import { createMemoryDb } from './memory-db';

/** The academy's weekly mail from the cron to the mail service, over a made-up club: two trainees, one run on every day of three weeks. */
export const world = {
  db: null as unknown as ReturnType<typeof createMemoryDb>,
  day: 1,
  /** A table whose reads fail. */
  broken: '',
  mails: [] as Array<{ subject: string; html: string; to: string[] }>,
  answer: { ok: true, id: 'm' } as { ok: true; id: string } | { ok: false; code: string; reason: string },
};

const anyColumn = { includes: () => true } as unknown as string[];
const TABLES = ['athlete_activities', 'email_log', 'scheduled_notifications', 'feature_enablements', 'athletes', 'app_settings'];

/** Runs of `a`: 1, 2, 4 … km, so a sum says which days are in it. From Sunday 29.11.2026. */
export const DAYS = Array.from({ length: 28 }, (_, i) => new Date(Date.UTC(2026, 10, 29 + i)).toISOString().slice(0, 10));
export const kmOf = (day: string) => 2 ** (DAYS.indexOf(day) % 14);
export const sum = (from: string, to: string) => DAYS.filter((d) => d >= from && d <= to).reduce((s, d) => s + kmOf(d), 0);

export function seed() {
  world.day = 1; world.broken = ''; world.mails = []; world.answer = { ok: true, id: 'm' };
  world.db = createMemoryDb({
    schema: Object.fromEntries(TABLES.map((t) => [t, anyColumn])), unique: { scheduled_notifications: [['id']] },
    fail: (q) => (q.table === world.broken && q.op === 'select' ? { code: '57014', message: 'timeout' } : null),
  });
  // Early and late in the day, on the runner's own clock.
  DAYS.forEach((d, i) => world.db.tables.athlete_activities.push({
    id: `r${i}`, athlete_id: 'a', distance: kmOf(d) * 1000, duration: 600, start_time: `${d}T${i % 2 ? '00:30' : '23:30'}:00+00:00`, activity_type: 'running',
  } as never));
}
export const turn = (on: boolean) => {
  world.db.tables.feature_enablements.length = 0;
  if (on) world.db.tables.feature_enablements.push({ feature: 'academy_report_sunday_week', scope_type: 'club', scope_id: '*', enabled: true } as never);
};

const trainee = (athleteId: string, name: string, plannedCount: number, completedCount: number) => ({
  athleteId, name, week: { plannedCount, completedCount, completionRate: plannedCount ? completedCount / plannedCount : 0, avgScore: 0.9, workouts: [] },
});
export const plannedWeek = async (o: { weekStart: string }) => ({
  weekStart: o.weekStart, weekEnd: new Date(Date.parse(`${o.weekStart}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10),
  athletes: [trainee('a', 'Runner A', 4, 3), trainee('b', 'Runner B', 3, 1)],
});

/** The cron as Vercel calls it, at 05:00 UTC of that date. */
export async function cronAt(GET: (r: Request) => Promise<Response>, date: string, query = '') {
  vi.setSystemTime(new Date(`${date}T05:00:00Z`));
  const res = await GET(new Request(`http://x/api/cron/academy-report${query}`));
  return { status: res.status, body: await res.json() };
}
