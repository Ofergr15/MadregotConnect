import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { checkWords, DEFAULT_WORDS, WORD_LIMITS } from '@/lib/feedback/question-text';
import { postWorkoutPromptCopy } from '@/lib/notifications/copy';
import { israelToday } from '@/lib/utils';

/** Item 162: the coach's words for the question after a run. A memory database; nobody is sent anything. */
let db: ReturnType<typeof createMemoryDb>;
let down = false;
let peopleDown = false;
let caller: Record<string, unknown>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
const { GET, PUT } = await import('@/app/api/feedback-question/route');
const { customQuestion, QUESTION_KEY } = await import('@/lib/feedback/question-store');

const RUNNER = { athleteId: 'r', isSuperUser: false, isStaff: false, role: 'runner', roles: ['runner'] };
const COACH = { athleteId: 'c', isSuperUser: false, isStaff: true, role: 'coach', roles: ['coach'] };
const get = async (query = '') => { const r = await GET(new Request(`http://x/api/feedback-question${query}`)); return { status: r.status, body: await r.json() }; };
const put = async (body: unknown) => { const r = await PUT(new Request('http://x/api/feedback-question', { method: 'PUT', body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
/** The birth date of whoever turns 21 in `days` days. */
const turns21 = (days: number) => { const d = israelToday(new Date(Date.now() + days * 86_400_000)); return `${Number(d.slice(0, 4)) - 21}${d.slice(4)}`; };
const mine = { ...DEFAULT_WORDS, question: 'איך הרגיש האימון?' };

beforeEach(() => {
  down = false; peopleDown = false; caller = COACH;
  db = createMemoryDb({ schema: { app_settings: ['key', 'value', 'updated_at'], athletes: ['id', 'name', 'is_youth', 'birth_date'] }, unique: { app_settings: [['key']] }, fail: (q) => ((down && q.table === 'app_settings') || (peopleDown && q.table === 'athletes') ? { code: '57014', message: 'timeout' } : null) });
  db.tables.athletes.push({ id: 'c', name: 'Coach One', is_youth: false, birth_date: '1990-01-01' }, { id: 'r', name: 'x', is_youth: false, birth_date: '1990-01-01' }, { id: 'y', name: 'y', is_youth: true, birth_date: '1990-01-01' });
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockClear().mockImplementation(() => {});
});

describe('the route', () => {
  it('nobody changed them: the default words, and only an editor gets what editing needs', async () => {
    expect((await get()).body).toEqual({ custom: false, words: DEFAULT_WORDS, canEdit: true, version: '', defaults: DEFAULT_WORDS, limits: WORD_LIMITS, changedAt: null, changedBy: null });
    caller = RUNNER;
    expect((await get()).body).toEqual({ custom: false, words: DEFAULT_WORDS, canEdit: false });
  });
  it('saved by a coach: everybody asked gets them; who and when only the editors', async () => {
    const saved = await put({ words: { ...mine, question: '  איך   הרגיש\nהאימון? ' }, version: '' });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ custom: true, words: mine, changedBy: 'Coach One', changedAt: expect.any(String) });
    caller = RUNNER;
    expect((await get()).body).toEqual({ custom: true, words: mine, canEdit: false });
  });
  it('under 21: always the built-in words, in the app and in the push', async () => {
    await put({ words: mine, version: '' });
    caller = { ...RUNNER, athleteId: 'y' };
    expect((await get()).body).toEqual({ custom: false, words: DEFAULT_WORDS, canEdit: false });
    expect([await customQuestion(db.client as never, 'y'), await customQuestion(db.client as never, 'r')]).toEqual([null, mine.question]);
  });
  it.each<[string, string | null, boolean]>([
    ['no birth date', null, false], ['an empty one', '', false], ['20, and 21 tomorrow', turns21(1), false], ['21 today', turns21(0), true],
    ['a mistyped year', '1026-05-05', false],
  ])('not marked youth, %s: the coach\'s words only from 21', async (_n, birth_date, coachs) => {
    await put({ words: mine, version: '' });
    db.tables.athletes.push({ id: 'n', name: 'n', is_youth: false, birth_date });
    caller = { ...RUNNER, athleteId: 'n' };
    expect((await get()).body).toEqual({ custom: coachs, words: coachs ? mine : DEFAULT_WORDS, canEdit: false }); // no age, no date
    expect(await customQuestion(db.client as never, 'n')).toBe(coachs ? mine.question : null);
  });
  it('the runner\'s own row was not read: our words', async () => {
    await put({ words: mine, version: '' });
    caller = RUNNER; peopleDown = true;
    expect((await get()).body).toEqual({ custom: false, words: DEFAULT_WORDS, canEdit: false });
    expect(await customQuestion(db.client as never, 'r')).toBeNull();
  });
  it.each([['under 21', 'yc'], ['with no birth date', 'nd'], ['not in the list of members', 'gone'], ['with no member row', null]])('an editor %s: our words on their own page, the real ones on the edit page', async (_n, athleteId) => {
    await put({ words: mine, version: '' });
    db.tables.athletes.push({ id: 'yc', name: 'Coach Two', is_youth: true, birth_date: null }, { id: 'nd', name: 'Coach Three', is_youth: false, birth_date: null });
    caller = { ...COACH, athleteId };
    expect((await get()).body).toEqual({ custom: false, words: DEFAULT_WORDS, canEdit: true });
    const edit = (await get('?edit=1')).body;
    expect(edit).toMatchObject({ custom: true, words: mine, canEdit: true, version: expect.any(String), changedBy: 'Coach One' });
    const saved = await put({ words: { ...mine, question: 'אחרת?' }, version: edit.version });
    expect(saved.body).toMatchObject({ custom: true, words: { question: 'אחרת?' } });
    expect((await put({ words: mine, version: edit.version })).body).toMatchObject({ code: 'question_changed', words: { question: 'אחרת?' } });
  });
  it('an editor of 21 and over: one answer for both pages; asking to edit opens nothing to a runner', async () => {
    await put({ words: mine, version: '' });
    expect((await get()).body).toEqual((await get('?edit=1')).body);
    expect((await get()).body).toMatchObject({ custom: true, words: mine, version: expect.any(String) });
    caller = { ...RUNNER, athleteId: 'y' };
    expect((await get('?edit=1')).body).toEqual({ custom: false, words: DEFAULT_WORDS, canEdit: false });
  });
  it('two editors: the second is told and given the words as they are now', async () => {
    const first = (await get()).body.version;
    await put({ words: mine, version: first });
    const late = await put({ words: { ...mine, question: 'אחרת?' }, version: first });
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ code: 'question_changed', words: mine });
    const again = await put({ words: { ...mine, question: 'אחרת?' }, version: late.body.version });
    expect(again.body.words.question).toBe('אחרת?');
    expect((await put({ words: mine, version: late.body.version })).status).toBe(409);
  });
  it('back to the default, by null or by the same words', async () => {
    let v = (await put({ words: mine, version: '' })).body.version;
    const back = await put({ words: null, version: v });
    expect(back.body).toMatchObject({ custom: false, words: DEFAULT_WORDS, changedBy: 'Coach One' });
    v = back.body.version;
    expect((await put({ words: DEFAULT_WORDS, version: v })).body.custom).toBe(false);
  });
  it('a runner, an academy coach and somebody viewing as another person can not save', async () => {
    for (const c of [RUNNER, { ...COACH, role: 'academy_coach', roles: ['academy_coach'] }, { ...COACH, viewingAsBy: 'x' }]) {
      caller = c;
      expect((await put({ words: mine, version: '' })).status).toBe(403);
    }
    expect(db.tables.app_settings).toEqual([]);
  });
  it('without a version, or with one that is no date: 400', async () => {
    expect((await put({ words: mine })).status).toBe(400);
    expect((await put({ words: mine, version: 'x' })).status).toBe(400);
  });
  it('not read: 500, nothing is written, and the push has our words', async () => {
    down = true;
    expect([(await get()).status, (await put({ words: mine, version: '' })).status]).toEqual([500, 500]);
    expect(await customQuestion(db.client as never, 'r')).toBeNull();
  });
  it('a stored text that is not ours is the default', async () => {
    db.tables.app_settings.push({ key: QUESTION_KEY, value: JSON.stringify({ v: 1, all: { question: 'http://x' }, by: null, at: '' }), updated_at: '2026-12-25T08:00:00.000Z' });
    expect((await get()).body.custom).toBe(false);
  });
});

describe('what may be written', () => {
  it.each<[string, unknown, string, string]>([
    ['empty', { question: ' \u200f ' }, 'question', 'empty'],
    ['too long', { question: 'א'.repeat(WORD_LIMITS.question + 1) }, 'question', 'too_long'],
    ['a link', { question: 'ראו example.com' }, 'question', 'link'],
    ['a link with a new ending', { question: 'ראו club.run' }, 'question', 'link'],
    ['a Hebrew address', { question: 'ראו דוגמה.קום' }, 'question', 'link'],
    ['a link with a wide dot', { question: 'ראו example\uff0ecom' }, 'question', 'link'],
    ['a link cut by a soft hyphen', { question: 'ראו exam\u00adple.com' }, 'question', 'link'],
    ['a link with a scheme', { effort: { 3: 'https://x' } }, 'effort.3', 'link'],
    ['two answers that read the same', { vsPlan: { easier: 'כמו שתוכנן' } }, 'vsPlan.as_planned', 'same'],
    ['an answer that does not exist', { vsPlan: { other: 'אחר' } }, 'vsPlan.other', 'not_text'],
    ['an eleventh number', { effort: { 11: 'עוד' } }, 'effort.11', 'not_text'],
    ['the pain question', { pain: 'כאב?' }, 'pain', 'not_text'],
    ['a number', { question: 5 }, 'question', 'not_text'],
  ])('%s: refused', (_n, words, field, problem) => { expect(checkWords(words)).toEqual({ ok: false, field, problem }); });
  it('the default passes its own rules, and what was left out keeps it', () => {
    expect(checkWords(DEFAULT_WORDS)).toEqual({ ok: true, words: DEFAULT_WORDS });
    expect(checkWords({ vsPlan: { harder: 'קשה יותר' } })).toEqual({ ok: true, words: { ...DEFAULT_WORDS, vsPlan: { ...DEFAULT_WORDS.vsPlan, harder: 'קשה יותר' } } });
    expect(DEFAULT_WORDS.vsPlan.harder).toBe('קשה מהצפוי');
  });
});

describe('the push', () => {
  const p = { activityType: 'running', km: 10, asks: true };
  it('with the coach\'s question, with and without a grade; without one, word for word as before', () => {
    expect(postWorkoutPromptCopy('he', { ...p, question: 'איך הרגיש?' }).body).toMatch(/10 ק״מ — איך הרגיש\?$/);
    expect(postWorkoutPromptCopy('he', { ...p, km: null, question: 'איך הרגיש?' }).body).toBe('איך הרגיש?');
    const graded = postWorkoutPromptCopy('he', { ...p, execution: { score: 90, direction: 'on_target' }, question: 'איך הרגיש?' });
    expect(graded.title).toContain('90%');
    expect(graded.body).toMatch(/^בוצע לפי התוכנית · .* — איך הרגיש\?$/);
    expect(postWorkoutPromptCopy('he', { ...p, question: null })).toEqual(postWorkoutPromptCopy('he', p));
  });
});
