import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dev, fakeDb, newHarnessState, offThenOn } from './helpers/notifSenderHarness';

/**
 * notif_unified_senders (d0112), the library senders: day-session (publish + late), race-live milestones,
 * surveys (the poll push + the non-responder reminder), academy test reminders. Per sender:
 *   - flag OFF → the transport calls the pre-d0112 code made (args written out from that code);
 *   - flag ON  → exactly one sendNotification call, with the sender's kind / recipients / options;
 *   - equivalence: the transport calls under ON equal the ones under OFF, for the same input.
 */

const h = vi.hoisted(() => ({ ...({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>), db: {} as Record<string, unknown> }));
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => h.flag }));
vi.mock('@/lib/notifications/send', async (orig) => {
  const m = await orig<typeof import('@/lib/notifications/send')>();
  return { ...m, sendNotification: vi.fn(m.sendNotification) };
});
vi.mock('@/lib/supabase/server', async () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));

import { sendNotification } from '@/lib/notifications/send';
import { sendDaySessionPush, sendLatePush } from '@/lib/day-session/server';
import { sendMilestonePush } from '@/lib/race-live/server';
import { createAndSendSurvey, notifySurveyNonResponders } from '@/lib/surveys';
import { dispatchDueTestReminders } from '@/lib/academy/testReminders-server';
import type { DaySession } from '@/lib/day-session/model';

const sn = vi.mocked(sendNotification);
const setDb = (fixtures: Record<string, unknown> = {}) => { (globalThis as { __db?: unknown }).__db = fakeDb(fixtures); return (globalThis as { __db?: unknown }).__db; };

beforeEach(() => {
  Object.assign(h, newHarnessState());
  sn.mockClear();
  setDb();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

/** sendNotification calls, only when the flag was on (the off run must make none). A fresh DB per pass. */
async function run(scenario: () => Promise<unknown>, fixtures: Record<string, unknown> = {}) {
  sn.mockClear();
  const { off, on } = await offThenOn(h, async () => {
    setDb(fixtures);
    const before = sn.mock.calls.length;
    await scenario();
    if (!h.flag) expect(sn.mock.calls.length, 'flag off must not call sendNotification').toBe(before);
  });
  expect(sn).toHaveBeenCalledTimes(1);
  return { off, on, call: sn.mock.calls[0] };
}

const session = { id: 'ds1', date: '2026-12-02', startTime: '06:00', place: 'Park', title: 'T', quickText: '', steps: [], nutrition: [] } as unknown as DaySession;

describe('day-session publish (sendDaySessionPush)', () => {
  it('OFF: push to the devices, then an inbox row per recipient with the real counts; ON: same calls via sendNotification', async () => {
    const { off, on, call } = await run(() => sendDaySessionPush(session, ['a1', 'b1-en'], new Date('2026-12-01T10:00:00Z')));
    expect(off[0]).toEqual(['subscriptionsForAthletes', ['a1', 'b1-en']]);
    const [, subs, he, en] = off[1] as [string, unknown, Record<string, unknown>, Record<string, unknown>];
    expect(off[1]).toEqual(['sendPushLocalized', subs, he, en]);
    expect(subs).toEqual([dev('a1'), dev('b1-en')]);
    expect(he).toMatchObject({ url: '/feed', tag: 'day-session:2026-12-02', category: 'program' });
    expect(he).not.toHaveProperty('kind');
    expect(off[2]).toEqual(['persistNotifications', [
      expect.objectContaining({ athleteId: 'a1', kind: 'day_session', url: '/feed', title: he.title }),
      expect.objectContaining({ athleteId: 'b1-en', kind: 'day_session', url: '/feed', title: en.title }),
    ], { a1: 1, 'b1-en': 1 }]);
    expect(off).toHaveLength(3);
    expect(call).toEqual(['day_session', { devices: [dev('a1'), dev('b1-en')] }, expect.objectContaining({ push: expect.any(Function), skipEmptyPush: true, inbox: { rows: expect.any(Function) } })]);
    expect(on).toEqual(off);
  });

  it('no devices: no push at all, the inbox rows still written with {} — both paths', async () => {
    h.noDevice = new Set(['a1']);
    const { off, on } = await run(() => sendDaySessionPush(session, ['a1']));
    expect(off.map((c) => (c as unknown[])[0])).toEqual(['subscriptionsForAthletes', 'persistNotifications']);
    expect((off[1] as unknown[])[2]).toEqual({});
    expect(on).toEqual(off);
  });
});

describe('day-session late notice (sendLatePush)', () => {
  it('OFF: workouts push with the date tag + day_session_late rows; ON: equal', async () => {
    const late = { minutes: 10, note: null, at: '2026-12-02T05:00:00Z' };
    const { off, on, call } = await run(() => sendLatePush(session, late, ['a1']));
    expect(off[1]).toEqual(['sendPushLocalized', [dev('a1')],
      { title: 'איחור של 10 דק׳ באימון היום', body: 'האימון היום מתחיל 10 דקות מאוחר יותר (במקום 06:00).', url: '/feed', tag: 'day-session-late:2026-12-02', category: 'workouts' },
      { title: 'Coach is running 10 min late', body: "Today's session starts 10 minutes later (start 06:00).", url: '/feed', tag: 'day-session-late:2026-12-02', category: 'workouts' }]);
    expect(off[2]).toEqual(['persistNotifications', [{ athleteId: 'a1', kind: 'day_session_late', title: 'איחור של 10 דק׳ באימון היום', body: 'האימון היום מתחיל 10 דקות מאוחר יותר (במקום 06:00).', url: '/feed' }], { a1: 1 }]);
    expect(call?.[0]).toBe('day_session_late');
    expect(on).toEqual(off);
  });
});

describe('race-live milestone (sendMilestonePush)', () => {
  it('OFF: events push with kind race_live + Hebrew inbox rows from the runner; ON: equal', async () => {
    const db = fakeDb({ athletes: [{ name: 'Dana' }] });
    const p = { eventId: 'ev1', athleteId: 'r1', milestone: 'half' as const, elapsedSec: 3600, predictedSec: 7300, to: ['f1', 'f2'] };
    let total = 0;
    const { off, on, call } = await run(async () => { total = await sendMilestonePush(db as never, p); });
    expect(total).toBe(2);
    const [, subs, he] = off[1] as [string, unknown, Record<string, unknown>];
    expect(subs).toEqual([dev('f1'), dev('f2')]);
    expect(he).toMatchObject({ kind: 'race_live', category: 'events', url: '/events/ev1/live?runner=r1', tag: 'race-ev1-r1-half' });
    expect(off[2]).toEqual(['persistNotifications', [
      { athleteId: 'f1', kind: 'race_live', actorAthleteId: 'r1', title: he.title, body: he.body, url: '/events/ev1/live?runner=r1' },
      { athleteId: 'f2', kind: 'race_live', actorAthleteId: 'r1', title: he.title, body: he.body, url: '/events/ev1/live?runner=r1' },
    ], { f1: 1, f2: 1 }]);
    expect(call?.slice(0, 2)).toEqual(['race_live', { devices: [dev('f1'), dev('f2')] }]);
    expect(on).toEqual(off);
  });
});

describe('surveys', () => {
  it('createAndSendSurvey: OFF resolves the row audience and pushes news; ON sends the same through { audience }', async () => {
    h.audience['group:g1'] = ['a1', 'b1'];
    const { off, on, call } = await run(() => createAndSendSurvey({ questionHe: 'מי בא?', optionsHe: ['כן', 'לא'], audienceType: 'group', audienceId: 'g1' }));
    expect(off[0]).toEqual(['resolveAudience', 'group', 'g1']);
    expect(off[1]).toEqual(['sendPushLocalized', [dev('a1'), dev('b1')],
      expect.objectContaining({ title: 'מי בא?', body: 'לחצו לענות על הסקר', category: 'news' }),
      expect.objectContaining({ title: 'מי בא?', category: 'news' })]);
    expect(call?.slice(0, 2)).toEqual(['survey', { audience: 'group', id: 'g1' }]);
    expect(on).toEqual(off);
  });

  it('notifySurveyNonResponders: only the non-responders, news category, the given tag; ON equal', async () => {
    const { off, on, call } = await run(
      () => notifySurveyNonResponders({ surveyId: 's1', audienceType: 'all', copy: () => ({ title: 'T', body: 'B' }), tag: 'survey-reminder-9' }),
      { survey_responses: [{ athlete_id: 'a1' }], athletes: [{ id: 'a1' }, { id: 'b1' }] },
    );
    expect(off).toEqual([
      ['subscriptionsForAthletes', ['b1']],
      ['sendPushLocalized', [dev('b1')], { title: 'T', body: 'B', url: '/dashboard/surveys/s1', tag: 'survey-reminder-9', category: 'news' }, { title: 'T', body: 'B', url: '/dashboard/surveys/s1', tag: 'survey-reminder-9', category: 'news' }],
    ]);
    expect(call?.slice(0, 2)).toEqual(['survey_reminder', { devices: [dev('b1')] }]);
    expect(on).toEqual(off);
  });
});

describe('academy test reminders (dispatchDueTestReminders)', () => {
  it("OFF: the row's audience, workouts category, notif-<id> tag; ON: same via { audience } with the row's kind", async () => {
    h.audience['athlete:t1'] = ['t1'];
    const db = fakeDb({
      scheduled_notifications: [{ id: 'n1', kind: 'academy_test_before', title_he: 'מחר מבחן', body_he: 'ב-6', title_en: null, body_en: null, url: '/academy', audience_type: 'athlete', audience_id: 't1', sent_count: 0 }],
      academy_test_invitations: [{ id: 'i1', status: 'confirmed', test_id: null }],
    });
    const { off, on, call } = await run(() => dispatchDueTestReminders(db as never, '2026-12-01T10:00:00Z'));
    expect(off[0]).toEqual(['resolveAudience', 'athlete', 't1']);
    expect(off[1]).toEqual(['sendPushLocalized', [dev('t1')],
      expect.objectContaining({ title: 'מחר מבחן', body: 'ב-6', tag: 'notif-n1', category: 'workouts' }),
      expect.objectContaining({ title: 'מחר מבחן', tag: 'notif-n1', category: 'workouts' })]);
    expect(call?.slice(0, 2)).toEqual(['academy_test_before', { audience: 'athlete', id: 't1' }]);
    expect(on).toEqual(off);
  });
});
