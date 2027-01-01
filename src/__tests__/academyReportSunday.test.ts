import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cronAt, DAYS, kmOf, plannedWeek, seed, sum, turn, world } from './helpers/academy-report-club';

/** Card 103: with `academy_report_sunday_week` the weekly mail to the coaches counts km Sunday to Saturday. Made-up people only. */
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => world.db.client }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/academy/report', async (orig) => ({ ...(await orig<object>()), computeAcademyWeekAdherence: plannedWeek }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ report: { on: true, recipients: ['one@example.com', 'two@example.com'], day: world.day } }) }));
vi.mock('@/lib/academy/book-server', () => ({ allAcademyTraineeIds: async () => [] }));
vi.mock('@/lib/academy/load-server', () => ({ sweepActivityLoads: async () => ({ athletes: 0, priced: 0, pending: 0, timedOut: false }) }));
vi.mock('@/lib/email/transport', () => ({ activeTransport: () => ({ name: 'dev-log', send: async (m: { subject: string; html: string; to: string[] }) => { world.mails.push({ subject: m.subject, html: m.html, to: m.to }); return world.answer; } }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: { isSuperUser: true, isStaff: true, athleteId: null, role: 'admin' } }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), visibleTraineeIds: async () => null }));
const { GET } = await import('@/app/api/cron/academy-report/route');
const preview = await import('@/app/api/academy/weekly-report/preview/route');

const cron = (date: string, query = '') => cronAt(GET, date, query);
/** Runner A's km in a mail. */
const km = (m: { html: string }) => Number(/Runner A[\s\S]*?>(\d+\.\d)</.exec(m.html)![1]);
const BOTH = 'נספרו בשני הדוחות';
const log = (over: object) => world.db.tables.email_log.push({ template: 'academy_weekly_report', subject: world.mails[0]?.subject, status: 'sent', error_code: null, created_at: '2026-12-14T05:00:00Z', ...over } as never);

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { delete process.env.CRON_SECRET; vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); seed(); turn(true); });

it.each([
  [0, '2026-12-13'], [1, '2026-12-14'], [2, '2026-12-15'], [3, '2026-12-16'], [4, '2026-12-17'], [5, '2026-12-18'], [6, '2026-12-19'],
])('report day %i: the plan week 6.12-12.12, which is over, in the km and in the words', async (day, date) => {
  world.day = day;
  expect((await cron(date)).body).toMatchObject({ sent: true, weekStart: '2026-12-06', kmWeekStart: '2026-12-06' });
  expect(km(world.mails[0])).toBe(sum('2026-12-06', '2026-12-12'));
  expect(world.mails[0].subject).toContain('6.12–12.12');
  expect(world.mails[0].html).toContain('ק״מ = ריצות 6.12–12.12 (שבוע ראשון–שבת).');
  expect(world.mails[0].html).not.toContain(BOTH);
});

it('week after week: every day is in one mail', async () => {
  for (const d of ['2026-12-07', '2026-12-14', '2026-12-21']) await cron(d);
  expect(world.mails.map(km)).toEqual([sum(DAYS[0], DAYS[6]), sum(DAYS[7], DAYS[13]), sum(DAYS[14], DAYS[20])]);
  expect(world.mails.some((m) => m.html.includes(BOTH))).toBe(false);
});

it('the first mail after the switch: no day is left out, the one Sunday in both is named, and only that once', async () => {
  turn(false); await cron('2026-12-07');
  turn(true); await cron('2026-12-14'); await cron('2026-12-21');
  const [before, first, next] = world.mails;
  expect(km(before)).toBe(sum('2026-11-30', '2026-12-06'));
  expect(km(first)).toBe(sum('2026-12-06', '2026-12-12'));
  expect(km(before) + km(first) - kmOf('2026-12-06')).toBe(sum('2026-11-30', '2026-12-12'));
  expect(first.html).toContain('הריצות של יום ראשון 6.12 ' + BOTH);
  expect(before.html).not.toContain(BOTH);
  expect(next.html).not.toContain(BOTH);
});

describe('one mail for a week', () => {
  it('two runs of the cron, one after the other or together', async () => {
    await Promise.all([cron('2026-12-14'), cron('2026-12-14')]);
    expect((await cron('2026-12-14')).body).toMatchObject({ sent: false, reason: 'sent already' });
    world.day = 3;
    expect((await cron('2026-12-16')).body).toMatchObject({ sent: false, reason: 'sent already' });
    expect(world.mails).toHaveLength(1);
  });
  it('mailed before the switch, and the report day moved later in that week', async () => {
    turn(false); await cron('2026-12-14');
    turn(true); world.day = 3;
    expect((await cron('2026-12-16')).body).toMatchObject({ sent: false, reason: 'sent already' });
    expect((await cron('2026-12-16', '?weekStart=2026-12-06')).body).toMatchObject({ sent: false });
    expect(world.mails).toHaveLength(1);
  });
  it('refused for sure: it may go out later. No clear answer: it may not', async () => {
    world.answer = { ok: false, code: 'validation_error', reason: 'x' };
    expect((await cron('2026-12-14')).status).toBe(500);
    world.answer = { ok: false, code: 'outbound_timeout', reason: 'x' };
    expect((await cron('2026-12-14')).status).toBe(500);
    world.answer = { ok: true, id: 'm' };
    expect((await cron('2026-12-14')).body).toMatchObject({ sent: false, reason: 'sent already' });
    expect(world.mails).toHaveLength(2);
  });
  it('a mail with the same dates a year ago is not this one', async () => {
    log({ subject: '🎓 דוח אקדמיה שבועי · 6.12–12.12', created_at: '2025-12-15T05:00:00Z' });
    expect((await cron('2026-12-14')).body).toMatchObject({ sent: true });
  });
  it('the sent mails were not read: nothing is sent, and the run fails', async () => {
    vi.useRealTimers(); vi.useFakeTimers();
    world.broken = 'email_log';
    const answer = cron('2026-12-14');
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await answer).status).toBe(500);
    expect(world.mails).toEqual([]);
    vi.useRealTimers(); vi.useFakeTimers({ toFake: ['Date'] });
  });
});

it.each([[false], [true]])('the preview is the mail, after a mail from Monday too; switch on: %s', async (on) => {
  turn(false); await cron('2026-12-07');
  turn(on);
  vi.setSystemTime(new Date('2026-12-14T04:00:00Z'));
  const shown = await (await preview.GET(new Request('http://x/api/academy/weekly-report/preview'))).json();
  await cron('2026-12-14');
  expect(shown.html).toBe(world.mails[1].html);
  expect(shown.html.includes(BOTH)).toBe(on);
  expect(shown.rows[0].kmWeek).toBe(km(world.mails[1]));
  expect(world.db.tables.email_log).toHaveLength(2);
});
