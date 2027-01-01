import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * lib/surveys.ts against a recording database: what a poll writes, who it asks, and how a week's
 * polls are counted. Who the evening nudge skips is in paceSurveyNudge, the basic day-before join
 * rules in pollsJoinAndReminders, the unified-sender equivalence in notifUnifiedLibSenders.
 */

type Result = { data?: unknown; error?: unknown };
interface Query { table: string; calls: Array<[string, ...unknown[]]> }

const h = vi.hoisted(() => ({ db: null as unknown, resolveAudience: vi.fn(), subscriptions: vi.fn(), push: vi.fn() }));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/notifications/legacy-transport', () => ({ legacyPush: { localized: h.push } }));
vi.mock('@/lib/push', () => ({ resolveAudience: h.resolveAudience, subscriptionsForAthletes: h.subscriptions }));

import {
  JOIN_FALLBACK_MS, cancelSurveyReminders, claimJoinedPolls, createAndSendSurvey, dayBeforePushSoon,
  hasMigration164, notifySurveyNonResponders, pollsOfWeek, scheduleSurveyReminders, surveyAudienceIds,
} from '@/lib/surveys';
import { COACH_ID } from '@/lib/constants';

/** Every chain is recorded; awaiting it answers `reply(query)`. */
function fakeDb(reply: (q: Query) => Result = () => ({})) {
  const queries: Query[] = [];
  const from = (table: string) => {
    const q: Query = { table, calls: [] };
    queries.push(q);
    const chain: object = new Proxy({}, {
      get: (_, method: string) => {
        if (method === 'then') return (ok: (v: Result) => unknown) => ok({ data: null, error: null, ...reply(q) });
        return (...args: unknown[]) => { q.calls.push([method, ...args]); return chain; };
      },
    });
    return chain;
  };
  return { db: { from } as never, queries };
}
const arg = (q: Query, method: string) => q.calls.find(([m]) => m === method)?.[1];
const NOW = new Date('2026-10-19T03:30:00Z');   // Monday 06:30 in Israel

beforeEach(() => {
  h.resolveAudience.mockReset().mockResolvedValue(['device-1', 'device-2']);
  h.subscriptions.mockReset().mockImplementation(async (ids: string[]) => ids.map((id) => `device-${id}`));
  h.push.mockReset().mockImplementation(async (subs: unknown[]) => ({ sent: subs.length }));
});

describe('createAndSendSurvey', () => {
  const base = { questionHe: ' מתי נוח? ', optionsHe: [' בוקר ', '', 'ערב'], audienceType: 'all' };

  /** Create one poll; the inserts echo back as the stored rows. */
  async function create(opts: Partial<Parameters<typeof createAndSendSurvey>[0]> = {}, errors: Record<string, unknown> = {}) {
    const { db, queries } = fakeDb((q) => ({
      data: { id: q.table === 'surveys' ? 's1' : 'n1', ...(arg(q, 'insert') as object | undefined) },
      error: errors[q.table] ?? null,
    }));
    h.db = db;
    const result = await createAndSendSurvey({ ...base, ...opts });
    return {
      result, queries,
      survey: arg(queries[0], 'insert') as Record<string, unknown>,
      notif: arg(queries[1], 'insert') as Record<string, unknown>,
    };
  }

  it('stores the trimmed poll, pushes it and marks its row sent', async () => {
    const { result, survey, notif, queries } = await create();
    expect(survey).toEqual({
      question_he: 'מתי נוח?', question_en: null, options_he: ['בוקר', 'ערב'], options_en: null,
      audience_type: 'all', audience_id: null, created_by: null,
    });
    expect(notif).toMatchObject({ kind: 'survey', survey_id: 's1', status: 'scheduled', schedule_type: 'now', url: '/dashboard/surveys/s1' });
    expect(result).toMatchObject({ survey: { id: 's1' }, sent: 2 });
    expect(arg(queries[2], 'update')).toMatchObject({ status: 'sent', sent_count: 2 });
    expect(queries[2].calls).toContainEqual(['eq', 'id', 'n1']);
  });

  it.each([
    ['some', { a1: 2 }, [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }], 2],
    ['nobody missed', { a1: 1, a2: 1 }, [{ id: 'a1' }, { id: 'a2' }], 0],
    ['nobody reached', {}, [{ id: 'a1' }, { id: 'a2' }], 2],
    ['the audience was not read', { a1: 1 }, null, undefined],
    ['the push did not say who', undefined, [{ id: 'a1' }], undefined],
  ])('counts the people not reached, not devices: %s', async (_name, byAthlete, people, notReached) => {
    h.push.mockResolvedValue({ sent: 2, byAthlete });
    const { db } = fakeDb((q) => (q.table === 'athletes' ? { data: people } : { data: { id: 's1', ...(arg(q, 'insert') as object | undefined) } }));
    h.db = db;
    const result = await createAndSendSurvey(base);
    expect(result.sent).toBe(2);
    expect(result.notReached).toBe(notReached);
    expect('notReached' in result).toBe(notReached !== undefined);
  });

  it('who it asked was not read: the poll is out, how many were not reached is not known, and that is logged', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.push.mockResolvedValue({ sent: 1, byAthlete: { a1: 1 } });
    const { db } = fakeDb((q) => (q.table === 'athletes' ? { error: { code: '57014', message: 'timeout' } } : { data: { id: 's1', ...(arg(q, 'insert') as object | undefined) } }));
    h.db = db;
    const result = await createAndSendSurvey(base);
    const said = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    expect(result).toMatchObject({ survey: { id: 's1' }, sent: 1 });
    expect(result).not.toHaveProperty('notReached');
    expect(said).toEqual([expect.stringContaining('could not be counted')]);
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it('a count that breaks does not fail a poll that is out', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.push.mockResolvedValue({ sent: 1, byAthlete: { a1: 1 } });
    const { db } = fakeDb((q) => {
      if (q.table === 'athletes') throw new Error('down');
      return { data: { id: 's1', ...(arg(q, 'insert') as object | undefined) } };
    });
    h.db = db;
    const result = await createAndSendSurvey(base);
    log.mockRestore();
    expect(result).toMatchObject({ survey: { id: 's1' }, sent: 1 });
    expect(result).not.toHaveProperty('notReached');
  });

  it('writes the close, multi-answer and hidden names when asked for', async () => {
    const closesAt = '2026-10-21T17:00:00.000Z';
    const { survey } = await create({ closesAt, multi: true, anonymous: true });
    expect(survey).toMatchObject({ closes_at: closesAt, multi_answer: true, anonymous: true });
  });

  it.each([
    ['group', 'g1'],
    ['athlete', 'a1'],
    ['academy', null],
    ['all', null],
  ])('audience %s keeps id %s on both rows', async (audienceType, stored) => {
    const { survey, notif } = await create({ audienceType, audienceId: stored ?? 'stray' });
    expect(survey.audience_id).toBe(stored);
    expect(notif.audience_id).toBe(stored);
    expect(h.resolveAudience).toHaveBeenCalledWith(audienceType, stored);
  });

  it('gives each reader their language, and Hebrew when there is no translation', async () => {
    await create({ questionEn: ' When? ' });
    const translated = h.push.mock.calls[0][1];
    expect(translated('en')).toMatchObject({ title: 'When?', body: 'Tap to answer the survey', tag: 'survey-s1', category: 'news' });
    expect(translated('he')).toMatchObject({ title: 'מתי נוח?', body: 'לחצו לענות על הסקר' });

    await create({ questionEn: '  ' });
    expect(h.push.mock.calls[1][1]('en').title).toBe('מתי נוח?');
  });

  it('keeps a full English option list', async () => {
    expect((await create({ optionsEn: [' Morning ', 'Evening', ''] })).survey.options_en).toEqual(['Morning', 'Evening']);
  });

  // Answers are saved by index and the page shows the English list in place of the Hebrew one.
  it.each([
    { optionsEn: ['Evening'] },
    { optionsEn: ['', 'Evening'] },
    { optionsEn: ['A', 'B', 'C'] },
    { optionsEn: ['', ''] },
    { optionsEn: [] },
  ])('drops an English list that does not match the Hebrew one: $optionsEn', async ({ optionsEn }) => {
    expect((await create({ optionsEn })).survey.options_en).toBeNull();
  });

  it('push: false is born silent and sends nothing, even with a push to join', async () => {
    const { result, notif, queries } = await create({ push: false, joinAt: '2026-10-19T05:00:00.000Z' });
    expect(notif).toMatchObject({ status: 'silent', sent_count: 0, schedule_type: 'now' });
    expect(result.sent).toBe(0);
    expect(result.joined).toBeUndefined();
    expect(h.push).not.toHaveBeenCalled();
    expect(queries).toHaveLength(2);
  });

  it('a club poll waits for the day-before push, with its own an hour after it', async () => {
    const { result, notif } = await create({ joinAt: '2026-10-19T05:00:00.000Z' });
    expect(notif).toMatchObject({ status: 'scheduled', schedule_type: 'once_at', next_run_at: '2026-10-19T06:00:00.000Z' });
    expect(result).toMatchObject({ sent: 0, joined: true });
    expect(h.push).not.toHaveBeenCalled();
  });

  it('a pack poll never joins: that push goes to everybody', async () => {
    const { result } = await create({ audienceType: 'group', audienceId: 'g1', joinAt: '2026-10-19T05:00:00.000Z' });
    expect(result.joined).toBeUndefined();
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it.each(['surveys', 'scheduled_notifications'])('throws when the %s insert fails, and pushes nothing', async (table) => {
    const error = { message: 'insert failed' };
    await expect(create({}, { [table]: error })).rejects.toBe(error);
    expect(h.push).not.toHaveBeenCalled();
  });
});

describe('notifySurveyNonResponders', () => {
  it('sends the given copy, linked to the poll, to whoever has not answered', async () => {
    h.db = fakeDb((q) => ({ data: q.table === 'survey_responses' ? [{ athlete_id: 'a1' }] : [{ id: 'a1' }, { id: 'a2' }] })).db;
    const sent = await notifySurveyNonResponders({
      surveyId: 's1', audienceType: 'all', tag: 't1', copy: (l) => ({ title: l, body: 'b' }),
    });
    expect(sent).toBe(1);
    const [subs, push] = h.push.mock.calls[0];
    expect(subs).toEqual(['device-a2']);
    expect(push('en')).toEqual({ title: 'en', body: 'b', url: '/dashboard/surveys/s1', tag: 't1', category: 'news' });
  });

  it('an empty audience sends nothing', async () => {
    h.db = fakeDb().db;
    expect(await notifySurveyNonResponders({ surveyId: 's1', audienceType: 'all', tag: 't', copy: () => ({ title: '', body: '' }) })).toBe(0);
    expect(h.push).not.toHaveBeenCalled();
  });
});

describe('surveyAudienceIds', () => {
  it('one athlete needs no read', async () => {
    const { db, queries } = fakeDb();
    expect(await surveyAudienceIds(db, 'athlete', 'a1')).toEqual(['a1']);
    expect(queries).toHaveLength(0);
  });

  it.each([
    { type: 'all', id: null, extra: [] },
    { type: 'group', id: 'g1', extra: [['eq', 'group_id', 'g1']] },
    { type: 'academy', id: null, extra: [['eq', 'is_academy', true]] },
  ])('$type: active club members, narrowed to the audience', async ({ type, id, extra }) => {
    const { db, queries } = fakeDb(() => ({ data: [{ id: 'a1' }, { id: 'a2' }] }));
    expect(await surveyAudienceIds(db, type, id)).toEqual(['a1', 'a2']);
    expect(queries[0].calls.filter(([m]) => m === 'eq')).toEqual([['eq', 'coach_id', COACH_ID], ['eq', 'status', 'active'], ...extra]);
    expect(arg(queries[0], 'or')).toMatch(/^role\.is\.null,role\.neq\./);
  });

  it('no rows is nobody', async () => {
    expect(await surveyAudienceIds(fakeDb().db, 'all')).toEqual([]);
  });
});

describe('poll reminders', () => {
  const survey = { id: 's1', question_he: 'מתי?', audience_type: 'group', audience_id: 'g1' };
  const at = '2026-10-20T17:00:00.000Z';
  const planned = [{ key: 'day', at }, { key: 'hour', at: '2026-10-21T16:00:00.000Z', skip: 'past' }] as unknown as Parameters<typeof scheduleSurveyReminders>[2];

  it('schedules the ones that will go, for the audience of the poll', async () => {
    const { db, queries } = fakeDb();
    expect(await scheduleSurveyReminders(db, survey, planned, 'coach@example.com')).toBe(1);
    expect(arg(queries[0], 'insert')).toEqual([expect.objectContaining({
      kind: 'survey_reminder', survey_id: 's1', audience_type: 'group', audience_id: 'g1', title_he: 'מתי?',
      schedule_type: 'once_at', scheduled_at: at, next_run_at: at, status: 'scheduled', created_by: 'coach@example.com',
    })]);
  });

  it('writes nothing when every reminder is skipped', async () => {
    const { db, queries } = fakeDb();
    expect(await scheduleSurveyReminders(db, survey, planned.slice(1), null)).toBe(0);
    expect(queries).toHaveLength(0);
  });

  it('a failed insert throws', async () => {
    const error = { message: 'nope' };
    await expect(scheduleSurveyReminders(fakeDb(() => ({ error })).db, survey, planned, null)).rejects.toBe(error);
  });

  it('cancel touches only the reminders of this poll still to come', async () => {
    const { db, queries } = fakeDb();
    await cancelSurveyReminders(db, 's1');
    expect(arg(queries[0], 'update')).toMatchObject({ status: 'cancelled' });
    expect(queries[0].calls.slice(1)).toEqual([['eq', 'survey_id', 's1'], ['in', 'kind', ['survey_reminder', 'survey_reminder_all', 'survey_reminder_answered']], ['eq', 'status', 'scheduled']]);
  });
});

describe('hasMigration164', () => {
  it('true with the column, false without it, and any other error throws', async () => {
    expect(await hasMigration164(fakeDb().db)).toBe(true);
    expect(await hasMigration164(fakeDb(() => ({ error: { code: '42703' } })).db)).toBe(false);
    const down = { code: '57014', message: 'timeout' };
    await expect(hasMigration164(fakeDb(() => ({ error: down })).db)).rejects.toBe(down);
  });
});

describe('dayBeforePushSoon', () => {
  /** app_settings by key; a missing key has no row. */
  const settings = (values: Record<string, unknown>) => fakeDb((q) => {
    const key = String(q.calls.find(([m]) => m === 'eq')?.[2]);
    return { data: key in values ? { value: values[key] } : null };
  }).db;

  it('uses the default days and hour when the config is missing or broken', async () => {
    expect(await dayBeforePushSoon(settings({}), NOW)).toBe('2026-10-19T05:00:00.000Z');
    expect(await dayBeforePushSoon(settings({ reminder_config: '{broken' }), NOW)).toBe('2026-10-19T05:00:00.000Z');
  });

  it('follows the hour moved for this week, stored as JSON text or as an object', async () => {
    const store = { '2026-10-18': { 'dayBefore:2': { hour: 9 } } };
    for (const value of [store, JSON.stringify(store)]) {
      expect(await dayBeforePushSoon(settings({ week_notif_overrides: value }), NOW)).toBe('2026-10-19T06:00:00.000Z');
    }
  });

  it('ignores a broken override store', async () => {
    expect(await dayBeforePushSoon(settings({ week_notif_overrides: '{broken' }), NOW)).toBe('2026-10-19T05:00:00.000Z');
  });

  it('exactly three hours ahead joins, a minute more does not', async () => {
    expect(await dayBeforePushSoon(settings({}), new Date('2026-10-19T02:00:00Z'))).toBe('2026-10-19T05:00:00.000Z');
    expect(await dayBeforePushSoon(settings({}), new Date('2026-10-19T01:59:00Z'))).toBeNull();
  });

  it('08:00 is Israel time in winter too', async () => {
    expect(await dayBeforePushSoon(settings({}), new Date('2026-12-21T04:30:00Z'))).toBe('2026-12-21T06:00:00.000Z');
  });

  it('a Sunday team day is announced on Saturday', async () => {
    const reminder_config = JSON.stringify({ teamDays: [0] });
    expect(await dayBeforePushSoon(settings({ reminder_config }), new Date('2026-10-17T03:30:00Z'))).toBe('2026-10-17T05:00:00.000Z');
  });
});

describe('claimJoinedPolls', () => {
  it('claims the waiting club polls and returns their questions', async () => {
    const { db, queries } = fakeDb(() => ({ data: [{ id: 'n1', title_he: 'מתי?' }] }));
    expect(await claimJoinedPolls(db, NOW)).toEqual([{ id: 'n1', question: 'מתי?' }]);
    expect(arg(queries[0], 'update')).toMatchObject({ status: 'sent', last_sent_at: NOW.toISOString() });
    expect(queries[0].calls).toEqual(expect.arrayContaining([
      ['eq', 'kind', 'survey'], ['eq', 'status', 'scheduled'], ['eq', 'audience_type', 'all'],
      ['gt', 'next_run_at', NOW.toISOString()],
      ['lte', 'next_run_at', new Date(NOW.getTime() + JOIN_FALLBACK_MS + 5 * 60_000).toISOString()],
    ]));
  });

  it('nothing waiting is an empty list', async () => {
    expect(await claimJoinedPolls(fakeDb().db, NOW)).toEqual([]);
  });
});

describe('pollsOfWeek', () => {
  const poll = (id: string, over: object = {}) => ({
    id, question_he: `q-${id}`, closes_at: null, created_at: '2026-10-19T06:00:00Z', created_by: 'coach@example.com',
    audience_type: 'all', audience_id: null, ...over,
  });
  const athletes = [
    { id: 'a1', group_id: 'g1', is_academy: true },
    { id: 'a2', group_id: 'g1', is_academy: false },
    { id: 'a3', group_id: null, is_academy: null },
  ];
  const week = (surveys: unknown[], responses: unknown[] = []) => {
    const tables: Record<string, unknown> = { surveys, survey_responses: responses, athletes };
    const { db, queries } = fakeDb((q) => ({ data: tables[q.table] }));
    return { queries, polls: pollsOfWeek(db, '2026-10-18', '2026-10-24', NOW) };
  };

  it('counts who was asked per audience', async () => {
    const polls = await week([
      poll('all'), poll('group', { audience_type: 'group', audience_id: 'g1' }),
      poll('academy', { audience_type: 'academy' }), poll('one', { audience_type: 'athlete', audience_id: 'a3' }),
    ]).polls;
    expect(polls.map((p) => [p.id, p.asked])).toEqual([['all', 3], ['group', 2], ['academy', 1], ['one', 1]]);
  });

  it('counts a person with several answers once, per poll', async () => {
    const polls = await week([poll('p1'), poll('p2')], [
      { survey_id: 'p1', athlete_id: 'a1' }, { survey_id: 'p1', athlete_id: 'a1' }, { survey_id: 'p1', athlete_id: 'a2' },
    ]).polls;
    expect(polls.map((p) => p.answered)).toEqual([2, 0]);
  });

  it('is open with no close or a later one, closed from the close itself', async () => {
    const polls = await week([
      poll('never'), poll('later', { closes_at: '2026-10-19T03:30:01Z' }), poll('now', { closes_at: NOW.toISOString() }),
    ]).polls;
    expect(polls.map((p) => p.open)).toEqual([true, true, false]);
    expect(polls[1]).toMatchObject({ question: 'q-later', closesAt: '2026-10-19T03:30:01Z' });
  });

  it('leaves out cron polls and old ones that never close, keeps an old one still closing', async () => {
    const old = { created_at: '2026-10-10T06:00:00Z' };
    const polls = await week([
      poll('cron', { created_by: 'cron' }), poll('forgotten', old), poll('long', { ...old, closes_at: '2026-10-22T17:00:00Z' }),
    ]).polls;
    expect(polls.map((p) => p.id)).toEqual(['long']);
  });

  it('an empty week reads neither answers nor members', async () => {
    const { polls, queries } = week([]);
    expect(await polls).toEqual([]);
    expect(queries.map((q) => q.table)).toEqual(['surveys']);
  });
});
