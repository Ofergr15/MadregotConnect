import { readFileSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { readyDeclaration, shownIn, signedText, textHash, type Declaration } from '@/lib/health-declaration/content';
import { ageOn, signInput, statusOf } from '@/lib/health-declaration/service';
import { eraseHealthDeclarations } from '@/lib/account/self-delete';
import { SUBJECT_COLUMNS } from '@/lib/admin/purge-athlete';

/** R119: the club's health declaration. The words here are test words, not the club's. */
const content = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('@/content/health-declaration.json', () => ({ get default() { return content.current; } }));

const DECLARATION = {
  version: 1,
  text: { he: 'טקסט לבדיקה', en: 'Test text' },
  questions: [{ id: 'a', he: 'שאלה ראשונה', en: 'First question' }, { id: 'b', he: 'שאלה שנייה', en: 'Second question' }],
  afterYes: { he: 'מה עושים עכשיו', en: 'What comes next' },
  confirm: { he: 'קראתי', en: 'I have read it' },
} satisfies Declaration;

const ME = uid(), OTHER = uid(), YOUTH = uid(), CHILD = uid(), ADMIN = uid();
type Caller = { athleteId: string | null; role: string; roles?: string[]; isSuperUser?: boolean; viewingAsBy?: string };
const caller: { current: Caller | null } = { current: null };
vi.mock('@/lib/auth/self-or-staff', () => ({
  STAFF_ROLES: ['admin', 'coach', 'academy_coach'],
  resolveVerifiedCaller: async () => (caller.current
    ? { denied: null, caller: caller.current }
    : { denied: Response.json({ error: 'unauthorized' }, { status: 401 }), caller: {} }),
}));
const flagOn = { current: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn.current }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const SIGNED = ['athlete_id', 'version', 'locale', 'full_name', 'outcome', 'text', 'text_sha256', 'signed_at'];
const ATHLETES = ['id', 'name', 'birth_date', 'approved', 'status', 'is_youth'];
const setup = (withTable = true) => {
  const schema: Record<string, string[]> = { athletes: ATHLETES };
  if (withTable) schema.health_declarations = SIGNED;
  db = createMemoryDb({ schema, unique: { health_declarations: [['athlete_id', 'version']] } });
  const row = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, name, birth_date: '1990-05-05', approved: true, status: 'active', is_youth: false, ...more });
  db.tables.athletes.push(
    row(ME, 'רץ א'), row(OTHER, 'רצה ב', { birth_date: null }), row(ADMIN, 'מנהלת'),
    row(YOUTH, 'צעיר', { is_youth: true }), row(CHILD, 'ילדה', { birth_date: `${new Date().getUTCFullYear() - 16}-01-01` }),
  );
};
const { clearYouthCache } = await import('@/lib/youth/world');
const { GET, POST } = await import('@/app/api/health-declaration/route');
const { GET: STAFF } = await import('@/app/api/admin/health-declaration/route');

const read = (locale = 'he') => GET(new Request(`https://x.test/api/health-declaration?locale=${locale}`));
const send = (body: unknown) => POST(new Request('https://x.test/api/health-declaration', { method: 'POST', body: JSON.stringify(body) }));
const staff = () => STAFF(new Request('https://x.test/api/admin/health-declaration'));
const hashOf = (d: Declaration, l: 'he' | 'en') => textHash(signedText(shownIn(d, l)));
const good = (more: Record<string, unknown> = {}) => ({ version: 1, hash: hashOf(DECLARATION, 'he'), locale: 'he', name: ' רץ  א ', agreed: true, answers: { a: false, b: false }, ...more });

beforeEach(() => {
  content.current = structuredClone(DECLARATION) as never;
  flagOn.current = true;
  caller.current = { athleteId: ME, role: 'runner' };
  clearYouthCache();
  setup();
});

describe('the text', () => {
  it('the file in the repository is either not a declaration yet (version 0) or a whole one', () => {
    const file = JSON.parse(readFileSync(join(process.cwd(), 'src/content/health-declaration.json'), 'utf8')) as { version: number };
    if (file.version === 0) expect(readyDeclaration(file)).toBeNull();
    else expect(readyDeclaration(file), 'something is missing: a language, a question id, or a [[mark]] that was left').not.toBeNull();
  });
  it.each<[string, Record<string, unknown>]>([
    ['version 0', { version: 0 }],
    ['an empty text', { text: { he: ' ', en: 'x' } }],
    ['no English', { text: { he: 'טקסט' } }],
    ['Hebrew pasted into the English', { text: { he: 'טקסט', en: 'טקסט' } }],
    ['a mark that was left', { confirm: { he: '[[קראתי]]', en: 'I have read it' } }],
    ['a question in one language', { questions: [{ id: 'a', he: 'שאלה', en: '' }] }],
    ['two questions with one id', { questions: [DECLARATION.questions[0], DECLARATION.questions[0]] }],
    ['questions and no words for a yes', { afterYes: { he: '', en: '' } }],
  ])('%s: nobody can be shown it', async (_n, patch) => {
    content.current = { ...DECLARATION, ...patch };
    expect(readyDeclaration(content.current)).toBeNull();
    expect((await read()).status).toBe(404);
    expect((await send(good())).status).toBe(404);
    caller.current = { athleteId: ADMIN, role: 'admin' };
    expect((await staff()).status).toBe(404);
  });
  it('may have no questions at all', () => {
    expect(readyDeclaration({ ...DECLARATION, questions: [], afterYes: undefined })).not.toBeNull();
  });
});

describe('who gets it', () => {
  it('nobody while the switch is off', async () => {
    flagOn.current = false;
    expect((await read()).status).toBe(404);
    expect((await send(good())).status).toBe(404);
    expect(db.tables.health_declarations).toEqual([]);
  });
  it('not without a session, not while somebody views as them', async () => {
    caller.current = null;
    expect((await read()).status).toBe(401);
    caller.current = { athleteId: ME, role: 'runner', viewingAsBy: 'a@x.test' };
    expect((await read()).status).toBe(403);
    expect((await send(good())).status).toBe(403);
  });
  it.each([['under-21 member', YOUTH], ['somebody under 18', CHILD]])('never an %s', async (_n, id) => {
    caller.current = { athleteId: id, role: 'runner' };
    expect((await read()).status).toBe(404);
    expect((await send(good())).status).toBe(404);
  });
  it('says 503 before the table exists', async () => {
    setup(false);
    expect((await read()).status).toBe(503);
    expect((await send(good())).status).toBe(503);
    caller.current = { athleteId: ADMIN, role: 'admin' };
    expect((await staff()).status).toBe(503);
  });
});

describe('signing', () => {
  it('keeps who, which version, when, and the exact text; not the answers', async () => {
    const first = await (await read()).json();
    expect(first).toMatchObject({ status: 'not_signed', askedAgain: false, version: 1, signed: null });
    const res = await send(good({ hash: first.hash }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'signed', signed: { version: 1, name: 'רץ א' } });
    const [row] = db.tables.health_declarations;
    expect(Object.keys(row).filter((k) => SIGNED.includes(k)).sort()).toEqual([...SIGNED].sort());
    expect(row).toMatchObject({ athlete_id: ME, version: 1, locale: 'he', outcome: 'signed', text: signedText(shownIn(DECLARATION, 'he')) });
    expect(row.text_sha256).toBe(textHash(row.text as string));
  });
  it('a yes is kept only as "needs a follow-up", and nothing is blocked', async () => {
    expect(await (await send(good({ answers: { a: false, b: true } }))).json()).toMatchObject({ status: 'needs_note' });
    expect(JSON.stringify(db.tables.health_declarations)).not.toContain('true');
  });
  it('a second tap keeps the first signature', async () => {
    await send(good());
    await send(good({ name: 'שם אחר', answers: { a: true, b: true } }));
    expect(db.tables.health_declarations).toHaveLength(1);
    expect(db.tables.health_declarations[0]).toMatchObject({ full_name: 'רץ א', outcome: 'signed' });
  });
  it('a new version asks again, and the old signature stays', async () => {
    await send(good());
    const next = { ...DECLARATION, version: 2, text: { he: 'טקסט חדש', en: 'New text' } };
    content.current = next;
    expect(await (await read()).json()).toMatchObject({ status: 'not_signed', askedAgain: true, version: 2, signed: { version: 1 } });
    expect((await send(good())).status).toBe(409); // the old words, still open on a phone
    expect((await send(good({ version: 2, hash: hashOf(next, 'he') }))).status).toBe(200);
    expect(db.tables.health_declarations).toHaveLength(2);
  });
  it.each<[string, Record<string, unknown>]>([
    ['no tick', { agreed: false }], ['no name', { name: ' ' }], ['a question left open', { answers: { a: false } }], ['no language', { locale: 'fr' }],
  ])('%s: 400 and nothing is kept', async (_n, patch) => {
    expect((await send(good(patch))).status).toBe(400);
    expect(db.tables.health_declarations).toEqual([]);
  });
  it('the English words have their own hash', () => {
    expect(signInput(good({ locale: 'en' }), DECLARATION)).toBe('text_changed');
    expect(signInput(good({ locale: 'en', hash: hashOf(DECLARATION, 'en') }), DECLARATION)).toMatchObject({ outcome: 'signed' });
  });
});

describe('what is written to the log', () => {
  it('a row the database refused: its code, never the name or the outcome', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const from = db.client.from.bind(db.client);
    const refused = { code: '23514', message: 'violates check constraint', details: 'Failing row contains (needs_note, רץ א)' };
    vi.spyOn(db.client, 'from').mockImplementation(((table: string) => (table === 'health_declarations'
      ? { insert: async () => ({ error: refused }) } : from(table))) as never);
    expect((await send(good())).status).toBe(500);
    expect(JSON.stringify(log.mock.calls)).toContain('23514');
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/needs_note|רץ/);
    log.mockRestore();
  });
  it('one emoji or a NUL is not a name', async () => {
    expect((await send(good({ name: '🏃' }))).status).toBe(400);
    expect((await send(good({ name: 'ab\0c' }))).status).toBe(400);
  });
});

describe('the list for admins', () => {
  it('a coach is refused', async () => {
    caller.current = { athleteId: OTHER, role: 'coach' };
    expect((await staff()).status).toBe(403);
  });
  it('one word for each adult member, no text and no answer', async () => {
    await send(good({ answers: { a: true, b: false } }));
    caller.current = { athleteId: ADMIN, role: 'admin' };
    const body = await (await staff()).json();
    const words = Object.fromEntries(body.members.map((m: { athleteId: string; status: string }) => [m.athleteId, m.status]));
    expect(words).toEqual({ [ME]: 'needs_note', [OTHER]: 'not_signed', [ADMIN]: 'not_signed' });
    expect(Object.keys(body.members[0]).sort()).toEqual(['athleteId', 'name', 'signedAt', 'status', 'version']);
  });
});

describe('deleting', () => {
  it('takes only their own, and a missing table is not a failure', async () => {
    await send(good());
    caller.current = { athleteId: OTHER, role: 'runner' };
    await send(good());
    expect(await eraseHealthDeclarations(db.client as never, ME)).toBeNull();
    expect(db.tables.health_declarations.map((r) => r.athlete_id)).toEqual([OTHER]);
    setup(false);
    expect(await eraseHealthDeclarations(db.client as never, ME)).toBeNull();
    expect(SUBJECT_COLUMNS).toContainEqual(['health_declarations', 'athlete_id']);
  });
});

it('ages and versions', () => {
  expect(ageOn('2008-12-27', '2026-12-26')).toBe(17);
  expect(ageOn('2008-12-26', '2026-12-26')).toBe(18);
  expect(ageOn(null, '2026-12-26')).toBeNull();
  expect(statusOf({ version: 1, outcome: 'signed' }, 2)).toBe('not_signed');
  expect(statusOf(null, 1)).toBe('not_signed');
});
