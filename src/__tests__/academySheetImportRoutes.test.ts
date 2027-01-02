import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { failingReads } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';
import { cleanRows, type ImportRow } from '@/lib/academy/sheet-import';

/**
 * The academy's file → the app, the server half, on an in-memory database: the preview writes
 * and sends nothing, the import opens cards that nobody hears about, an invitation is the
 * existing move-in invite (with the file's details on the row), and the trainee's confirmation
 * is the approval. Synthetic people only.
 */

let db: ReturnType<typeof createMemoryDb>;
/** This card's row times out. */
let unreadCard: string | null = null;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => failingReads(db.client, (t, calls) => t === 'academy_candidates' && !!unreadCard
    && calls.some(([m, a]) => m === 'eq' && a[0] === 'id' && a[1] === unreadCard)),
}));
const mail = vi.hoisted(() => ({ form: vi.fn(async (_p: unknown) => ({ ok: true })), admin: vi.fn(async () => ({ ok: true })), received: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/email', () => ({
  notifyAcademyExistingForm: (p: unknown) => mail.form(p),
  notifyAdminNewAcademyRegistration: () => mail.admin(),
  notifyAcademyFormReceived: () => mail.received(),
}));
const MANAGER = vi.hoisted(() => '00000000-0000-4000-8000-00000000aaaa');
const pair = vi.hoisted(() => vi.fn(async (_id: string, _c: string[]) => ({ ok: true })));
vi.mock('@/lib/academy/pairing-server', () => ({
  requireAcademyManager: async () => ({ denied: null, caller: { athleteId: MANAGER, email: 'manager@example.com', role: 'academy_manager', roles: ['academy_manager'], isStaff: true, isSuperUser: false } }),
  setPairCoaches: (id: string, c: string[]) => pair(id, c),
}));
const bulk = vi.hoisted(() => vi.fn(async (_req: unknown, _caller: unknown) => new Response(JSON.stringify({ results: [{ ok: true }] }))));
vi.mock('@/lib/academy/manage-server', () => ({ runBulk: (r: unknown, c: unknown) => bulk(r, c) }));
const accept = vi.hoisted(() => vi.fn(async (_id: string, _caller: unknown, _b: unknown) => new Response(JSON.stringify({ ok: true }))));
vi.mock('@/lib/academy/admit-server', () => ({ acceptAction: (id: string, c: unknown, b: unknown, o?: { mailTo?: (a: string | null) => void }) => { o?.mailTo?.('dvir@example.com'); return accept(id, c, b); } }));
const staffPush = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/notifications/staff', () => ({ academyManagerIds: async () => [], notifyStaff: () => staffPush() }));
vi.mock('@/lib/academy/link-server', async (orig) => ({ ...(await orig<object>()), likelyClubMember: async () => null }));
vi.mock('@/lib/academy/registration', () => ({ mayRegister: async () => true }));

const importRoute = await import('@/app/api/academy/import/route');
const register = await import('@/app/api/academy/register/route');

const COACH_Y = uid();
const COACH_S = uid();
const MEMBER = uid();
const BAND_5 = uid();

const call = (method: 'GET' | 'POST' | 'PATCH', body?: unknown) => {
  const req = new Request('http://x/api/academy/import', { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  return (method === 'GET' ? importRoute.GET(req) : method === 'POST' ? importRoute.POST(req) : importRoute.PATCH(req)).then((r) => r.json());
};

const row = (o: Partial<ImportRow> & { key: string; name: string }): ImportRow => ({
  submittedAt: null, email: null, phone: null, coachNick: null, staffNote: null, marked: false, age: null, city: null,
  heightCm: null, weightKg: null, shirtSize: null, shoeSize: null, requestedBand: null, goal: null, runningPast: null,
  achievements: null, medicalHistory: null, medicalDetails: null, hearAbout: null, strava: null, preference: null, sheetResults: null, ...o,
});

const ROWS: ImportRow[] = [
  row({ key: 'r2', name: 'דביר כהנא', email: 'dvir@example.com', phone: '0541234567', coachNick: 'יאיא', staffNote: 'אלדר · בפנים', marked: true,
    city: 'חיפה', heightCm: 186, weightKg: 77, shirtSize: 'L', shoeSize: '44.5', requestedBand: 5, medicalHistory: 'בריא לחלוטין',
    sheetResults: { '5k': 1500, '10k': 2760 } }),
  row({ key: 'r3', name: 'עומר וייס', coachNick: 'סהר' }),          // no email — but the club has an Omer Weiss
  row({ key: 'r4', name: 'נועה ברק', email: 'member@example.com' }), // already in the app by email
  row({ key: 'r5', name: 'גל שחר', email: 'carded@example.com' }),   // already on the funnel
  row({ key: 'r6', name: 'טל רון', coachNick: 'יאיא' }),             // no email, nobody
];

beforeEach(() => {
  mail.form.mockClear(); mail.admin.mockClear(); mail.received.mockClear(); pair.mockClear(); bulk.mockClear(); accept.mockClear(); staffPush.mockClear();
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'approved', 'status', 'onboarding_status', 'is_academy', 'created_at', 'strava_auth', 'role', 'extra_roles',
        'invite_token', 'academy_intake', 'height_cm', 'weight_kg', 'shirt_size', 'shoe_size', 'birth_date', 'gender', 'first_seen_at', 'last_seen_at', 'academy_band_id', 'group_id',
        'academy_training_since', 'academy_coach_id'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'athlete_id', 'invite_token', 'invited_at', 'accepted_at', 'archived_at', 'archived_reason', 'intake', 'created_at', 'updated_at'],
      academy_bands: ['id', 'name', 'band_number'],
      academy_candidate_events: ['candidate_id', 'stage', 'recorded_by', 'note'],
    },
    unique: { academy_candidate_events: [['candidate_id', 'stage']], academy_candidates: [['athlete_id']] },
    defaults: { athletes: () => ({ id: uid() }), academy_candidates: () => ({ id: uid(), created_at: new Date().toISOString() }) },
  });
  const a = (o: Record<string, unknown>) => ({ coach_id: COACH_ID, email: null, phone: null, approved: true, status: 'active', onboarding_status: null, is_academy: false,
    created_at: '2026-01-01', strava_auth: null, role: 'runner', extra_roles: [], academy_intake: null, first_seen_at: null, ...o });
  db.tables.athletes.push(
    a({ id: COACH_Y, name: 'Yair Gabbay', role: 'coach', extra_roles: ['academy_coach'] }),
    a({ id: COACH_S, name: 'Sahar Azar', role: 'academy_coach' }),
    a({ id: MEMBER, name: 'Omer Weiss' }),
    a({ id: uid(), name: 'Noa Barak', email: 'member@example.com' }),
  );
  db.tables.academy_bands.push({ id: BAND_5, name: 'סאב 3:20', band_number: 5 });
  db.tables.academy_candidates.push({ id: uid(), name: 'גל', email: 'carded@example.com', source: 'form', athlete_id: null, invited_at: null, accepted_at: null, archived_at: null, intake: null });
});

describe('preview — who each row already is, nothing written or sent', () => {
  it('ready, no email, in the app, a club member across scripts, already on the funnel', async () => {
    const before = JSON.stringify(db.tables);
    const p = await call('POST', { action: 'preview', rows: ROWS });
    expect(p.ready).toEqual(['r2']);
    const kind = Object.fromEntries(p.needs.map((n: { key: string; kind: string }) => [n.key, n.kind]));
    expect(kind).toEqual({ r3: 'club_member', r4: 'in_app', r5: 'has_card', r6: 'no_email' });
    expect(p.needs.find((n: { key: string }) => n.key === 'r3')).toMatchObject({ athleteId: MEMBER, member: true });
    expect(p.coaches.map((c: { name: string }) => c.name)).toEqual(['Sahar Azar', 'Yair Gabbay']);
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(mail.form).not.toHaveBeenCalled();
  });
});

describe('commit — one card per row, NOT invited, nobody told', () => {
  it('opens the cards with the prefill, the results and the staff block; links the club member; skips', async () => {
    const r = await call('POST', { action: 'commit', rows: ROWS, coachMap: { 'יאיא': COACH_Y, 'סהר': COACH_S }, links: { r3: MEMBER }, skip: ['r4', 'r5'] });
    expect(r).toEqual({ created: 2, linked: 1, skipped: 2, alreadyThere: 0, unsure: [] });
    const cards = db.tables.academy_candidates.filter((c) => c.source === 'import');
    expect(cards).toHaveLength(3);
    for (const c of cards) expect(c.invited_at ?? null).toBeNull();
    const dvir = cards.find((c) => c.email === 'dvir@example.com')!;
    expect(dvir.intake.imported).toMatchObject({ city: 'חיפה', height: 186, shirtSize: 'L' });
    expect(dvir.intake.sheet_results).toEqual({ '5k': 1500, '10k': 2760 });
    expect(dvir.intake._import).toMatchObject({ coachIds: [COACH_Y], requestedBandId: BAND_5, staffNote: 'אלדר · בפנים', importedBy: { athleteId: MANAGER } });
    expect(cards.find((c) => c.name === 'עומר וייס')!.athlete_id).toBe(MEMBER);
    expect(mail.form).not.toHaveBeenCalled();
    expect(pair).not.toHaveBeenCalled();
  });
  it('a column the parser would never keep cannot be stored through a hand-made request', async () => {
    await call('POST', { action: 'commit', rows: [{ ...ROWS[0], bloodTests: 'SECRET-BLOOD', instagram: 'SECRET-IG', familyStatus: 'SECRET-FAM' }], coachMap: {}, links: {}, skip: [] });
    const all = JSON.stringify(db.tables.academy_candidates);
    for (const s of ['SECRET-BLOOD', 'SECRET-IG', 'SECRET-FAM']) expect(all).not.toContain(s);
  });
});

describe('the same file again (R24-03)', () => {
  const again = (over: object = {}) => call('POST', { action: 'commit', rows: ROWS, coachMap: {}, links: { r3: MEMBER }, skip: ['r4', 'r5'], ...over });
  const cards = () => db.tables.academy_candidates;

  it('opens no second card, and says who was there and who only looks like somebody', async () => {
    await again();
    const before = JSON.stringify(cards());
    expect(await again()).toEqual({ created: 0, linked: 0, skipped: 5, alreadyThere: 2, unsure: [{ key: 'r6', name: 'טל רון', why: 'same_name' }] });
    expect(JSON.stringify(cards())).toBe(before);
  });
  it('a save that stopped half way: the second press opens only what is missing', async () => {
    await again({ skip: ['r4', 'r5', 'r3', 'r6'] });
    expect(await again()).toMatchObject({ created: 1, linked: 1, alreadyThere: 1, unsure: [] });
    expect(cards()).toHaveLength(4);
  });
  it('a card on the account, with no email of its own, is found through the account', async () => {
    const noa = db.tables.athletes.find((a) => a.email === 'member@example.com')!;
    cards().push({ id: uid(), name: 'N', email: null, phone: null, source: 'form', athlete_id: noa.id, archived_at: null });
    expect(await again({ rows: [ROWS[2]], skip: [] })).toMatchObject({ created: 0, alreadyThere: 1 });
  });
  it('by phone, however it is written; and two people on one phone are not decided here', async () => {
    cards().push({ id: uid(), name: 'D', email: null, phone: '+972-54-123-4567', source: 'form', athlete_id: null, archived_at: null });
    expect(await again({ rows: [ROWS[0]], skip: [] })).toMatchObject({ created: 0, alreadyThere: 1 });
    cards().at(-1)!.email = 'mother@example.com';
    expect(await again({ rows: [ROWS[0]], skip: [] })).toMatchObject({ created: 0, alreadyThere: 0, unsure: [{ key: 'r2', why: 'same_phone' }] });
  });
  it('one person twice in the file gets one card', async () => {
    expect(await again({ rows: [ROWS[0], { ...ROWS[0], key: 'r9' }], skip: [] })).toMatchObject({ created: 1, alreadyThere: 1 });
  });
  it('a card in the archive holds its account: left out and reported; with no account it does not count', async () => {
    cards().push({ id: uid(), name: 'x', email: null, phone: null, source: 'import', athlete_id: MEMBER, archived_at: '2026-01-01' });
    cards().push({ id: uid(), name: 'y', email: 'dvir@example.com', phone: null, source: 'import', athlete_id: null, archived_at: '2026-01-01' });
    expect(await again({ rows: [ROWS[0], ROWS[1]] })).toMatchObject({ created: 1, linked: 0, unsure: [{ key: 'r3', why: 'archived' }] });
  });
  it('the cards could not be read: nothing is written, and it is an error', async () => {
    const from = db.client.from.bind(db.client);
    const inserted = vi.fn();
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t) as any;
      if (t !== 'academy_candidates') return q;
      q.insert = inserted;
      q.select = () => ({ order: () => ({ range: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) });
      return q;
    }) as never);
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect(await again()).toEqual({ error: 'Failed' });
    expect(inserted).not.toHaveBeenCalled();
  });
});

describe('invite — the move-in invitation, per person', () => {
  const commitAll = () => call('POST', { action: 'commit', rows: cleanRows(ROWS), coachMap: { 'יאיא': COACH_Y, 'סהר': COACH_S }, links: { r3: MEMBER }, skip: ['r4', 'r5'] });

  it('mails nobody, presets the coach, and puts the file\'s details on the row', async () => {
    await commitAll();
    const card = db.tables.academy_candidates.find((c) => c.email === 'dvir@example.com')!;
    const r = await call('POST', { action: 'invite', cardIds: [card.id] });
    expect(r.results).toEqual([{ cardId: card.id, ok: true, emailed: false }]);
    const athlete = db.tables.athletes.find((x) => x.email === 'dvir@example.com')!;
    expect(athlete).toMatchObject({ approved: false, onboarding_status: 'academy_pending', is_academy: true, height_cm: 186, weight_kg: 77, shirt_size: 'L', shoe_size: '44.5' });
    expect(athlete.academy_intake).toEqual({ sheet_results: { '5k': 1500, '10k': 2760 } });
    expect(pair).toHaveBeenCalledWith(athlete.id, [COACH_Y]);
    const after = db.tables.academy_candidates.find((c) => c.id === card.id)!;
    expect(after).toMatchObject({ source: 'existing', athlete_id: athlete.id, invited_at: expect.any(String) });
    expect(after.invite_token).toMatch(/^[0-9a-f]{32}$/);
    expect(after.intake._import.invitedBy).toEqual({ athleteId: MANAGER, email: 'manager@example.com' });
    expect(db.tables.academy_candidates.filter((c) => c.athlete_id === athlete.id)).toHaveLength(1); // the import's card, not a second one
    expect(mail.form).not.toHaveBeenCalled();
  });
  it('the invitation failed while the person sent the form: their answers stay, and only the mark of who chose them goes', async () => {
    await call('POST', { action: 'commit', rows: ROWS, coachMap: {}, links: {}, skip: [] });
    const card = db.tables.academy_candidates.find((c) => c.email === 'dvir@example.com')!;
    const from = db.client.from.bind(db.client);
    let chosen: unknown;
    db.client.from = ((t: string) => {
      const q = from(t);
      if (t === 'athletes') q.insert = (() => {
        chosen = card.intake._import.invitedBy;
        card.intake = { ...card.intake, medicalHistory: 'sent meanwhile' };
        const no: unknown = new Proxy({}, { get: (_x, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) : () => no) });
        return no;
      }) as never;
      return q;
    }) as never;
    expect((await call('POST', { action: 'invite', cardIds: [card.id] })).results[0]).toMatchObject({ ok: false });
    expect(chosen).toEqual({ athleteId: MANAGER, email: 'manager@example.com' });
    expect(card.intake.medicalHistory).toBe('sent meanwhile');
    expect(card.intake._import).not.toHaveProperty('invitedBy');
    expect(card.intake.sheet_results).toEqual({ '5k': 1500, '10k': 2760 });
  });
  it('a club member the import linked is moved in as one — no second account', async () => {
    await commitAll();
    const card = db.tables.academy_candidates.find((c) => c.athlete_id === MEMBER)!;
    const r = await call('POST', { action: 'invite', cardIds: [card.id] });
    expect(r.results[0]).toMatchObject({ ok: true, moved: true });
    expect(bulk).toHaveBeenCalledWith(expect.objectContaining({ action: 'add', existing: true, athleteIds: [MEMBER], coachIds: [COACH_S] }), expect.anything());
    expect(db.tables.athletes.filter((x) => x.name === 'Omer Weiss')).toHaveLength(1);
    expect(mail.form).not.toHaveBeenCalled();
  });
  it('no email: refused, and the address can be added', async () => {
    await commitAll();
    const card = db.tables.academy_candidates.find((c) => c.name === 'טל רון')!;
    expect((await call('POST', { action: 'invite', cardIds: [card.id] })).results[0]).toMatchObject({ ok: false, error: 'no_email' });
    expect(await call('PATCH', { cardId: card.id, email: 'Tal@Example.com' })).toEqual({ ok: true, email: 'tal@example.com' });
    expect((await call('POST', { action: 'invite', cardIds: [card.id] })).results[0]).toMatchObject({ ok: true });
  });
  it('a card that could not be read is not "not found": it says so, and the others are still invited', async () => {
    await commitAll();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const dvir = db.tables.academy_candidates.find((c) => c.email === 'dvir@example.com')!;
    const tal = db.tables.academy_candidates.find((c) => c.name === 'טל רון')!;
    unreadCard = tal.id;
    try {
      expect((await call('POST', { action: 'invite', cardIds: [tal.id, dvir.id, uid()] })).results).toEqual([
        { cardId: tal.id, ok: false, error: 'read_failed' },
        { cardId: dvir.id, ok: true, emailed: false },
        { cardId: expect.any(String), ok: false, error: 'not_found' },
      ]);
      const saved = await importRoute.PATCH(new Request('http://x/api/academy/import', { method: 'PATCH', body: JSON.stringify({ cardId: tal.id, email: 'tal@example.com' }) }));
      expect(saved.status).toBe(500);
      expect(tal.email ?? null).toBeNull();
    } finally { unreadCard = null; }
  });
  it('never twice', async () => {
    await commitAll();
    const card = db.tables.academy_candidates.find((c) => c.email === 'dvir@example.com')!;
    await call('POST', { action: 'invite', cardIds: [card.id] });
    expect((await call('POST', { action: 'invite', cardIds: [card.id] })).results[0]).toMatchObject({ ok: false, error: 'already_invited' });
    expect(mail.form).not.toHaveBeenCalled();
  });
});

describe('the trainee confirms — and that is the approval', () => {
  it('the prefill, without anything staff-only; the answers on the row; accepted as the inviter', async () => {
    await call('POST', { action: 'commit', rows: ROWS, coachMap: { 'יאיא': COACH_Y }, links: {}, skip: ['r3', 'r4', 'r5', 'r6'] });
    const card = db.tables.academy_candidates.find((c) => c.email === 'dvir@example.com')!;
    await call('POST', { action: 'invite', cardIds: [card.id] });
    const token = db.tables.academy_candidates.find((c) => c.id === card.id)!.invite_token;

    const pre = await (await register.GET(new Request(`http://x/api/academy/register?i=${token}`))).json();
    expect(pre.prefill).toMatchObject({ existing: true, imported: true, email: 'dvir@example.com', fields: { city: 'חיפה', height: '186', shirtSize: 'L' } });
    const seen = JSON.stringify(pre);
    for (const hidden of ['אלדר', 'בפנים', 'Yair', '_import', 'sheet_results']) expect(seen).not.toContain(hidden);

    const res = await register.POST(new Request('http://x/api/academy/register', {
      method: 'POST', headers: { 'x-forwarded-for': '1.2.3.4' },
      body: JSON.stringify({ name: 'דביר כהנא', email: 'dvir@example.com', phone: '0541234567', inviteToken: token,
        intake: { firstName: 'דביר', lastName: 'כהנא', city: 'חיפה', height: '187', weight: '76', birthDate: '1995-03-04', gender: 'גבר', stillHealthy: 'כן', medicalHistory: 'בריא לחלוטין', shirtSize: 'L', shoeSize: '44.5' } }),
    }));
    expect(res.status).toBe(200);
    const athlete = db.tables.athletes.find((x) => x.email === 'dvir@example.com')!;
    expect(athlete).toMatchObject({ height_cm: 187, weight_kg: 76, birth_date: '1995-03-04', gender: 'male', shirt_size: 'L', shoe_size: '44.5' });
    expect(athlete.academy_intake.sheet_results).toEqual({ '5k': 1500, '10k': 2760 }); // the coach's, kept
    expect(athlete.academy_intake.firstName).toBe('דביר');
    const after = db.tables.academy_candidates.find((c) => c.id === card.id)!;
    expect(after.intake._import).toBeTruthy();
    expect(after.intake.sheet_results).toEqual({ '5k': 1500, '10k': 2760 });
    expect(accept).toHaveBeenCalledWith(card.id, expect.objectContaining({ athleteId: MANAGER, role: 'academy_manager' }), {});
    // No "waiting for your approval" — the accept sends the install mail and tells the coach.
    expect(mail.admin).not.toHaveBeenCalled();
    expect(mail.received).not.toHaveBeenCalled();
    expect(staffPush).not.toHaveBeenCalled();
  });
  it.each([
    ['went', { ok: true, email: { ok: true } }, true],
    ['did not go', { ok: true, email: { ok: false, error: 'x' } }, false],
    ['was not tried', { ok: true, email: null }, false],
  ])('the install mail %s, and the accept says so', async (_n, body, mailed) => {
    await call('POST', { action: 'commit', rows: ROWS, coachMap: { 'יאיא': COACH_Y }, links: {}, skip: ['r3', 'r4', 'r5', 'r6'] });
    const card = db.tables.academy_candidates.find((c) => c.email === 'dvir@example.com')!;
    await call('POST', { action: 'invite', cardIds: [card.id] });
    accept.mockResolvedValueOnce(new Response(JSON.stringify(body)));
    const { acceptImported } = await import('@/lib/academy/sheet-import-server');
    expect(await acceptImported(db.client as never, card.id)).toEqual({ accepted: true, mailed, to: 'dvir@example.com' });
  });
  it('a typed address alone: one answer for every address, and nothing new is opened or sent', async () => {
    const accepted = '2026-11-18T18:06:50Z';
    const person = (email: string, over: object) => { const id = uid(); db.tables.athletes.push({ id, coach_id: COACH_ID, name: 'x', email, approved: true, status: 'active', onboarding_status: 'active', is_academy: true, invite_token: null, academy_intake: null, ...over }); return id; };
    const in1 = person('in1@example.com', {}), in2 = person('in2@example.com', { onboarding_status: 'academy_pending', last_seen_at: accepted });
    for (const [athlete_id, email] of [[in1, 'in1@example.com'], [in2, 'in2@example.com']]) db.tables.academy_candidates.push({ id: uid(), name: 'x', email, source: 'existing', athlete_id, invite_token: athlete_id === in1 ? 'c'.repeat(32) : 'd'.repeat(32), invited_at: accepted, accepted_at: accepted, archived_at: null, intake: null });
    const send = async (email: string, ip: string, more: object = {}) => {
      const res = await register.POST(new Request('http://x/api/academy/register', { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify({ name: 'Plain Person', email, intake: { firstName: 'Plain', medicalHistory: 'בריא לחלוטין' }, ...more }) }));
      return [res.status, await res.text()];
    };
    const cards = db.tables.academy_candidates.length, people = JSON.stringify(db.tables.athletes);
    const said = [await send('in1@example.com', '1.2.4.1'), await send('in2@example.com', '1.2.4.2')];
    expect(db.tables.academy_candidates).toHaveLength(cards);
    expect(JSON.stringify(db.tables.athletes)).toBe(people);
    expect([mail.admin, mail.received, staffPush, accept].map((m) => m.mock.calls.length)).toEqual([0, 0, 0, 0]);
    said.push(await send('brand-new@example.com', '1.2.4.3'));
    expect(said).toEqual(Array(3).fill([200, JSON.stringify({ success: true })]));
    // The holder of the card's own link still hears it.
    expect(await send('in1@example.com', '1.2.4.4', { inviteToken: 'c'.repeat(32) })).toEqual([200, JSON.stringify({ success: true, alreadyIn: true })]);
  });
  describe('a link older than its 30 days', () => {
    const OLD = 'e'.repeat(32), DAY = 86_400_000;
    let ip = 0;
    const send = (email: string, more: object = {}) => register.POST(new Request('http://x/api/academy/register', { method: 'POST', headers: { 'x-forwarded-for': `1.2.5.${++ip}` },
      body: JSON.stringify({ name: 'Plain Person', email, phone: '0541112222', intake: { firstName: 'Plain', medicalHistory: 'בריא לחלוטין' }, ...more }) })).then(async (r) => [r.status, await r.json()]);
    /** Card A, whose link it is, and card B: both from the academy's file, both invited by a manager. */
    const two = (days: number, archived = false) => {
      const by = { _import: { invitedBy: { athleteId: MANAGER, email: 'manager@example.com' } } };
      const A = uid(), B = uid(), rowA = uid();
      db.tables.athletes.push({ id: rowA, coach_id: COACH_ID, name: 'A', email: 'card-a@example.com', approved: false, status: 'invited', onboarding_status: 'academy_pending', is_academy: true, invite_token: null, academy_intake: null });
      const base = { source: 'existing', accepted_at: null, archived_reason: null, phone: null };
      db.tables.academy_candidates.push(
        { ...base, id: A, name: 'A', email: 'card-a@example.com', athlete_id: rowA, invite_token: OLD, invited_at: new Date(Date.now() - days * DAY).toISOString(), archived_at: archived ? new Date().toISOString() : null, intake: by },
        { ...base, id: B, name: 'B', email: 'card-b@example.com', athlete_id: null, invite_token: 'f'.repeat(32), invited_at: new Date().toISOString(), archived_at: null, intake: by },
      );
      return { A, B, card: (id: string) => db.tables.academy_candidates.find((c) => c.id === id)! };
    };
    const rowOf = (email: string) => db.tables.athletes.filter((x) => x.email === email);
    const nobodyIn = () => {
      expect(accept).not.toHaveBeenCalled();
      expect(db.tables.academy_candidates.filter((c) => c.accepted_at && [OLD, 'f'.repeat(32)].includes(c.invite_token as string))).toEqual([]);
      expect(db.tables.athletes.filter((x) => x.onboarding_status === 'academy_pending' && x.approved)).toEqual([]);
    };
    it.each([false, true])('of card A, with the address of card B, sent twice (A archived: %s): the same as with no link, and A is as it was', async (archived) => {
      const strip = (x: Record<string, unknown>) => { const { athlete_id, updated_at: _u, id: _i, created_at: _c, invite_token: _t, invited_at: _v, ...rest } = x; return { ...rest, linked: !!athlete_id }; };
      const typed = two(40, archived);
      await send('card-b@example.com'); await send('card-b@example.com');
      const ordinary = [strip(typed.card(typed.B)), rowOf('card-b@example.com').map(strip)];
      db.tables.athletes = db.tables.athletes.filter((x) => !['card-a@example.com', 'card-b@example.com'].includes(x.email as string));
      db.tables.academy_candidates = db.tables.academy_candidates.filter((c) => ![typed.A, typed.B].includes(c.id as string));

      const { A, B, card } = two(40, archived);
      const before = JSON.stringify([card(A), rowOf('card-a@example.com')]);
      for (let i = 0; i < 2; i++) {
        expect(await send('card-b@example.com', { inviteToken: OLD })).toEqual([200, { success: true }]);
        expect(JSON.stringify([card(A), rowOf('card-a@example.com')])).toBe(before);
        expect(card(B).athlete_id).toBe(rowOf('card-b@example.com')[0].id);
        nobodyIn();
      }
      expect([strip(card(B)), rowOf('card-b@example.com').map(strip)]).toEqual(ordinary);
    });
    it.each([false, true])('with an address nobody has (A archived: %s): A is as it was, nobody is let in', async (archived) => {
      const { A, card } = two(40, archived);
      const before = JSON.stringify([card(A), rowOf('card-a@example.com')]);
      for (let i = 0; i < 2; i++) expect(await send('unused@example.com', { inviteToken: OLD })).toEqual([200, { success: true }]);
      expect(JSON.stringify([card(A), rowOf('card-a@example.com')])).toBe(before);
      expect(rowOf('unused@example.com')).toHaveLength(1);
      nobodyIn();
    });
    it('with the address of its own card: its own card is accepted, as before', async () => {
      const { A } = two(40);
      expect((await send('card-a@example.com', { inviteToken: OLD }))[1]).toMatchObject({ success: true, letIn: true });
      expect(accept.mock.calls.map((c) => c[0])).toEqual([A]);
    });
    it('a link in its 30 days, with another address, sent twice: saved and not let in, and card B is as it was; then its own address is let in', async () => {
      const { A, B, card } = two(3);
      const before = JSON.stringify(card(B));
      for (let i = 0; i < 2; i++) {
        expect(await send('card-b@example.com', { inviteToken: OLD })).toEqual([200, { success: true, letIn: false }]);
        nobodyIn();
        expect(card(A)).toMatchObject({ email: 'card-a@example.com', phone: '0541112222' });
        expect(JSON.stringify(card(B))).toBe(before);
      }
      expect(mail.admin).toHaveBeenCalled();
      expect((await send('card-a@example.com', { inviteToken: OLD }))[1]).toMatchObject({ success: true, letIn: true });
      expect(accept.mock.calls.map((c) => c[0])).toEqual([A]);
    });
  });
  it('an ordinary move-in card is not auto-accepted', async () => {
    const athleteId = uid();
    db.tables.athletes.push({ id: athleteId, coach_id: COACH_ID, name: 'x', email: 'plain@example.com', approved: false, status: 'invited', onboarding_status: 'academy_pending', is_academy: true, invite_token: 'a'.repeat(32), academy_intake: null });
    const token = 'b'.repeat(32);
    db.tables.academy_candidates.push({ id: uid(), name: 'x', email: 'plain@example.com', source: 'existing', athlete_id: athleteId, invite_token: token, invited_at: new Date().toISOString(), accepted_at: null, archived_at: null, intake: null });
    await register.POST(new Request('http://x/api/academy/register', { method: 'POST', headers: { 'x-forwarded-for': '1.2.3.5' },
      body: JSON.stringify({ name: 'Plain Person', email: 'plain@example.com', inviteToken: token, intake: { firstName: 'Plain', medicalHistory: 'בריא לחלוטין' } }) }));
    expect(accept).not.toHaveBeenCalled();
    expect(mail.admin).toHaveBeenCalledTimes(1);
  });
});

describe('the board — where each one is', () => {
  it('not invited, invited; the staff note stays staff-side', async () => {
    await call('POST', { action: 'commit', rows: ROWS, coachMap: { 'יאיא': COACH_Y }, links: {}, skip: ['r3', 'r4', 'r5'] });
    const card = db.tables.academy_candidates.find((c) => c.email === 'dvir@example.com')!;
    await call('POST', { action: 'invite', cardIds: [card.id] });
    const b = await call('GET');
    const by = Object.fromEntries(b.rows.map((r: { name: string; stage: string }) => [r.name, r]));
    expect(by['דביר כהנא']).toMatchObject({ stage: 'invited', coachNames: ['Yair Gabbay'], requestedBand: 5, marked: true, hasResults: true });
    expect(by['דביר כהנא'].formUrl).toMatch(/\/academy-register\?i=[0-9a-f]{32}$/); // staff send it themselves
    expect(by['טל רון']).toMatchObject({ stage: 'not_invited', email: null, formUrl: null });
    expect(await call('POST', { action: 'remind' })).toMatchObject({ error: 'form_mail_off' });
  });
});
