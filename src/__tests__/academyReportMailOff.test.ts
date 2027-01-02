import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { cronAt, plannedWeek, seed, world } from './helpers/academy-report-club';

/**
 * `academy_report_sunday_week` off: the weekly mail to the coaches, letter for letter. The snapshot was WRITTEN BY the code before
 * the switch (43225cafe), by running this file there. Never refresh it from a branch that touches the mail. Made-up people only.
 * 01.01.2027: the logo cell alone was changed in it (centred, as in every mail); the words and the numbers are as they were.
 */
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => world.db.client }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/academy/report', async (orig) => ({ ...(await orig<object>()), computeAcademyWeekAdherence: plannedWeek }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ report: { on: true, recipients: ['one@example.com', 'two@example.com'], day: world.day } }) }));
vi.mock('@/lib/academy/book-server', () => ({ allAcademyTraineeIds: async () => [] }));
vi.mock('@/lib/academy/load-server', () => ({ sweepActivityLoads: async () => ({ athletes: 0, priced: 0, pending: 0, timedOut: false }) }));
vi.mock('@/lib/email/transport', () => ({ activeTransport: () => ({ name: 'dev-log', send: async (m: { subject: string; html: string; to: string[] }) => { world.mails.push({ subject: m.subject, html: m.html, to: m.to }); return world.answer; } }) }));
const { GET } = await import('@/app/api/cron/academy-report/route');

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { delete process.env.CRON_SECRET; seed(); });

it.each([[1, '2026-12-14'], [3, '2026-12-16'], [0, '2026-12-20']])('report day %i: the same mail', async (day, date) => {
  world.day = day;
  expect((await cronAt(GET, date)).body).toMatchSnapshot();
  expect(world.mails).toHaveLength(1);
  expect(world.mails[0]).toMatchSnapshot();
  expect(world.db.tables.scheduled_notifications).toEqual([]);
});
