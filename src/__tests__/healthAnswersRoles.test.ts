import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { israelDay, mayReadAnswers } from '@/lib/health-declaration/rules';

/** Who reads the ANSWERS of a health declaration (Ofer, 28.12): each role against each kind of member, over every staff route. */
vi.mock('@/content/health-declaration.json', () => ({ default: {
  version: 1, approved: { by: 'בדיקה', on: '2026-12-01' }, text: { he: 'טקסט', en: 'Text' }, textYes: { he: 'אחר', en: 'Other' },
  questions: [{ id: 'a', he: 'שאלה', en: 'Question' }], afterYes: { he: 'המשך', en: 'Next' }, confirm: { he: 'קראתי', en: 'Read' },
} }));
type Caller = { athleteId: string | null; role: string; roles?: string[]; isSuperUser?: boolean; viewingAsBy?: string };
const caller: { current: Caller | null } = { current: null };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => (caller.current ? { denied: null, caller: caller.current } : { denied: Response.json({ error: 'unauthorized' }, { status: 401 }), caller: {} }),
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { clearYouthCache } = await import('@/lib/youth/world');
const { GET: LIST } = await import('@/app/api/admin/health-declaration/route');
const { GET: ONE } = await import('@/app/api/admin/health-declaration/[athleteId]/route');
const { GET: FILE } = await import('@/app/api/admin/health-declaration/[athleteId]/file/route');
const { POST: REVIEW } = await import('@/app/api/admin/health-declaration/[athleteId]/review/route');
const { GET: COACH } = await import('@/app/api/coach/health-declaration/route');

const STAFF = uid(), MINE = uid(), SHARED = uid(), THEIRS = uid(), CLUB = uid(), YOUNG = uid(), YOUTH = uid(), UNDATED = uid(), EMPTY = uid(), LEFT = uid(), OVER = uid(), ELSE = uid();
const NAMES: Record<string, string> = { [MINE]: 'mine', [SHARED]: 'shared', [THEIRS]: 'theirs', [CLUB]: 'club', [YOUNG]: 'young', [YOUTH]: 'youth', [UNDATED]: 'undated', [EMPTY]: 'empty', [LEFT]: 'left', [OVER]: 'over' };
const twenty = `${new Date(Date.now() + 2 * 3_600_000).getUTCFullYear() - 20}-01-01`;

beforeEach(() => {
  clearYouthCache();
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'birth_date', 'approved', 'status', 'is_youth', 'is_academy', 'coach_id', 'academy_coach_id', 'role', 'extra_roles'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    app_settings: ['key', 'value'],
    health_declarations: ['id', 'athlete_id', 'version', 'outcome', 'valid_until', 'reviewed_at', 'reviewed_by', 'approval', 'reminded_at', 'signed_at', 'full_name', 'text', 'text_sha256', 'answers', 'signature_path', 'pdf_path'],
    health_declaration_opens: ['athlete_id', 'declaration_id', 'opened_by', 'what', 'opened_at'],
  } });
  (db.client as unknown as { storage: unknown }).storage = { from: () => ({ createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://files.test/${p}` }, error: null }) }) };
  const person = (id: string, more: Record<string, unknown> = {}) => {
    db.tables.athletes.push({ id, name: NAMES[id] ?? 'staff', birth_date: '1990-05-05', approved: true, status: 'active', is_youth: false, is_academy: true, coach_id: COACH_ID, academy_coach_id: null, role: 'runner', extra_roles: [], ...more });
  };
  person(STAFF, { is_academy: false }); person(ELSE, { is_academy: false });
  person(MINE, { academy_coach_id: STAFF });
  person(SHARED, { academy_coach_id: ELSE });
  person(THEIRS, { academy_coach_id: ELSE });
  person(CLUB, { is_academy: false });
  person(YOUNG, { academy_coach_id: STAFF, birth_date: twenty });
  person(YOUTH, { academy_coach_id: STAFF, birth_date: twenty, is_youth: true });
  person(UNDATED, { academy_coach_id: STAFF, birth_date: null });
  person(EMPTY, { academy_coach_id: STAFF });
  person(LEFT, { academy_coach_id: STAFF, is_academy: false }); // left the academy, the pairing is still written
  person(OVER, { academy_coach_id: STAFF });
  db.tables.academy_trainee_coaches.push({ athlete_id: SHARED, coach_id: STAFF, since: '2026-01-01', created_at: '2026-01-01' });
  for (const id of [MINE, SHARED, THEIRS, CLUB, YOUNG, YOUTH, UNDATED, LEFT, OVER]) {
    db.tables.health_declarations.push({ id: uid(), athlete_id: id, version: 1, outcome: 'needs_note', valid_until: id === OVER ? '2020-01-01' : '2999-01-01', reviewed_at: null, reviewed_by: null, approval: null, reminded_at: null,
      signed_at: '2026-12-01T10:00:00Z', full_name: 'x', text: 'נוסח', text_sha256: 'h', answers: [{ id: 'a', text: 'סוד', yes: true }], signature_path: `${id}/s.png`, pdf_path: `${id}/d.pdf` });
  }
});

const at = (id: string) => ({ params: Promise.resolve({ athleteId: id }) });
const one = (id: string) => ONE(new Request('https://x.test/x'), at(id));
const file = (id: string) => FILE(new Request('https://x.test/x?kind=pdf'), at(id));
const list = () => LIST(new Request('https://x.test/x'));
const coach = () => COACH(new Request('https://x.test/x'));
const review = (id: string) => REVIEW(new Request('https://x.test/x', { method: 'POST', body: JSON.stringify({ declarationId: db.tables.health_declarations.find((r) => r.athlete_id === id)?.id }) }), at(id));
const as = (role: string, more: Partial<Caller> = {}) => { caller.current = { athleteId: STAFF, role, ...more }; };
/** Whose answers open, by name. The PDF must open for the same people and nobody else, and every refusal carries nothing. */
const opened = async (): Promise<string[]> => {
  const out: string[] = [];
  for (const [id, name] of Object.entries(NAMES)) {
    const [a, f] = [await one(id), await file(id)];
    expect(f.status, `file of ${name}`).toBe(a.status);
    const text = await a.text();
    if (a.status === 200) { expect(text).toContain('סוד'); out.push(name); } else expect(text + await f.text()).not.toMatch(/סוד|yes|files\.test/);
  }
  return out.sort();
};

describe('whose answers open', () => {
  it.each<[string, Caller | null, string[]]>([
    ['the owner', { athleteId: STAFF, role: 'admin', isSuperUser: true }, ['club', 'left', 'mine', 'over', 'shared', 'theirs', 'young']],
    ['an admin: everybody from 21', { athleteId: STAFF, role: 'admin' }, ['club', 'left', 'mine', 'over', 'shared', 'theirs']],
    ['the academy manager: the academy', { athleteId: STAFF, role: 'runner', roles: ['runner', 'academy_manager'] }, ['mine', 'over', 'shared', 'theirs', 'young']],
    ['an academy coach: their own trainees, also shared ones', { athleteId: STAFF, role: 'academy_coach' }, ['mine', 'over', 'shared']],
    ['an academy coach by an extra role, who also is a club coach', { athleteId: STAFF, role: 'coach', roles: ['coach', 'academy_coach'] }, ['mine', 'over', 'shared']],
    ['an academy coach of nobody', { athleteId: CLUB, role: 'academy_coach' }, []],
    ['a club coach, also one a trainee is paired to', { athleteId: STAFF, role: 'coach' }, []],
    ['a pack leader', { athleteId: STAFF, role: 'core_runner' }, []],
    ['the person themselves, by the staff door', { athleteId: MINE, role: 'runner' }, []],
    ['another runner', { athleteId: CLUB, role: 'runner' }, []],
    ['an admin session of nobody in particular', { athleteId: null, role: 'admin' }, []],
    ['an admin who views as somebody', { athleteId: STAFF, role: 'admin', viewingAsBy: 'x' }, []],
    ['signed out', null, []],
  ])('%s', async (_n, who, names) => {
    caller.current = who;
    expect(await opened()).toEqual(names);
    // Every opening is written down, by whoever opened.
    expect(db.tables.health_declaration_opens).toHaveLength(names.length * 2);
    for (const o of db.tables.health_declaration_opens) expect(o.opened_by).toBe(STAFF);
  });
  it.each<[string, Caller | null, number]>([
    ['a club coach', { athleteId: STAFF, role: 'coach' }, 403], ['a runner', { athleteId: CLUB, role: 'runner' }, 403], ['signed out', null, 401],
    ['an academy coach, somebody else\'s trainee', { athleteId: STAFF, role: 'academy_coach' }, 404],
  ])('%s: refused with the right number', async (_n, who, status) => {
    caller.current = who;
    expect((await one(THEIRS)).status).toBe(status);
  });
});

describe('an academy coach', () => {
  beforeEach(() => as('academy_coach'));
  it('stops at once when the trainee moves to another coach, leaves the academy or leaves the club', async () => {
    const mine = db.tables.athletes.find((a) => a.id === MINE)!;
    expect((await one(MINE)).status).toBe(200);
    mine.academy_coach_id = ELSE;
    expect((await one(MINE)).status).toBe(404);
    Object.assign(mine, { academy_coach_id: STAFF, is_academy: false });
    expect((await one(MINE)).status).toBe(404);
    Object.assign(mine, { is_academy: true, status: 'removed' });
    expect((await one(MINE)).status).toBe(404);
    db.tables.academy_trainee_coaches.length = 0;
    expect((await one(SHARED)).status).toBe(404);
  });
  it('whoever covers for the coach does not see', async () => {
    const day = israelDay(new Date());
    db.tables.app_settings.push({ key: 'academy_coach_cover', value: [{ coachId: ELSE, byId: STAFF, from: day, to: day, setBy: null, setAt: day }] });
    expect((await one(THEIRS)).status).toBe(404);
  });
  it.each(['athletes', 'academy_trainee_coaches'])('the pairing could not be read (%s): refused, nothing shown and nothing written', async (broken) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t) as unknown as { select: (c: string) => unknown };
      if (t !== broken) return q;
      const select = q.select.bind(q);
      const down: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) };
      for (const k of ['eq', 'in']) down[k] = () => down;
      // Of `athletes` only the read of the pairing fails: it asks for the id alone.
      return Object.assign(q, { select: (c: string) => (t === 'athletes' && c !== 'id' ? select(c) : down) });
    }) as never);
    for (const res of [await one(MINE), await one(SHARED), await file(MINE), await list(), await coach()]) {
      expect(res.status).toBe(500);
      expect(await res.text()).not.toMatch(/סוד|mine|shared/);
    }
    expect(db.tables.health_declaration_opens).toEqual([]);
    log.mockRestore();
  });
  it('reads and does not mark as looked at; nor does an admin. The page is told so', async () => {
    expect((await (await one(MINE)).json()).mayReview).toBe(false);
    expect((await review(MINE)).status).toBe(403);
    as('admin');
    expect((await (await one(MINE)).json()).mayReview).toBe(false);
    expect((await review(MINE)).status).toBe(403);
    as('runner', { roles: ['academy_manager'] });
    expect((await (await one(MINE)).json()).mayReview).toBe(true);
    expect((await review(CLUB)).status).toBe(404);
    expect((await review(MINE)).status).toBe(200);
  });
});

describe('the lists', () => {
  const names = (rows: Array<{ name: string }>) => rows.map((r) => r.name).sort();
  it('hold whoever the caller may read, and say how many are left out', async () => {
    as('academy_coach');
    const own = await (await list()).json();
    expect([own.scope, own.notShown, names(own.members)]).toEqual(['trainees', 2, ['empty', 'mine', 'over', 'shared']]);
    as('admin');
    const all = await (await list()).json();
    expect([all.scope, all.notShown]).toEqual(['club', 2]);
    expect(names(all.members)).not.toEqual(expect.arrayContaining(['young']));
    expect(names(all.members)).not.toEqual(expect.arrayContaining(['undated']));
    expect(JSON.stringify([own, all])).not.toMatch(/סוד|needs_note|answers|youth/);
    caller.current = { athleteId: null, role: 'admin' };
    expect((await list()).status).toBe(403);
  });
  it('8b: an academy coach also sees who of theirs did not fill it in; a club coach does not', async () => {
    as('academy_coach');
    const body = await (await coach()).json();
    expect(names(body.notFilled)).toEqual(['empty', 'over']);
    expect(Object.keys(body.notFilled[0]).sort()).toEqual(['athleteId', 'name']);
    as('coach');
    expect((await (await coach()).json()).notFilled).toEqual([]);
  });
});

describe('under 21', () => {
  it('nobody who could not read before 28.12 reads now', async () => {
    for (const role of ['admin', 'academy_coach']) {
      as(role);
      for (const id of [YOUNG, YOUTH, UNDATED]) expect((await one(id)).status, `${role} ${NAMES[id]}`).toBe(404);
    }
  });
  it('from the day they are 21, and never without a date', () => {
    const own = new Set(['t']);
    const may = (birth_date: string | null) => mayReadAnswers({ role: 'academy_coach' }, own, { id: 't', birth_date, is_academy: true }, '2026-12-28');
    expect([may('2005-12-28'), may('2005-12-29'), may(null), may('')]).toEqual([true, false, false, false]);
  });
  it('somebody marked as under 21 a moment ago: closed for everybody, also while the older list says otherwise', async () => {
    as('admin', { isSuperUser: true });
    expect((await one(MINE)).status).toBe(200);
    db.tables.athletes.find((a) => a.id === MINE)!.is_youth = true;
    expect((await one(MINE)).status).toBe(404);
  });
});
