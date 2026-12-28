// Every admin delete that removes the person's row erases what the member's own deletion erases about a youth: the under-21 form (health answers,
// a parent's details), which has no athlete_id and is found by the address only. The real routes, an in-memory DB. FIXTURE only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'name', 'birth_date', 'coach_id', 'approved', 'onboarding_status', 'email', 'role', 'status', 'extra_roles', 'is_super_user', 'strava_athlete_id', 'academy_coach_id', 'removed_at', 'garmin_auth', 'strava_auth'],
  push_subscriptions: ['id', 'athlete_id'],
  practice_presence: ['id', 'athlete_id', 'marked_by'],
  shoes: ['id', 'athlete_id'], coaches: ['id', 'email'], athlete_activities: ['id', 'athlete_id'], workout_deliveries: ['id', 'athlete_id'],
  u21_registrations: ['id', 'email', 'first_name', 'last_name', 'birth_date', 'guardian_name', 'guardian_phone', 'flag_chest_pain', 'intake'],
  youth_health: ['athlete_id', 'notes'],
  youth_guardian_consent: ['id', 'athlete_id', 'guardian_phone'],
  youth_messages: ['id', 'athlete_id', 'body'],
  result_approvals: ['id', 'athlete_id'],
  health_declarations: ['id', 'athlete_id', 'signature_path', 'pdf_path'],
};
const FORM = { first_name: 'Dana', guardian_name: 'Parent', guardian_phone: '052', flag_chest_pain: true, intake: { injuries: 'x' } };
let users: Array<{ id: string; email: string }> = [];
let db = createMemoryDb({ schema: SCHEMA });
const caller = { athleteId: 'boss', email: 'boss@example.test', isStaff: true, isSuperUser: true, canApprove: true, role: 'admin', roles: ['admin'] };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller }), requireAdminCaller: async () => ({ denied: null, caller }), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireStaff: async () => ({ denied: null, user: caller }), requireSession: async () => ({ ok: true, user: caller }) }));

const { POST } = await import('@/app/api/admin/people/delete/route');
const send = async (body: object) => {
  const r = await POST(new Request('http://x/api/admin/people/delete', { method: 'POST', body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};
const full = () => send({ athleteId: ME, mode: 'full', confirmName: 'Dana' });
/** The other two doors: DELETE ?id= */
const by = (path: string) => async () => {
  const { DELETE } = path === 'admin/users' ? await import('@/app/api/admin/users/route') : await import('@/app/api/athletes/route');
  const r = await DELETE(new Request(`http://x/api/${path}?id=${ME}`, { method: 'DELETE' }));
  return { status: r.status, body: await r.json() };
};
const DOORS: Array<[string, () => Promise<{ status: number; body: { error?: string; code?: string; youthForms?: number; removed?: Record<string, number> } }>]> = [
  ['people/delete, full', full], ['DELETE admin/users', by('admin/users')], ['DELETE athletes', by('athletes')],
];
const forms = () => db.tables.u21_registrations.map((r) => r.id);
/** Every call of one kind on one table fails; `when` narrows it by the call's own arguments. */
const refuse = (table: string, error: { code: string; message: string }, op: 'delete' | 'select' = 'delete', when: (...a: unknown[]) => boolean = () => true) => {
  const from = db.client.from.bind(db.client);
  (db.client as unknown as { from: unknown }).from = (t: string) => {
    const q = from(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
    if (t !== table) return q;
    const real = q[op].bind(q);
    q[op] = (...a) => {
      if (!when(...a)) return real(...a);
      const dead: unknown = new Proxy({}, { get: (_x, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error }).then(ok) : () => dead) });
      return dead;
    };
    return q;
  };
};
const TIMEOUT = { code: '57014', message: 'timeout' };

beforeEach(() => {
  for (const m of ['log', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  users = [{ id: 'login', email: 'dana@example.test' }];
  db = createMemoryDb({ schema: SCHEMA });
  (db.client as unknown as { auth: unknown }).auth = { admin: { listUsers: async () => ({ data: { users }, error: null }), deleteUser: async (id: string) => { users = users.filter((u) => u.id !== id); return { error: null }; } } };
  db.tables.athletes.push(
    { id: ME, name: 'Dana', email: 'dana@example.test', role: 'runner', status: 'active', coach_id: COACH_ID },
    { id: OTHER, name: 'Gil', email: 'gil@example.test', role: 'runner', status: 'active', coach_id: COACH_ID },
  );
  db.tables.shoes.push({ id: 's1', athlete_id: ME });
  db.tables.u21_registrations.push(
    { id: 'u1', email: 'Dana@example.test', ...FORM },
    { id: 'u2', email: 'gil@example.test', ...FORM },
    { id: 'u3', email: 'dana@example.test.il', ...FORM },
  );
  for (const id of [ME, OTHER]) {
    db.tables.youth_health.push({ athlete_id: id, notes: 'n' });
    db.tables.youth_guardian_consent.push({ id: `g-${id}`, athlete_id: id, guardian_phone: '052' });
    db.tables.youth_messages.push({ id: `m-${id}`, athlete_id: id, body: 'hi' });
  }
});

describe('POST /api/admin/people/delete, full: youth data', () => {
  it('the under-21 form goes, by the address in any case, with the health answers, consent and messages; nobody else\'s', async () => {
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await full()).status).toBe(200);
    const lines = said.mock.calls.flat().join(' ');
    said.mockRestore();
    expect(lines).toContain(`[people/delete] boss PURGED ${ME}:`);
    expect(lines).not.toMatch(/Dana|@/);
    expect(forms()).toEqual(['u2', 'u3']);
    for (const t of ['youth_health', 'youth_guardian_consent', 'youth_messages']) expect([t, db.tables[t].map((r) => r.athlete_id)]).toEqual([t, [OTHER]]);
    expect(db.tables.athletes.map((a) => a.id)).toEqual([OTHER]);
  });

  it('a form that could not be erased stops the deletion with the person still there, so it can be pressed again', async () => {
    refuse('u21_registrations', { code: '57014', message: 'timeout' });
    expect((await full()).status).toBe(500);
    expect(db.tables.athletes.map((a) => a.id)).toEqual([ME, OTHER]);
    expect(db.tables.shoes).toHaveLength(1);
  });

  it('a table that is not there yet holds nothing: the deletion goes on', async () => {
    refuse('u21_registrations', { code: 'PGRST205', message: 'no table' }, 'select');
    expect((await full()).status).toBe(200);
    expect(db.tables.athletes.map((a) => a.id)).toEqual([OTHER]);
  });

  it('a person with no address deletes nobody\'s form', async () => {
    db.tables.athletes[0].email = null;
    expect((await full()).status).toBe(200);
    expect(forms()).toEqual(['u1', 'u2', 'u3']);
  });

  it('a wrong name, and a soft removal, erase nothing', async () => {
    expect((await send({ athleteId: ME, mode: 'full', confirmName: 'Dan' })).status).toBe(400);
    expect((await send({ athleteId: ME, mode: 'soft' })).status).toBe(200);
    expect(forms()).toEqual(['u1', 'u2', 'u3']);
    expect(db.tables.youth_health).toHaveLength(2);
  });
});

describe.each(DOORS)('%s', (_door, press) => {
  it('erases the under-21 form with the person, and says how many', async () => {
    const r = await press();
    expect(r.status).toBe(200);
    expect(r.body.removed?.u21_registrations ?? r.body.youthForms).toBe(1);
    expect(forms()).toEqual(['u2', 'u3']);
    expect(db.tables.athletes.map((a) => a.id)).toEqual([OTHER]);
  });

  it('stops with the person and their login still there when the form could not be erased', async () => {
    refuse('u21_registrations', { code: '57014', message: 'timeout' });
    expect((await press()).status).toBe(500);
    expect(db.tables.athletes.map((a) => a.id)).toEqual([ME, OTHER]);
    expect(users).toHaveLength(1);
  });
});

describe.each(DOORS)('%s: what was decided about their results (no key ties it to the person)', (_door, press) => {
  const left = () => db.tables.result_approvals.map((r) => r.athlete_id);
  beforeEach(() => { db.tables.result_approvals.push({ id: 'r1', athlete_id: ME }, { id: 'r2', athlete_id: OTHER }); });
  it('goes, only theirs', async () => {
    expect((await press()).status).toBe(200);
    expect(left()).toEqual([OTHER]);
  });
  it('the table is not there yet: the deletion is completed', async () => {
    refuse('result_approvals', { code: 'PGRST205', message: 'no table' });
    expect((await press()).status).toBe(200);
    expect(db.tables.athletes.map((a) => a.id)).toEqual([OTHER]);
  });
  it('could not be erased: the person and their login stay, to be pressed again', async () => {
    refuse('result_approvals', TIMEOUT);
    expect((await press()).status).toBe(500);
    expect(db.tables.athletes.map((a) => a.id)).toEqual([ME, OTHER]);
    expect(users).toHaveLength(1);
  });
});

/** Two children on a parent's address: the deleted one is Dana Cohen, born 2008-03-01. */
describe.each(DOORS)('%s: one address on more than one form', (_door, press) => {
  const form = (id: string, first: string, last: string, birth: string, email = 'dana@example.test') => ({ ...FORM, id, email, first_name: first, last_name: last, birth_date: birth });
  const seed = (person: object, ...rows: object[]) => {
    Object.assign(db.tables.athletes[0], { name: 'Dana', birth_date: '2008-03-01', ...person });
    db.tables.u21_registrations.length = 0;
    db.tables.u21_registrations.push(...(rows as Array<Record<string, unknown>>));
  };
  const goes = async (left: string[]) => { expect((await press()).status).toBe(200); expect(forms()).toEqual(left); };
  const stops = async () => {
    const before = JSON.stringify(db.tables);
    const r = await press();
    expect([r.status, r.body.code]).toEqual([409, 'blocked']);
    expect(r.body.error).toMatch(/כתובת המייל/);
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(users).toHaveLength(1);
  };
  // The full delete asks for the name on the row, so it is 'Dana' everywhere: a one-word last name is not needed on the form.
  const mine = form('mine', ' dana', '', '2008-03-01');
  const again = form('again', 'Dana', ' ', '2008-03-01', 'DANA@example.test');
  const sister = form('sister', 'Noa', '', '2010-07-09');

  it('the same child twice: both go', () => { seed({}, mine, again); return goes([]); });
  it('one form, born on another day than the account (a parent with their own account): stops', () => { seed({ birth_date: '1975-01-01' }, mine); return stops(); });
  it('one form, the same birth date, another first name (a twin): stops', () => { seed({}, form('twin', 'Noa', '', '2008-03-01')); return stops(); });
  it('one form, the same birth date, the name in other letters: not guessed', () => { seed({}, form('he', 'דנה', 'כהן', '2008-03-01')); return stops(); });
  it('one form, the same birth date and first name, another last name: goes', () => { seed({}, form('last', 'Dana', 'Levi', '2008-03-01')); return goes([]); });
  it('one form, and no birth date on the account, the same name: goes', () => { seed({ birth_date: null }, mine); return goes([]); });
  it('one form, no birth date on the account and another name (a parent who never wrote their own): stops', () => { seed({ birth_date: null }, { ...mine, first_name: 'Gal' }); return stops(); });

  it('another account has the address in other capitals: stops', () => {
    seed({}, mine);
    db.tables.athletes.push({ id: 'dup', name: 'Dana', email: 'DANA@example.test', role: 'runner', status: 'active', coach_id: COACH_ID });
    return stops();
  });
  it('…but with no form on it that is no reason to stop', async () => {
    seed({}, sister); sister.email = 'noa@example.test';
    db.tables.athletes.push({ id: 'dup', name: 'Dana', email: 'DANA@example.test', role: 'runner', status: 'active', coach_id: COACH_ID });
    await goes(['sister']);
  });
  it('the other accounts could not be read: stops', async () => {
    seed({}, mine);
    refuse('athletes', TIMEOUT, 'select', (cols) => cols === 'id, email');
    expect((await press()).status).toBe(500);
    expect(forms()).toEqual(['mine']);
    expect(db.tables.athletes).toHaveLength(2);
  });
  it.each(['*@example.test', '*', 'd*a@example.test', '%@example.test', 'dan_@example.test', 'd\\ana@example.test'])('the address %s is not a search: nobody else\'s form', async (email) => {
    seed({ email, birth_date: null }, mine);
    await goes(['mine']);
  });
  it('an address with a star still finds its own form', async () => {
    seed({ email: 'a*b@example.test' }, form('star', 'Dana', '', '2008-03-01', 'A*b@example.test'), form('acb', 'Dana', '', '2008-03-01', 'acb@example.test'));
    await goes(['acb']);
  });
  it.each([[[]], [[mine]]])('a form that arrives after the check stays (%#)', async (before) => {
    seed({}, ...before);
    const from = db.client.from.bind(db.client); let read = false;
    (db.client as unknown as { from: unknown }).from = (t: string) => {
      if (t === 'youth_health' && read) db.tables.u21_registrations.push({ ...sister, id: 'late', email: 'dana@example.test' });
      if (t === 'u21_registrations' && !read) { read = true; return from(t); }
      if (t === 'u21_registrations') db.tables.u21_registrations.push({ ...sister, id: 'late', email: 'dana@example.test' });
      return from(t);
    };
    expect((await press()).status).toBe(200);
    expect(new Set(forms())).toEqual(new Set(['late']));
  });
  it('a missing column is not a missing table: stops', async () => {
    seed({}, mine);
    refuse('u21_registrations', { code: '42703', message: 'column first_name does not exist' }, 'select');
    expect((await press()).status).toBe(500);
    expect(forms()).toEqual(['mine']);
  });

  it('a sister: only the deleted child\'s forms go', () => { seed({}, mine, sister, again); return goes(['sister']); });
  it('no birth date on the row: the name is enough when the other form differs in both', () => { seed({ birth_date: null }, mine, sister); return goes(['sister']); });
  it('a twin, or the same child spelled otherwise: stops', () => { seed({}, mine, form('twin', 'Noa', '', '2008-03-01')); return stops(); });
  it('the name of one and the birth date of the other: stops', () => { seed({ birth_date: '2010-07-09' }, mine, sister); return stops(); });
  it('none of them is this person (a parent\'s own row): stops', () => { seed({ birth_date: '1975-01-01' }, form('a', 'Gal', '', '2008-03-01'), sister); return stops(); });
  it('the forms could not be read: stops, nothing deleted', async () => {
    seed({}, mine, sister);
    refuse('u21_registrations', TIMEOUT, 'select');
    expect((await press()).status).toBe(500);
    expect(forms()).toEqual(['mine', 'sister']);
    expect(db.tables.athletes).toHaveLength(2);
  });
});

it('somebody who is not an admin is told to ask one, with nothing about the form', async () => {
  Object.assign(db.tables.athletes[0], { birth_date: '1975-01-01' });
  Object.assign(db.tables.u21_registrations[0], { first_name: 'Gal', birth_date: '2008-03-01' });
  Object.assign(caller, { isSuperUser: false, role: 'coach', roles: ['coach'] });
  try {
    const r = await by('athletes')();
    expect([r.status, r.body.code]).toEqual([409, 'blocked']);
    expect(r.body.error).toMatch(/לניהול המועדון/);
    expect(r.body.error).not.toMatch(/21|טופס|טפסים|כתובת/);
  } finally { Object.assign(caller, { isSuperUser: true, role: 'admin', roles: ['admin'] }); }
});

it('a full delete that stopped is not logged as done, and the log has no name', async () => {
  const log = vi.mocked(console.log); const error = vi.mocked(console.error);
  log.mockClear(); error.mockClear();
  refuse('u21_registrations', TIMEOUT);
  await full();
  const lines = [...log.mock.calls, ...error.mock.calls].flat().join(' ');
  expect(lines).not.toMatch(/PURGED|Dana/);
  expect(lines).toMatch(/stopped/);
});

describe.each(DOORS)('%s: the files of a health declaration', (_name, door) => {
  let stored: string[] = [];
  let down = false;
  beforeEach(() => {
    stored = [`${ME}/d1/signature.png`, `${ME}/d1/declaration.pdf`, `${OTHER}/d2/signature.png`];
    down = false;
    (db.client as unknown as { storage: unknown }).storage = { from: () => ({
      list: async () => (down ? { data: null, error: { message: 'down' } } : { data: [], error: null }),
      remove: async (paths: string[]) => { if (down) return { data: null, error: { message: 'down' } }; stored = stored.filter((p) => !paths.includes(p)); return { data: [], error: null }; },
    }) };
    db.tables.health_declarations.push({ id: 'd1', athlete_id: ME, signature_path: stored[0], pdf_path: stored[1] }, { id: 'd2', athlete_id: OTHER, signature_path: stored[2], pdf_path: null });
  });
  it('go with the person, and nobody else\'s', async () => {
    expect((await door()).status).toBe(200);
    expect(stored).toEqual([`${OTHER}/d2/signature.png`]);
    expect(db.tables.health_declarations.map((r) => r.id)).toEqual(['d2']);
  });
  it('do not go: the person and the login stay', async () => {
    down = true;
    expect((await door()).status).not.toBe(200);
    expect([db.tables.athletes.length, users.length, db.tables.health_declarations.length]).toEqual([2, 1, 2]);
  });
  it('signed nothing: a storage that is down holds nobody up', async () => {
    down = true;
    db.tables.health_declarations.shift();
    expect((await door()).status).toBe(200);
    expect([db.tables.athletes.map((a) => a.id), users]).toEqual([[OTHER], []]);
  });
});
