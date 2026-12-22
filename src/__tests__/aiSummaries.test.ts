// Item 20 — AI summaries (lib/ai-summaries, flag ai_week_summaries, migration 418) against an in-memory DB.
// FIXTURE data only; the model is mocked — no test makes a real API call.
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import { fileURLToPath } from 'url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import {
  cronDue, defaultPeriod, generationDecision, mayRead, packStats, periodFrom, personalStats, templateContent,
  validateAiContent, validateEdit, views, ContentSchema, MAX_GENERATIONS, type Stats,
} from '@/lib/ai-summaries/model';
import { clearYouthCache } from '@/lib/youth/world';

// ── Pure rules ──────────────────────────────────────────────────────────────

describe('periods', () => {
  it('a week starts on Monday (the activity week), a month on the 1st', () => {
    expect(periodFrom('personal_week', '2026-12-07')).toEqual({ start: '2026-12-07', end: '2026-12-13' });
    expect(periodFrom('pack_week', '2026-12-06')).toBeNull();
    expect(periodFrom('personal_month', '2026-02-01')).toEqual({ start: '2026-02-01', end: '2026-02-28' });
    expect(periodFrom('pack_month', '2026-02-02')).toBeNull();
    expect(periodFrom('personal_week', '2026-13-01')).toBeNull();
  });
  it('default: the week containing today, the month before this one', () => {
    expect(defaultPeriod('personal_week', '2026-12-13')).toEqual({ start: '2026-12-07', end: '2026-12-13' });
    expect(defaultPeriod('personal_month', '2026-01-05')).toEqual({ start: '2025-12-01', end: '2025-12-31' });
  });
  it('the cron is due Sunday 19:00 (week) and the 1st at 19:00 (month) only', () => {
    expect(cronDue({ weekday: 0, hour: 19, day: '2026-12-13' }).map((d) => d.kind)).toEqual(['personal_week', 'pack_week']);
    expect(cronDue({ weekday: 0, hour: 18, day: '2026-12-13' })).toEqual([]);
    expect(cronDue({ weekday: 2, hour: 19, day: '2026-12-01' }).map((d) => d.kind)).toEqual(['personal_month', 'pack_month']);
    expect(cronDue({ weekday: 3, hour: 19, day: '2026-12-02' })).toEqual([]);
  });
});

const R = (athleteId: string, day: string, km: number, min = km * 5) => ({ athleteId, day, meters: km * 1000, seconds: min * 60 });

describe('stats come from the activities', () => {
  it('personal: km, runs, days, longest, pace and the change vs last period', () => {
    const s = personalStats([R('a', '2026-12-07', 10), R('a', '2026-12-07', 2), R('a', '2026-12-09', 20)], [R('a', '2026-12-01', 16)])!;
    expect(s).toMatchObject({ km: 32, runs: 3, activeDays: 2, longestKm: 20, runMinutes: 160, avgPaceSec: 300, prevKm: 16, kmDelta: 16 });
    expect(personalStats([], [])).toBeNull();
    expect(personalStats([R('a', '2026-12-07', 5)], [])!.kmDelta).toBeNull();
  });
  it('pack: aggregates over the given members only, attendance from pack_week_summaries', () => {
    const s = packStats(['a', 'b', 'c'], [R('a', '2026-12-07', 10), R('b', '2026-12-08', 6), R('x', '2026-12-08', 50)], [], [{ date: '2026-12-08', present: 4 }, { date: '2026-12-10', present: 0 }])!;
    expect(s).toMatchObject({ km: 16, runs: 2, members: 3, runners: 2, avgKmPerRunner: 8, longestKm: 10, sessions: 1, avgAttendance: 4, kmDelta: null });
  });
});

const STATS: Stats = { km: 32, runs: 3, longestKm: 20, kmDelta: 4, prevKm: 28 };
const GOOD = {
  headline: 'שבוע חזק',
  tone: 'יותר קילומטרים מהשבוע שעבר. ממשיכים ככה.',
  highlights: [{ text: 'הנפח עלה', statKey: 'km' }],
  slides: [{ title: 'פתיחה', body: 'שבוע טוב על השבילים.', statKey: null }, { title: 'הריצה הארוכה', body: 'ריצה ארוכה ויציבה.', statKey: 'longestKm' }],
  blocks: [{ title: 'נפח', body: 'עלייה מתונה בנפח.', statKey: 'kmDelta' }],
};

describe('AI output is validated; the numbers are never the model\'s', () => {
  it('accepts a clean answer', () => {
    expect(validateAiContent(GOOD, STATS)).toMatchObject({ ok: true });
  });
  it('rejects any digit in the text (a number must come through statKey)', () => {
    expect(validateAiContent({ ...GOOD, tone: 'רצת 32 ק״מ' }, STATS)).toEqual({ ok: false, reason: 'digits' });
    expect(validateAiContent({ ...GOOD, headline: 'שבוע ٣' }, STATS)).toEqual({ ok: false, reason: 'digits' });
  });
  it('rejects a statKey we do not have, a bad shape, and slash-gendered Hebrew', () => {
    expect(validateAiContent({ ...GOOD, blocks: [{ title: 'x', body: 'y', statKey: 'avgPaceSec' }] }, STATS)).toEqual({ ok: false, reason: 'unknown_stat' });
    expect(validateAiContent({ ...GOOD, slides: [] }, STATS)).toEqual({ ok: false, reason: 'schema' });
    expect(validateAiContent({ ...GOOD, tone: 'כל הכבוד, רץ/ה' }, STATS)).toEqual({ ok: false, reason: 'gendered' });
    expect(validateAiContent('not json', STATS)).toMatchObject({ ok: false });
  });
  it('a coach edit may hold digits but must keep the shape', () => {
    expect(validateEdit({ ...GOOD, tone: 'יעד הבא: 40' }, STATS)).toMatchObject({ ok: true });
    expect(validateEdit({ ...GOOD, headline: '' }, STATS)).toMatchObject({ ok: false });
  });
  it('the template fits the schema for every kind and has no digits', () => {
    for (const k of ['personal_week', 'pack_week', 'personal_month', 'pack_month'] as const) {
      const c = templateContent(k, k.startsWith('pack') ? { km: 16, runners: 2, runs: 2, members: 3 } : STATS);
      expect(ContentSchema.safeParse(c).success).toBe(true);
      expect(JSON.stringify(c)).not.toMatch(/\d/);
    }
  });
  it('story and regular views come from one record, numbers resolved from stats', () => {
    const v = views(ContentSchema.parse(GOOD), STATS);
    expect(v.story!.slides[1].stat).toEqual({ key: 'longestKm', label: 'הריצה הארוכה', unit: 'ק״מ', value: 20, display: '20' });
    expect(v.regular.blocks[0].stat?.display).toBe('+4');
    expect(v.regular.highlights[0].stat?.value).toBe(32);
    expect(v.regular.stats.map((s) => s.key)).toEqual(['km', 'runs', 'longestKm', 'prevKm', 'kmDelta']);
  });
});

describe('who may read (pure)', () => {
  const personal = { kind: 'personal_week' as const, athlete_id: 'me', pack_id: null };
  const pack = { kind: 'pack_week' as const, athlete_id: null, pack_id: 'p1' };
  const r = (o: Partial<{ athleteId: string; staff: boolean; groupId: string; youth: boolean }>) => ({ athleteId: null, staff: false, groupId: null, youth: false, ...o });
  it('drafts are staff only', () => {
    expect(mayRead({ ...personal, status: 'draft' }, r({ athleteId: 'me' }))).toBe(false);
    expect(mayRead({ ...pack, status: 'draft' }, r({ groupId: 'p1' }))).toBe(false);
    expect(mayRead({ ...personal, status: 'draft' }, r({ staff: true }))).toBe(true);
  });
  it('published: self / pack member / staff; never another runner, a non-member or a youth', () => {
    expect(mayRead({ ...personal, status: 'published' }, r({ athleteId: 'me' }))).toBe(true);
    expect(mayRead({ ...personal, status: 'published' }, r({ athleteId: 'other', groupId: 'p1' }))).toBe(false);
    expect(mayRead({ ...pack, status: 'published' }, r({ athleteId: 'x', groupId: 'p1' }))).toBe(true);
    expect(mayRead({ ...pack, status: 'published' }, r({ athleteId: 'x', groupId: 'p2' }))).toBe(false);
    expect(mayRead({ ...pack, status: 'published' }, r({ athleteId: 'y', groupId: 'p1', youth: true }))).toBe(false);
  });
  it('cost guard: one generation per period unless forced, never on published, capped', () => {
    expect(generationDecision(null, false)).toBe('create');
    expect(generationDecision({ status: 'draft', generation_count: 1 }, false)).toBe('reuse');
    expect(generationDecision({ status: 'draft', generation_count: 1 }, true)).toBe('regenerate');
    expect(generationDecision({ status: 'published', generation_count: 1 }, true)).toBe('published');
    expect(generationDecision({ status: 'draft', generation_count: MAX_GENERATIONS }, true)).toBe('cap');
  });
});

// ── Routes ──────────────────────────────────────────────────────────────────

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MATE = '33333333-3333-4333-8333-333333333333';
const KID = '44444444-4444-4444-8444-444444444444';
const COACH = '55555555-5555-4555-8555-555555555555';
const P1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const P2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'role', 'status', 'group_id', 'is_youth'],
  athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration'],
  groups: ['id', 'name'],
  pack_week_summaries: ['pack_id', 'week_start', 'attendance'],
  ai_summaries: ['id', 'kind', 'athlete_id', 'pack_id', 'subject_id', 'period_start', 'period_end', 'stats', 'ai_content', 'edited_content',
    'source', 'fallback_reason', 'model', 'status', 'generation_count', 'generated_by', 'generated_at', 'edited_by', 'edited_at',
    'published_by', 'published_at', 'updated_at'],
};
const mkDb = () => createMemoryDb({ schema: SCHEMA, unique: { ai_summaries: [['kind', 'subject_id', 'period_start']] }, defaults: { ai_summaries: () => ({ id: uid() }) } });
let db = mkDb();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

type Caller = { athleteId: string | null; email: string; isStaff: boolean; isSuperUser: boolean; role: string; groupId: string | null; viewingAsBy?: string };
let caller: Caller | null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => (caller ? { denied: null, caller } : { denied: new Response(JSON.stringify({ error: 'no', code: 'unauthenticated' }), { status: 401 }), caller: null }),
}));
let flagOn = true;
let storyOn = true;
let monthlyOn = true;
vi.mock('@/lib/features/server', () => ({
  featureResolutions: async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, {
    enabled: k === 'ai_week_summaries' ? flagOn : k === 'ai_summaries_story' ? storyOn : k === 'ai_summaries_monthly' ? monthlyOn : false, source: null }])),
  enablementRowsFor: async () => [],
}));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-12-10' }));
vi.mock('@/lib/sentry/cron', () => ({ monitorCron: (_n: string, fn: unknown) => fn }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'club' }));

const aiCalls: Array<{ kind: string; stats: unknown }> = [];
let aiAnswer: () => Promise<unknown> = async () => GOOD;
vi.mock('@/lib/ai-summaries/ai', () => ({
  completeWithClaude: async (kind: string, stats: unknown) => { aiCalls.push({ kind, stats }); return aiAnswer(); },
}));

type Res = { status: number; body: any };
async function call(mod: string, method: string, opts: { body?: unknown; qs?: string; id?: string } = {}): Promise<Res> {
  const m = (await import(`@/app/api/${mod}/route`)) as Record<string, (r: Request, ctx?: unknown) => Promise<Response>>;
  const req = new Request(`http://x/api/${mod}${opts.qs ?? ''}`, { method, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) });
  const res = await m[method](req, { params: Promise.resolve({ id: opts.id ?? '' }) });
  return { status: res.status, body: await res.json() };
}
const generate = (body: unknown) => call('admin/ai-summaries/generate', 'POST', { body });
const read = (id: string) => call('ai-summaries/[id]', 'GET', { id });
const publish = (id: string) => call('admin/ai-summaries/[id]/publish', 'POST', { id });

const as = {
  me: (): Caller => ({ athleteId: ME, email: 'me@x.test', isStaff: false, isSuperUser: false, role: 'runner', groupId: P1 }),
  other: (): Caller => ({ athleteId: OTHER, email: 'o@x.test', isStaff: false, isSuperUser: false, role: 'runner', groupId: P2 }),
  mate: (): Caller => ({ athleteId: MATE, email: 'm@x.test', isStaff: false, isSuperUser: false, role: 'runner', groupId: P1 }),
  kid: (): Caller => ({ athleteId: KID, email: 'k@x.test', isStaff: false, isSuperUser: false, role: 'runner', groupId: P1 }),
  coach: (): Caller => ({ athleteId: COACH, email: 'c@x.test', isStaff: true, isSuperUser: false, role: 'coach', groupId: null }),
};

beforeEach(() => {
  db = mkDb();
  clearYouthCache();
  flagOn = true;
  storyOn = true;
  monthlyOn = true;
  aiCalls.length = 0;
  aiAnswer = async () => GOOD;
  caller = as.coach();
  db.tables.groups.push({ id: P1, name: 'קבוצה 1' }, { id: P2, name: 'קבוצה 2' });
  db.tables.athletes.push(
    { id: ME, coach_id: 'club', name: 'Me', role: 'runner', status: 'active', group_id: P1, is_youth: false },
    { id: MATE, coach_id: 'club', name: 'Mate', role: 'runner', status: 'active', group_id: P1, is_youth: false },
    { id: KID, coach_id: 'club', name: 'Kid', role: 'runner', status: 'active', group_id: P1, is_youth: true },
    { id: OTHER, coach_id: 'club', name: 'Other', role: 'runner', status: 'active', group_id: P2, is_youth: false },
    { id: COACH, coach_id: 'club', name: 'Coach', role: 'coach', status: 'active', group_id: null, is_youth: false },
  );
  const act = (athlete_id: string, day: string, km: number) => ({ id: uid(), athlete_id, activity_type: 'running', start_time: `${day}T07:00:00`, distance: km * 1000, duration: km * 300 });
  db.tables.athlete_activities.push(
    act(ME, '2026-12-08', 10), act(ME, '2026-12-10', 22), act(ME, '2026-12-02', 28),
    act(MATE, '2026-12-09', 8), act(KID, '2026-12-09', 40), act(OTHER, '2026-12-08', 15),
  );
  db.tables.pack_week_summaries.push({ pack_id: P1, week_start: '2026-12-06', attendance: [{ date: '2026-12-08', present: 5, total: 9 }, { date: '2026-12-05', present: 9, total: 9 }] });
});

async function publishedPersonal(): Promise<string> {
  const g = await generate({ kind: 'personal_week', athleteId: ME });
  await publish(g.body.summary.id);
  return g.body.summary.id;
}
async function publishedPack(): Promise<string> {
  const g = await generate({ kind: 'pack_week', packId: P1 });
  await publish(g.body.summary.id);
  return g.body.summary.id;
}

describe('generate (staff)', () => {
  it('builds a staff draft from REAL numbers: AI words, server stats, model claude-haiku-4-5', async () => {
    const g = await generate({ kind: 'personal_week', athleteId: ME });
    expect(g.status).toBe(200);
    expect(g.body.generated).toBe(true);
    const s = g.body.summary;
    expect(s.status).toBe('draft');
    expect(s.period).toEqual({ start: '2026-12-07', end: '2026-12-13' });
    expect(s.staff).toMatchObject({ source: 'ai', model: 'claude-haiku-4-5', generationCount: 1, generatedBy: COACH, editedContent: null });
    expect(s.regular.highlights[0].stat).toMatchObject({ key: 'km', value: 32 });
    expect(s.story.slides).toHaveLength(2);
    expect(aiCalls).toHaveLength(1);
    expect(aiCalls[0].stats).toMatchObject({ km: 32, runs: 2, prevKm: 28, kmDelta: 4 });
  });
  it('the model gets numbers only: no name, no id, no email', async () => {
    await generate({ kind: 'personal_week', athleteId: ME });
    const sent = JSON.stringify(aiCalls[0]);
    expect(sent).not.toMatch(/Me|me@x|1111/);
  });
  it('pack: adult members only (the youth member\'s 40 km is not in it) + attendance from pack_week_summaries', async () => {
    const g = await generate({ kind: 'pack_week', packId: P1 });
    expect(g.status).toBe(200);
    expect(aiCalls[0].stats).toMatchObject({ km: 40, members: 2, runners: 2, sessions: 1, avgAttendance: 5 });
  });
  it('a youth athlete\'s personal summary never reaches the model: template', async () => {
    const g = await generate({ kind: 'personal_week', athleteId: KID });
    expect(g.status).toBe(200);
    expect(aiCalls).toHaveLength(0);
    expect(g.body.summary.staff).toMatchObject({ source: 'template', fallbackReason: 'youth', model: null });
  });
  it('AI failure → the non-AI template, still a draft', async () => {
    aiAnswer = async () => { throw new Error('529 overloaded'); };
    const g = await generate({ kind: 'personal_week', athleteId: ME });
    expect(g.status).toBe(200);
    expect(g.body.summary.staff).toMatchObject({ source: 'template', fallbackReason: 'ai_error' });
    expect(g.body.summary.content.headline).toBe('השבוע שלך בריצה');
  });
  it('an invented number in the AI text → the template', async () => {
    aiAnswer = async () => ({ ...GOOD, tone: 'רצת 50 ק״מ!' });
    const g = await generate({ kind: 'personal_week', athleteId: ME });
    expect(g.body.summary.staff).toMatchObject({ source: 'template', fallbackReason: 'digits' });
  });
  it('cost guard: a second ask returns the stored draft with no model call; staff force regenerates', async () => {
    const a = await generate({ kind: 'pack_week', packId: P1 });
    const b = await generate({ kind: 'pack_week', packId: P1 });
    expect(b.body).toMatchObject({ generated: false, summary: { id: a.body.summary.id } });
    expect(aiCalls).toHaveLength(1);
    const c = await generate({ kind: 'pack_week', packId: P1, force: true });
    expect(c.body.generated).toBe(true);
    expect(c.body.summary.staff.generationCount).toBe(2);
    expect(aiCalls).toHaveLength(2);
    expect(db.tables.ai_summaries).toHaveLength(1);
  });
  it('force is capped and never touches a published summary', async () => {
    const id = (await generate({ kind: 'pack_week', packId: P1 })).body.summary.id;
    for (let i = 1; i < MAX_GENERATIONS; i++) await generate({ kind: 'pack_week', packId: P1, force: true });
    expect((await generate({ kind: 'pack_week', packId: P1, force: true })).status).toBe(429);
    db.tables.ai_summaries[0].generation_count = 1;
    await publish(id);
    expect((await generate({ kind: 'pack_week', packId: P1, force: true })).status).toBe(409);
  });
  it('monthly works for personal and pack', async () => {
    const g = await generate({ kind: 'personal_month', athleteId: ME, start: '2026-12-01' });
    expect(g.body.summary.period).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(aiCalls[0].stats).toMatchObject({ km: 60, runs: 3 });
    expect((await generate({ kind: 'pack_month', packId: P1, start: '2026-12-01' })).status).toBe(200);
  });
  it('a runner cannot generate; bad bodies are 400; no runs is 409; flag off is 404; view-as is 403', async () => {
    expect((await generate({ kind: 'nope', athleteId: ME })).status).toBe(400);
    expect((await generate({ kind: 'pack_week' })).status).toBe(400);
    expect((await generate({ kind: 'personal_week', athleteId: ME, start: '2026-12-06' })).status).toBe(400);
    expect((await generate({ kind: 'personal_week', athleteId: COACH })).status).toBe(409);
    caller = as.me();
    expect((await generate({ kind: 'personal_week', athleteId: ME })).status).toBe(403);
    caller = { ...as.coach(), viewingAsBy: 'admin' };
    expect((await generate({ kind: 'personal_week', athleteId: ME })).status).toBe(403);
    caller = as.coach();
    flagOn = false;
    expect((await generate({ kind: 'personal_week', athleteId: ME })).status).toBe(404);
    expect(aiCalls).toHaveLength(0);
  });
});

describe('settings: story format and monthly, each its own flag (default off)', () => {
  it('story off → story: null, the regular view still there', async () => {
    storyOn = false;
    const g = await generate({ kind: 'personal_week', athleteId: ME });
    expect(g.body.summary.story).toBeNull();
    expect(g.body.summary.regular.blocks.length).toBeGreaterThan(0);
  });
  it('monthly off → month kinds 404 feature_off on generate, read and latest; weeks unaffected', async () => {
    const id = (await generate({ kind: 'personal_month', athleteId: ME, start: '2026-12-01' })).body.summary.id;
    await publish(id);
    monthlyOn = false;
    expect((await generate({ kind: 'pack_month', packId: P1, start: '2026-12-01' })).body.code).toBe('feature_off');
    expect((await read(id)).body.code).toBe('feature_off');
    caller = as.me();
    expect((await call('ai-summaries/latest', 'GET', { qs: '?period=month' })).body.code).toBe('feature_off');
    caller = as.coach();
    expect((await generate({ kind: 'personal_week', athleteId: ME })).status).toBe(200);
  });
  it('the flags exist and default off', async () => {
    const { FEATURES } = await import('@/lib/features/flags');
    for (const k of ['ai_week_summaries', 'ai_summaries_story', 'ai_summaries_monthly'] as const) expect(FEATURES[k].defaultEnabled).toBe(false);
  });
});

describe('the draft is invisible before publish', () => {
  it('the owner, a pack mate and latest all see nothing until publish', async () => {
    const id = (await generate({ kind: 'personal_week', athleteId: ME })).body.summary.id;
    const pid = (await generate({ kind: 'pack_week', packId: P1 })).body.summary.id;
    caller = as.me();
    expect((await read(id)).status).toBe(404);
    expect((await call('ai-summaries/latest', 'GET', { qs: '?scope=me' })).body.summary).toBeNull();
    caller = as.mate();
    expect((await read(pid)).status).toBe(404);
    expect((await call('ai-summaries/latest', 'GET', { qs: '?scope=pack' })).body.summary).toBeNull();
    caller = as.coach();
    expect((await read(id)).body.summary.status).toBe('draft');
    await publish(id);
    caller = as.me();
    expect((await read(id)).status).toBe(200);
  });
});

describe('auth matrix on GET /api/ai-summaries/:id (published)', () => {
  it('personal: self + staff yes; another runner, a pack mate no (404)', async () => {
    const id = await publishedPersonal();
    caller = as.me();
    const mine = await read(id);
    expect(mine.status).toBe(200);
    expect(mine.body.summary.staff).toBeUndefined(); // no AI original / edit trail for members
    caller = as.coach();
    expect((await read(id)).body.summary.staff.source).toBe('ai');
    caller = as.other();
    expect((await read(id)).status).toBe(404);
    caller = as.mate();
    expect((await read(id)).status).toBe(404);
  });
  it('pack: members + staff yes; a non-member and a youth member no', async () => {
    const id = await publishedPack();
    caller = as.mate();
    expect((await read(id)).status).toBe(200);
    caller = as.me();
    expect((await read(id)).status).toBe(200);
    caller = as.other();
    expect((await read(id)).status).toBe(404);
    caller = as.kid();
    expect((await read(id)).status).toBe(404);
    caller = as.coach();
    expect((await read(id)).status).toBe(200);
  });
  it('no session 401; flag off 404', async () => {
    const id = await publishedPersonal();
    caller = null;
    expect((await read(id)).status).toBe(401);
    caller = as.me();
    flagOn = false;
    expect((await read(id)).body.code).toBe('feature_off');
  });
  it('latest answers only the caller\'s own (no id accepted)', async () => {
    await publishedPersonal();
    await publishedPack();
    caller = as.me();
    expect((await call('ai-summaries/latest', 'GET', { qs: '?scope=me&period=week' })).body.summary.athleteId).toBe(ME);
    expect((await call('ai-summaries/latest', 'GET', { qs: '?scope=pack' })).body.summary.packId).toBe(P1);
    caller = as.other();
    expect((await call('ai-summaries/latest', 'GET', { qs: `?scope=me&athleteId=${ME}` })).body.summary).toBeNull();
    expect((await call('ai-summaries/latest', 'GET', { qs: '?scope=pack' })).body.summary).toBeNull();
    caller = as.kid();
    expect((await call('ai-summaries/latest', 'GET', { qs: '?scope=pack' })).body.summary).toBeNull();
    expect((await call('ai-summaries/latest', 'GET', { qs: '?scope=club' })).status).toBe(400);
  });
});

describe('edit + publish (staff)', () => {
  it('stores the coach\'s text beside the AI original, with who and when', async () => {
    const id = (await generate({ kind: 'personal_week', athleteId: ME })).body.summary.id;
    const edited = { ...GOOD, tone: 'יעד הבא: 40 ק״מ. ממשיכים.' };
    const r = await call('admin/ai-summaries/[id]', 'PUT', { id, body: { content: edited } });
    expect(r.status).toBe(200);
    expect(r.body.summary.content.tone).toBe(edited.tone);
    expect(r.body.summary.staff.aiContent.tone).toBe(GOOD.tone);
    expect(r.body.summary.staff.editedBy).toBe(COACH);
    expect(r.body.summary.staff.editedAt).toBeTruthy();
    const row = db.tables.ai_summaries[0];
    expect(row.ai_content.tone).toBe(GOOD.tone);
    expect(row.edited_content.tone).toBe(edited.tone);
    await publish(id);
    caller = as.me();
    const seen = await read(id);
    expect(seen.body.summary.content.tone).toBe(edited.tone);
    expect(seen.body.summary.edited).toBe(true);
  });
  it('bad edit 400; edit or publish after publish 409; runners 403', async () => {
    const id = (await generate({ kind: 'personal_week', athleteId: ME })).body.summary.id;
    expect((await call('admin/ai-summaries/[id]', 'PUT', { id, body: { content: { headline: 'x' } } })).status).toBe(400);
    caller = as.me();
    expect((await call('admin/ai-summaries/[id]', 'PUT', { id, body: { content: GOOD } })).status).toBe(403);
    expect((await publish(id)).status).toBe(403);
    caller = as.coach();
    expect((await publish(id)).status).toBe(200);
    expect((await publish(id)).status).toBe(409);
    expect((await call('admin/ai-summaries/[id]', 'PUT', { id, body: { content: GOOD } })).status).toBe(409);
  });
  it('staff list shows drafts; runners 403', async () => {
    await generate({ kind: 'personal_week', athleteId: ME });
    const l = await call('admin/ai-summaries', 'GET', { qs: '?status=draft' });
    expect(l.body.summaries).toHaveLength(1);
    caller = as.me();
    expect((await call('admin/ai-summaries', 'GET')).status).toBe(403);
  });
  it('before migration 418: 503 unavailable', async () => {
    const { ai_summaries: _x, ...rest } = SCHEMA; void _x;
    db = createMemoryDb({ schema: rest });
    db.tables.athletes.push({ id: ME, coach_id: 'club', name: 'Me', role: 'runner', status: 'active', group_id: P1, is_youth: false });
    expect((await generate({ kind: 'personal_week', athleteId: ME })).status).toBe(503);
  });
});

describe('cron: dry run only', () => {
  it('401 without the secret (fails closed when unset); outside the hour nothing is due', async () => {
    delete process.env.CRON_SECRET;
    expect((await call('cron/ai-summaries', 'GET')).status).toBe(401);
    process.env.CRON_SECRET = 's';
    const m = (await import('@/app/api/cron/ai-summaries/route')) as { GET: (r: Request) => Promise<Response> };
    const res = await m.GET(new Request('http://x/api/cron/ai-summaries?at=2026-12-10T10:00:00Z', { headers: { authorization: 'Bearer s' } }));
    expect(await res.json()).toEqual({ due: false });
  });
  it('Sunday 19:00 Israel: reports who would get a draft, calls no model, writes nothing', async () => {
    process.env.CRON_SECRET = 's';
    const m = (await import('@/app/api/cron/ai-summaries/route')) as { GET: (r: Request) => Promise<Response> };
    // 2026-12-13 is a Sunday; 17:30 UTC = 19:30 Israel (winter).
    const res = await m.GET(new Request('http://x/api/cron/ai-summaries?at=2026-12-13T17:30:00Z', { headers: { authorization: 'Bearer s' } }));
    const body = await res.json();
    expect(body.dryRun).toBe(true);
    expect(body.plans.map((p: { kind: string }) => p.kind)).toEqual(['personal_week', 'pack_week']);
    expect(aiCalls).toHaveLength(0);
    expect(db.log.filter((q) => q.op !== 'select')).toEqual([]);
  });
});

describe('isolation', () => {
  it('only lib/ai-summaries touches the ai_summaries table', () => {
    const SRC = fileURLToPath(new URL('../', import.meta.url));
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      return statSync(p).isDirectory() ? (n === '__tests__' ? [] : walk(p)) : /\.tsx?$/.test(n) ? [p] : [];
    });
    const hits = walk(SRC).filter((f) => /['"`]ai_summaries['"`]/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f).split(sep).join('/'));
    expect(hits.filter((f) => !f.startsWith('lib/ai-summaries/'))).toEqual([]);
    expect(hits).toContain('lib/ai-summaries/model.ts');
  });
});
