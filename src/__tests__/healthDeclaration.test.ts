import { readFileSync } from 'fs';
import sharp from 'sharp';
import { join } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { readyDeclaration, shownIn, signedText, textHash, type Declaration } from '@/lib/health-declaration/content';
import { ageGate, ageOn, israelDay, managerStatusOf, reminderDue, reminderText, statusOf, validUntil } from '@/lib/health-declaration/rules';
import { signInput } from '@/lib/health-declaration/service';
import { eraseHealthDeclarations } from '@/lib/account/self-delete';
import { COACH_ID } from '@/lib/constants';
import { purgeAthlete, SUBJECT_COLUMNS } from '@/lib/admin/purge-athlete';

/** R119: the club's health declaration. The words here are test words, not the club's. */
const content = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('@/content/health-declaration.json', () => ({ get default() { return content.current; } }));

const DECLARATION = {
  version: 1,
  approved: { by: 'בדיקה', on: '2026-12-01' },
  text: { he: 'טקסט לבדיקה', en: 'Test text' },
  textYes: { he: 'טקסט אחר לבדיקה', en: 'Other test text' },
  questions: [{ id: 'a', lead: { he: 'בשנה האחרונה:', en: 'In the past year:' }, he: 'שאלה ראשונה', en: 'First question' }, { id: 'b', he: 'שאלה שנייה', en: 'Second question' }],
  afterYes: { he: 'מה עושים עכשיו', en: 'What comes next' },
  confirm: { he: 'קראתי', en: 'I have read it' },
} satisfies Declaration;

const NODATE = uid(), ME = uid(), OTHER = uid(), YOUTH = uid(), CHILD = uid(), ADMIN = uid(), TRAINEE = uid(), ACADEMY = uid();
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
let files: Map<string, Buffer>;
let storageError: { on: string; message: string } | null;
const storage = { from: (bucket: string) => {
  const bad = (op: string) => (storageError?.on === op ? { data: null, error: { message: storageError.message } } : null);
  const at = (p: string) => `${bucket}/${p}`;
  return {
    upload: async (p: string, b: Buffer) => bad('upload') ?? (files.set(at(p), b), { data: {}, error: null }),
    remove: async (ps: string[]) => bad('remove') ?? (ps.forEach((p) => files.delete(at(p))), { data: [], error: null }),
    createSignedUrl: async (p: string, seconds: number) => bad('link') ?? { data: { signedUrl: `https://files.test/${p}?for=${seconds}` }, error: null },
    list: async (prefix: string) => {
      const inside = [...files.keys()].filter((k) => k.startsWith(at(`${prefix}/`))).map((k) => k.slice(at(`${prefix}/`).length));
      return bad('list') ?? { data: [...new Set(inside.map((n) => n.split('/')[0]))].map((name) => ({ name, id: inside.includes(name) ? name : null })), error: null };
    },
  };
} };
const PNG = (await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><path d="M10 60 L 190 20" stroke="#000" stroke-width="5"/></svg>')).png().toBuffer()).toString('base64');
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const SIGNED = ['id', 'request_id', 'athlete_id', 'version', 'locale', 'full_name', 'outcome', 'answers', 'approval', 'text', 'text_sha256', 'text_approved_by', 'text_approved_on', 'signed_at', 'valid_until', 'signature_path', 'signature_sha256', 'pdf_path', 'pdf_sha256'];
const ROOM = ['reviewed_at', 'reviewed_by', 'reminded_at'];
const OPENS = ['athlete_id', 'declaration_id', 'opened_by', 'what', 'opened_at'];
const ATHLETES = ['id', 'name', 'birth_date', 'approved', 'status', 'is_youth', 'is_academy', 'coach_id', 'academy_coach_id'];
const setup = (withTable = true) => {
  const schema: Record<string, string[]> = { athletes: ATHLETES };
  if (withTable) Object.assign(schema, { health_declarations: [...SIGNED, ...ROOM], health_declaration_opens: OPENS });
  db = createMemoryDb({ schema, unique: { health_declarations: [['athlete_id', 'request_id']] } });
  (db.client as unknown as { storage: unknown }).storage = storage;
  files = new Map();
  storageError = null;
  const row = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, name, birth_date: '1990-05-05', approved: true, status: 'active', is_youth: false, is_academy: false, coach_id: COACH_ID, academy_coach_id: null, ...more });
  db.tables.athletes.push(
    row(ME, 'רץ א'), row(OTHER, 'רצה ב'), row(NODATE, 'בלי תאריך', { birth_date: null, is_academy: true }), row(ADMIN, 'מנהלת'),
    row(TRAINEE, 'מתאמן', { is_academy: true, academy_coach_id: ACADEMY }), row(ACADEMY, 'מאמנת'),
    row(YOUTH, 'צעיר', { is_youth: true }), row(CHILD, 'ילדה', { birth_date: `${new Date().getUTCFullYear() - 16}-01-01` }),
  );
};
const { clearYouthCache } = await import('@/lib/youth/world');
const { GET, POST } = await import('@/app/api/health-declaration/route');
const { GET: STAFF } = await import('@/app/api/admin/health-declaration/route');
const { GET: ONE } = await import('@/app/api/admin/health-declaration/[athleteId]/route');
const { GET: FILE } = await import('@/app/api/health-declaration/file/route');
const { POST: REVIEW } = await import('@/app/api/admin/health-declaration/[athleteId]/review/route');
const { GET: ONE_FILE } = await import('@/app/api/admin/health-declaration/[athleteId]/file/route');
const { remindBeforeEnd } = await import('@/lib/health-declaration/reminders');
const { GET: COACH } = await import('@/app/api/coach/health-declaration/route');

const read = (locale = 'he') => GET(new Request(`https://x.test/api/health-declaration?locale=${locale}`));
const send = (body: unknown) => POST(new Request('https://x.test/api/health-declaration', { method: 'POST', body: JSON.stringify(body) }));
const staff = () => STAFF(new Request('https://x.test/api/admin/health-declaration'));
const one = (id: string) => ONE(new Request('https://x.test/api/admin/health-declaration/x'), { params: Promise.resolve({ athleteId: id }) });
const file = (kind = 'pdf') => FILE(new Request(`https://x.test/api/health-declaration/file?kind=${kind}`));
const oneFile = (id: string, kind = 'pdf') => ONE_FILE(new Request(`https://x.test/api/x?kind=${kind}`), { params: Promise.resolve({ athleteId: id }) });
const coach = () => COACH(new Request('https://x.test/api/coach/health-declaration'));
const OWNER: Caller = { athleteId: ADMIN, role: 'admin', isSuperUser: true };
const MANAGER: Caller = { athleteId: ADMIN, role: 'coach', roles: ['coach', 'academy_manager'] };
const hashOf = (d: Declaration, l: 'he' | 'en') => textHash(signedText(shownIn(d, l)));
const saidYes = (more: Record<string, unknown>) => Object.values((more.answers ?? {}) as Record<string, boolean>).includes(true);
const good = (more: Record<string, unknown> = {}) => ({ version: 1, hash: textHash(signedText(shownIn(DECLARATION, 'he'), saidYes(more))), locale: 'he', name: ' רץ  א ', agreed: true, answers: { a: false, b: false }, requestId: uid(), signature: PNG, ...more });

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
    ['nobody approved it', { approved: null }],
    ['no day it was approved on', { approved: { by: 'x', on: '' } }],
    ['a mark that was left', { confirm: { he: '[[קראתי]]', en: 'I have read it' } }],
    ['a question in one language', { questions: [{ id: 'a', he: 'שאלה', en: '' }] }],
    ['two questions with one id', { questions: [DECLARATION.questions[0], DECLARATION.questions[0]] }],
    ['questions and no words for a yes', { afterYes: { he: '', en: '' } }],
    ['no declaration that is true after a yes', { textYes: undefined }],
  ])('%s: nobody can be shown it', async (_n, patch) => {
    content.current = { ...DECLARATION, ...patch };
    expect(readyDeclaration(content.current)).toBeNull();
    expect((await read()).status).toBe(404);
    expect((await send(good())).status).toBe(404);
    caller.current = OWNER;
    expect((await staff()).status).toBe(404);
  });
  it('may have no questions at all', () => {
    expect(readyDeclaration({ ...DECLARATION, questions: [], afterYes: undefined, textYes: undefined })).not.toBeNull();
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
    expect((await (await read()).json()).reason).toBe('not_available');
    expect((await send(good())).status).toBe(404);
    expect(db.tables.health_declarations).toEqual([]);
  });
  it('no birth date: a state of its own, no text yet, and nothing can be signed', async () => {
    caller.current = { athleteId: NODATE, role: 'runner' };
    const res = await read();
    expect([res.status, await res.json()]).toEqual([200, { status: 'birth_date_missing' }]);
    const post = await send(good());
    expect([post.status, (await post.json()).reason]).toEqual([409, 'birth_date_missing']);
    expect([db.tables.health_declarations.length, files.size]).toEqual([0, 0]);
    db.tables.athletes.find((a) => a.id === NODATE)!.birth_date = '1990-01-01';
    expect((await send(good())).status).toBe(200);
  });
  it('says 503 before the table exists', async () => {
    setup(false);
    expect((await read()).status).toBe(503);
    expect((await send(good())).status).toBe(503);
    caller.current = OWNER;
    expect((await staff()).status).toBe(503);
  });
});

describe('signing', () => {
  it('keeps who, which version, when, until when, the exact text, who approved it, and the answers', async () => {
    const first = await (await read()).json();
    expect(first).toMatchObject({ status: 'missing', validUntil: null, askedAgain: false, version: 1, signed: null });
    const res = await send(good({ hash: first.hash }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'valid', validUntil: validUntil(israelDay(new Date())), signed: { version: 1, name: 'רץ א' } });
    const [row] = db.tables.health_declarations;
    expect(Object.keys(row).filter((k) => SIGNED.includes(k)).sort()).toEqual([...SIGNED].sort());
    expect(row).toMatchObject({ athlete_id: ME, version: 1, locale: 'he', outcome: 'signed', text: signedText(shownIn(DECLARATION, 'he')), text_approved_by: 'בדיקה', text_approved_on: '2026-12-01' });
    expect(row.answers).toEqual([{ id: 'a', text: 'בשנה האחרונה: שאלה ראשונה', yes: false }, { id: 'b', text: 'שאלה שנייה', yes: false }]);
    expect(row.text_sha256).toBe(textHash(row.text as string));
  });
  it('a yes is taken like any other answer: signed, and flagged. They see their own answers', async () => {
    const res = await send(good({ answers: { a: false, b: true } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'in_review', signed: { answers: [{ id: 'a', yes: false }, { id: 'b', yes: true }] } });
  });
  it('after a yes other words are signed, with their own hash, and "I will bring the note" is kept', async () => {
    const own = await (await read()).json();
    expect(own.hashYes).not.toBe(own.hash);
    expect((await send(good({ answers: { a: true, b: false }, hash: own.hash }))).status).toBe(409);
    await send(good({ answers: { a: true, b: false }, hash: own.hashYes, approval: 'bring' }));
    expect(db.tables.health_declarations[0]).toMatchObject({ approval: 'bring', text: expect.stringContaining('טקסט אחר לבדיקה') });
    await send(good({ approval: 'bring' })); // nothing to bring
    expect(db.tables.health_declarations[1]).toMatchObject({ approval: null, outcome: 'signed' });
  });
  it('signing again is a new row, and the newest counts: a renewal, or something that changed', async () => {
    await send(good());
    db.tables.health_declarations[0].signed_at = '2026-01-01T10:00:00.000Z';
    expect(await (await send(good({ answers: { a: true, b: false } }))).json()).toMatchObject({ status: 'in_review' });
    expect(db.tables.health_declarations).toHaveLength(2);
  });
  it('after two years it is over', async () => {
    await send(good());
    db.tables.health_declarations[0].valid_until = '2020-01-01';
    expect(await (await read()).json()).toMatchObject({ status: 'expired', validUntil: '2020-01-01' });
  });
  it('five in a day, then 429', async () => {
    for (let i = 0; i < 5; i++) expect((await send(good())).status).toBe(200);
    expect((await send(good())).status).toBe(429);
    expect(db.tables.health_declarations).toHaveLength(5);
  });
  it('a second tap keeps the first signature', async () => {
    const requestId = uid();
    await send(good({ requestId }));
    await send(good({ requestId, name: 'שם אחר', answers: { a: true, b: true } }));
    expect(db.tables.health_declarations).toHaveLength(1);
    expect(db.tables.health_declarations[0]).toMatchObject({ full_name: 'רץ א', outcome: 'signed' });
  });
  it('a new version asks again, and the old signature stays', async () => {
    await send(good());
    const next = { ...DECLARATION, version: 2, text: { he: 'טקסט חדש', en: 'New text' } };
    content.current = next;
    expect(await (await read()).json()).toMatchObject({ status: 'missing', askedAgain: true, version: 2, signed: { version: 1 } });
    expect((await send(good())).status).toBe(409); // the old words, still open on a phone
    expect((await send(good({ version: 2, hash: hashOf(next, 'he') }))).status).toBe(200);
    expect(db.tables.health_declarations).toHaveLength(2);
  });
  it.each<[string, Record<string, unknown>]>([
    ['no tick', { agreed: false }], ['nothing drawn', { signature: undefined }], ['not a picture', { signature: 'PHN2Zy8+' }], ['no name', { name: ' ' }], ['a question left open', { answers: { a: false } }], ['no language', { locale: 'fr' }], ['no request id', { requestId: 'x' }],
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
      ? Object.assign(from(table), { insert: async () => ({ error: refused }) }) : from(table))) as never);
    expect((await send(good())).status).toBe(500);
    expect(files.size).toBe(0); // read: no such row
    expect(JSON.stringify(log.mock.calls)).toContain('23514');
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/needs_note|רץ/);
    log.mockRestore();
  });
  it('one emoji or a NUL is not a name', async () => {
    expect((await send(good({ name: '🏃' }))).status).toBe(400);
    expect((await send(good({ name: 'ab\0c' }))).status).toBe(400);
  });
});

describe('who sees somebody else\'s', () => {
  /** ME: a yes, club. TRAINEE: a yes, academy. OTHER: all no. */
  const signAll = async () => {
    for (const [id, yes] of [[ME, true], [TRAINEE, true], [OTHER, false]] as const) {
      caller.current = { athleteId: id, role: 'runner' };
      expect((await send(good({ answers: { a: yes, b: false } }))).status).toBe(200);
    }
  };
  beforeEach(signAll);
  const answerWords = /שאלה|yes|answers|needs_note|outcome|טקסט/;

  it('the owner: everybody, one word each, no answer', async () => {
    caller.current = OWNER;
    const res = await staff();
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await res.json();
    expect(Object.fromEntries(body.members.map((m: { athleteId: string; status: string }) => [m.athleteId, m.status])))
      .toEqual({ [ME]: 'in_review', [TRAINEE]: 'in_review', [OTHER]: 'in_review', [NODATE]: 'birth_date_missing', [ADMIN]: 'missing', [ACADEMY]: 'missing' });
    expect(Object.keys(body.members[0]).sort()).toEqual(['athleteId', 'name', 'signedAt', 'status', 'validUntil', 'version']);
    expect(body.notShown).toBe(0);
    expect(JSON.stringify(body)).not.toMatch(answerWords);
  });
  it('the academy manager: academy members only, in the list and one by one', async () => {
    caller.current = MANAGER;
    const body = await (await staff()).json();
    expect(body.members.map((m: { athleteId: string }) => m.athleteId).sort()).toEqual([TRAINEE, NODATE].sort());
    expect((await one(TRAINEE)).status).toBe(200);
    expect((await one(ME)).status).toBe(404);
    expect(db.tables.health_declaration_opens).toHaveLength(1);
  });
  it('a manager opens one: the answers, and who opened is written without them', async () => {
    caller.current = OWNER;
    expect(await (await one(ME)).json()).toMatchObject({ status: 'in_review', signed: { answers: [{ id: 'a', yes: true }, { id: 'b', yes: false }] } });
    expect(db.tables.health_declaration_opens[0]).toMatchObject({ athlete_id: ME, opened_by: ADMIN, what: 'answers' });
    expect(JSON.stringify(db.tables.health_declaration_opens)).not.toMatch(/שאלה|yes|outcome|טקסט/);
    expect((await one(YOUTH)).status).toBe(404);
    expect((await one(ACADEMY)).status).toBe(404); // never signed
  });
  it('an opening that could not be written shows nothing', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => (t === 'health_declaration_opens' ? { insert: async () => ({ error: { code: '57014' } }) } : from(t))) as never);
    caller.current = OWNER;
    const res = await one(ME);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(answerWords);
    log.mockRestore();
  });
  it.each<[string, Caller]>([
    ['a club coach', { athleteId: ADMIN, role: 'coach' }], ['a member', { athleteId: OTHER, role: 'runner' }],
  ])('%s: neither the list nor one', async (_n, who) => {
    caller.current = who;
    expect((await staff()).status).toBe(403);
    expect((await one(ME)).status).toBe(403);
  });
  it.each<[string, Caller, string[]]>([
    ['a club coach: members outside the academy, with a yes and without one alike', { athleteId: ADMIN, role: 'coach' }, [ME, OTHER]],
    ['an academy coach: only a trainee of theirs', { athleteId: ACADEMY, role: 'academy_coach' }, [TRAINEE]],
    ['an academy coach of nobody', { athleteId: OTHER, role: 'academy_coach' }, []],
  ])('%s, in check, and nothing more', async (_n, who, ids) => {
    caller.current = who;
    const body = await (await coach()).json();
    expect(Object.keys(body)).toEqual(['inCheck', 'notFilled']);
    expect(body.notFilled).toEqual([]);
    expect(body.inCheck.map((m: { athleteId: string }) => m.athleteId).sort()).toEqual([...ids].sort());
    for (const m of body.inCheck) expect(Object.keys(m).sort()).toEqual(['athleteId', 'name']);
    expect(JSON.stringify(body)).not.toMatch(answerWords);
  });
  it('looked at: valid for everybody, and gone from the coach; only what the manager saw, and only by a manager', async () => {
    const review = (id: string, declarationId: unknown) => REVIEW(new Request('https://x.test/x', { method: 'POST', body: JSON.stringify({ declarationId }) }), { params: Promise.resolve({ athleteId: id }) });
    const id = db.tables.health_declarations.find((r) => r.athlete_id === ME)!.id;
    for (const role of ['coach', 'admin', 'academy_coach', 'runner']) {
      caller.current = { athleteId: ACADEMY, role };
      expect((await review(ME, id)).status, role).toBe(403);
    }
    caller.current = MANAGER;
    expect((await review(ME, id)).status).toBe(404); // not in the academy
    caller.current = OWNER;
    expect((await review(ME, uid())).status).toBe(409);
    expect(db.tables.health_declarations.some((r) => r.reviewed_at)).toBe(false);
    expect(await (await review(ME, id)).json()).toEqual({ status: 'valid', reason: null });
    expect(db.tables.health_declarations.find((r) => r.id === id)).toMatchObject({ reviewed_by: ADMIN });
    caller.current = { athleteId: ADMIN, role: 'coach' };
    expect((await (await coach()).json()).inCheck.map((m: { athleteId: string }) => m.athleteId)).toEqual([OTHER]);
    caller.current = { athleteId: ME, role: 'runner' };
    expect((await (await read()).json()).status).toBe('valid');
    await send(good({ answers: { a: true, b: false } })); // something changed: it waits again
    expect((await (await read()).json()).status).toBe('in_review');
  });
  it.each<[string, Caller]>([['a member', { athleteId: OTHER, role: 'runner' }], ['an admin', { athleteId: ADMIN, role: 'admin' }]])('%s is not answered on the coach list', async (_n, who) => {
    caller.current = who;
    expect((await coach()).status).toBe(403);
  });
  it('nobody while viewing as somebody else, and nobody with the switch off', async () => {
    caller.current = { ...OWNER, viewingAsBy: 'a@x.test' };
    expect([(await staff()).status, (await one(ME)).status]).toEqual([403, 403]);
    caller.current = { athleteId: ADMIN, role: 'coach', viewingAsBy: 'a@x.test' };
    expect((await coach()).status).toBe(403);
    flagOn.current = false;
    caller.current = OWNER;
    expect([(await staff()).status, (await one(ME)).status]).toEqual([404, 404]);
    caller.current = { athleteId: ADMIN, role: 'coach' };
    expect((await coach()).status).toBe(404);
  });
});

describe('the drawing and the PDF', () => {
  it('are kept in the private bucket, with their hashes on the row, and read by a link of a minute', async () => {
    const body = await (await send(good())).json();
    expect(body.signed.files).toEqual({ pdf: true, signature: true });
    const [row] = db.tables.health_declarations;
    expect([...files.keys()].sort()).toEqual([`health-declarations/${row.pdf_path}`, `health-declarations/${row.signature_path}`].sort());
    expect(files.get(`health-declarations/${row.pdf_path}`)!.subarray(0, 5).toString()).toBe('%PDF-');
    expect([row.pdf_sha256, row.signature_sha256].map((h) => String(h).length)).toEqual([64, 64]);
    const link = await file();
    expect(link.headers.get('cache-control')).toContain('no-store');
    expect(await link.json()).toEqual({ url: `https://files.test/${row.pdf_path}?for=60`, expiresIn: 60 });
    expect((await file('answers')).status).toBe(400);
    caller.current = { athleteId: OTHER, role: 'runner' };
    expect((await file()).status).toBe(404); // theirs, and they have none
  });
  it('a name the font cannot write: signed, with the drawing and no PDF', async () => {
    expect((await (await send(good({ name: 'Иван П' }))).json()).signed.files).toEqual({ pdf: false, signature: true });
    expect((await file()).status).toBe(404);
  });
  it.each([['upload', 'x', 500], ['upload', 'Bucket not found', 503]])('%s fails (%s): nothing is signed and nothing stays', async (on, message, status) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    storageError = { on, message };
    expect((await send(good())).status).toBe(status);
    expect([db.tables.health_declarations.length, files.size]).toEqual([0, 0]);
    log.mockRestore();
  });
  it.each<[string, boolean, number]>([['read back', false, 200], ['not read', true, 500]])('the answer to the write is lost, the row %s: the files stay', async (_n, blind, status) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const from = db.client.from.bind(db.client);
    let written = false;
    vi.spyOn(db.client, 'from').mockImplementation(((table: string) => {
      const q = from(table) as unknown as { insert: (r: unknown) => PromiseLike<unknown>; select: unknown };
      if (table !== 'health_declarations') return q;
      const insert = q.insert.bind(q);
      const lost = { code: '', message: 'TypeError: fetch failed' };
      if (written && blind) return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: lost }) }) }) };
      return Object.assign(q, { insert: async (r: unknown) => { await insert(r); written = true; return { error: lost }; } });
    }) as never);
    expect((await send(good())).status).toBe(status);
    expect([db.tables.health_declarations.length, files.size]).toEqual([1, 2]);
    log.mockRestore();
  });
  it('a manager gets the link and it is written down; a coach and a member do not', async () => {
    await send(good());
    caller.current = OWNER;
    expect((await oneFile(ME)).status).toBe(200);
    expect(db.tables.health_declaration_opens).toMatchObject([{ athlete_id: ME, opened_by: ADMIN, what: 'pdf' }]);
    caller.current = MANAGER;
    expect((await oneFile(ME)).status).toBe(404); // not in the academy
    for (const [role, status] of [['coach', 403], ['academy_coach', 404], ['runner', 403]] as const) {
      caller.current = { athleteId: ACADEMY, role };
      expect((await oneFile(ME)).status, role).toBe(status);
    }
    expect(db.tables.health_declaration_opens).toHaveLength(1);
  });
});

describe('the reminder', () => {
  const go = async () => {
    const sent: Array<[string, string]> = [];
    return { ...(await remindBeforeEnd(db.client as never, async (id, text) => { sent.push([id, text.he.body]); }, new Date('2028-12-10T10:00:00Z'))), sent };
  };
  const signed = async () => { await send(good({ answers: { a: true, b: false } })); db.tables.health_declarations[0].valid_until = '2028-12-31'; };
  it('once, in words with no answer in them', async () => {
    await signed();
    const first = await go();
    expect(first.sent.map(([id]) => id)).toEqual([ME]);
    expect(first.sent[0][1]).not.toMatch(/בבדיקה|שאלה|תשוב/);
    expect((await go()).sent).toEqual([]);
  });
  it('nobody while a switch is off, and nobody who renewed or left', async () => {
    await signed();
    flagOn.current = false;
    expect((await go()).sent).toEqual([]);
    flagOn.current = true;
    db.tables.athletes.find((a) => a.id === ME)!.status = 'removed';
    expect((await go()).sent).toEqual([]);
    db.tables.athletes.find((a) => a.id === ME)!.status = 'active';
    db.tables.health_declarations.push({ ...db.tables.health_declarations[0], id: uid(), signed_at: '2028-12-09T10:00:00Z', valid_until: '2030-12-09' });
    expect((await go()).sent).toEqual([]);
  });
});

describe('deleting', () => {
  it('the files go first; when they do not, the rows stay for the next try', async () => {
    await send(good());
    storageError = { on: 'remove', message: 'down' };
    expect(await eraseHealthDeclarations(db.client as never, ME)).toBe('health files: not removed');
    expect(db.tables.health_declarations).toHaveLength(1);
    storageError = null;
    expect(await eraseHealthDeclarations(db.client as never, ME)).toBeNull();
    expect([db.tables.health_declarations.length, files.size]).toEqual([0, 0]);
  });
  it('files the rows name are found in another folder too, as after a merge', async () => {
    await send(good());
    for (const k of ['signature_path', 'pdf_path']) {
      const row = db.tables.health_declarations[0];
      const old = String(row[k]);
      row[k] = old.replace(ME, OTHER);
      files.set(`health-declarations/${row[k]}`, files.get(`health-declarations/${old}`)!);
    }
    expect(files.size).toBe(4); // and two no row names, in the person's own folder
    expect(await eraseHealthDeclarations(db.client as never, ME)).toBeNull();
    expect(files.size).toBe(0);
  });
  describe('somebody who signed nothing', () => {
    const calls: string[] = [];
    const watch = (answer: () => Promise<unknown>) => {
      calls.length = 0;
      const op = (name: string) => () => { calls.push(name); return answer(); };
      (db.client as unknown as { storage: unknown }).storage = { from: () => ({ list: op('list'), remove: op('remove') }) };
    };
    it.each([['no table', []], ['the table of 466 only', ['athlete_id', 'version']]])('%s: the storage is not asked', async (_n, columns) => {
      db = createMemoryDb({ schema: { athletes: ATHLETES, ...(columns.length ? { health_declarations: columns } : {}) } });
      watch(async () => { throw new Error('down'); });
      expect(await eraseHealthDeclarations(db.client as never, ME)).toBeNull();
      expect(calls).toEqual([]);
    });
    it('is not held up by a storage that is down, or that never answers', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      watch(async () => ({ data: null, error: { message: 'down' } }));
      expect(await eraseHealthDeclarations(db.client as never, ME)).toBeNull();
      watch(async () => { throw new Error('down'); });
      expect(await eraseHealthDeclarations(db.client as never, ME)).toBeNull();
      expect(log).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(log.mock.calls)).not.toContain(ME);
      vi.useFakeTimers();
      watch(() => new Promise(() => {}));
      const waiting = eraseHealthDeclarations(db.client as never, ME);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await waiting).toBeNull();
      vi.useRealTimers();
      log.mockRestore();
    });
  });
  it('a file a row names, and a storage that never answers: it stops after a while', async () => {
    await send(good());
    (db.client as unknown as { storage: unknown }).storage = { from: () => ({ remove: () => new Promise(() => {}) }) };
    vi.useFakeTimers();
    const waiting = eraseHealthDeclarations(db.client as never, ME);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await waiting).toBe('health files: not removed');
    vi.useRealTimers();
    expect(db.tables.health_declarations).toHaveLength(1);
  });
  it('an admin\'s full delete stops before anything goes when the files stay', async () => {
    await send(good());
    storageError = { on: 'remove', message: 'down' };
    const before = JSON.stringify(db.tables);
    const res = await purgeAthlete(db.client as never, { id: ME, email: null, strava_athlete_id: null });
    expect(res.ok).toBe(false);
    expect(JSON.stringify(db.tables)).toBe(before);
  });
  it('takes only their own, and a missing table is not a failure', async () => {
    await send(good());
    caller.current = { athleteId: OTHER, role: 'runner' };
    await send(good());
    expect(await eraseHealthDeclarations(db.client as never, ME)).toBeNull();
    expect(db.tables.health_declarations.map((r) => r.athlete_id)).toEqual([OTHER]);
    expect([...files.keys()].every((k) => k.includes(OTHER)) && files.size).toBe(2);
    setup(false);
    expect(await eraseHealthDeclarations(db.client as never, ME)).toBeNull();
    expect(SUBJECT_COLUMNS).toContainEqual(['health_declarations', 'athlete_id']);
  });
});

it('ages and versions', () => {
  expect(ageOn('2008-12-27', '2026-12-26')).toBe(17);
  expect(ageOn('2008-12-26', '2026-12-26')).toBe(18);
  expect(ageOn(null, '2026-12-26')).toBeNull();
  expect([ageGate(null, '2026-12-26'), ageGate('2008-12-27', '2026-12-26'), ageGate('2008-12-26', '2026-12-26')]).toEqual(['birth_date_missing', 'minor', 'adult']);
});
it('statuses', () => {
  const row = { version: 1, outcome: 'signed' as const, valid_until: '2028-12-27' };
  expect(statusOf(null, 1, '2026-12-27')).toBe('missing');
  expect(statusOf(row, 1, '2028-12-27')).toBe('valid');
  expect(statusOf(row, 1, '2028-12-28')).toBe('expired');
  expect(statusOf(row, 2, '2026-12-28')).toBe('missing');
  const yes = { ...row, outcome: 'needs_note' as const };
  expect(statusOf(yes, 2, '2026-12-28')).toBe('in_review'); // a new text does not forget it
  expect(statusOf({ ...yes, reviewed_at: '2026-12-30T10:00:00Z' }, 1, '2026-12-31')).toBe('valid');
  expect(managerStatusOf(row, 1, '2026-12-28')).toEqual({ status: 'in_review', reason: 'new' });
  expect(managerStatusOf({ ...yes, approval: 'bring' }, 1, '2026-12-28').reason).toBe('awaiting_approval');
  expect(managerStatusOf({ ...row, reviewed_at: 'x' }, 1, '2026-12-28')).toEqual({ status: 'valid', reason: null });
  expect(managerStatusOf(yes, 1, '2028-12-28')).toEqual({ status: 'expired', reason: null });
  expect(validUntil('2026-12-27')).toBe('2028-12-27');
  expect(validUntil('2028-02-29')).toBe('2030-02-28');
});
it('the reminder: once, in the last 30 days, with no health word in it', () => {
  const at = (today: string, reminded_at: string | null = null) => reminderDue({ valid_until: '2028-12-31', reminded_at }, today);
  expect([at('2028-11-30'), at('2028-12-01'), at('2028-12-31'), at('2029-01-01'), at('2028-12-10', '2028-12-01T00:00:00Z')]).toEqual([false, true, true, false, false]);
  expect(reminderText('2028-12-31', '2028-12-01', 'he')).toEqual({ title: 'הצהרת הבריאות שלך פגה בעוד 30 יום', body: 'היא תקפה עד 31.12.2028. חתימה מחדש לוקחת בערך דקה.' });
});

it('"to my profile" opens the birth date on a page that is there', () => {
  const src = (p: string) => readFileSync(join(process.cwd(), 'src', p), 'utf8');
  const href = /href="(\/[^"]*profile[^"]*)"/.exec(src('app/health-declaration/page.tsx'))?.[1] ?? '';
  const url = new URL(href, 'https://x.test');
  expect(Object.fromEntries(url.searchParams)).toEqual({ tab: 'personalInfo', focus: 'birthDate' });
  // Reading it fails when the page is not there. Both words must still be known to it.
  expect(src(`app/(app)${url.pathname}/page.tsx`)).toMatch(/PROFILE_TAB_KEYS[^\n]*'personalInfo'/);
  expect(src('components/PersonalInfo.tsx')).toMatch(/PERSONAL_FOCUS_FIELDS = [^\n]*'birthDate'/);
});
