import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Task 190 coach notes, readers per owner decision E1 (19.12, CLAUDE.md "Recorded exposure
 * change 19.12: coach note visible to the athlete"). EXACTLY these read a note:
 *  - its author coach, the athlete it is about (read-only), a manager (admin / super user);
 *  - nobody else: another coach, other staff, a teammate → 403 with no data; signed out → 401.
 * Also: the table is read by the notes routes and nothing else (a ratchet over src/), and
 * writes stay scoped staff only (the runner never writes).
 */

const ROOT = join(__dirname, '..');
function* files(dir: string): Generator<string> {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (f !== '__tests__') yield* files(p); }
    else if (/\.(ts|tsx)$/.test(f)) yield p;
  }
}

describe('athlete_coach_notes is read only by the notes routes', () => {
  it('no other file in src/ names the table', () => {
    const allowed = new Set([
      'lib/coach/notes.ts',
      'app/api/coach/athlete/[id]/notes/route.ts',
      'app/api/coach/athlete/[id]/notes/[noteId]/route.ts',
    ]);
    const offenders = [...files(ROOT)]
      .filter((p) => readFileSync(p, 'utf8').includes('athlete_coach_notes'))
      .map((p) => relative(ROOT, p))
      .filter((p) => !allowed.has(p));
    expect(offenders).toEqual([]);
  });
});

// ── routes ──
type Caller = { email: string; athleteId: string | null; isStaff: boolean; isSuperUser: boolean; canApprove: boolean; isCoreRunner: boolean; role: string; roles: string[]; viewingAsBy?: string };
const base: Caller = { email: 'x@x', athleteId: null, isStaff: false, isSuperUser: false, canApprove: false, isCoreRunner: false, role: 'runner', roles: ['runner'] };
const runner: Caller = { ...base, athleteId: 'a1' };
const teammate: Caller = { ...base, athleteId: 'a2' };
const coach: Caller = { ...base, athleteId: 'c1', isStaff: true, role: 'coach', roles: ['coach'] };
const otherCoach: Caller = { ...base, athleteId: 'c2', isStaff: true, role: 'coach', roles: ['coach'] };
const academyCoach: Caller = { ...base, athleteId: 'ac', isStaff: true, role: 'academy_coach', roles: ['academy_coach'] };
const academyManager: Caller = { ...base, athleteId: 'am', isStaff: true, role: 'runner', roles: ['runner', 'academy_manager'] };
const admin: Caller = { ...base, athleteId: 'ad', isStaff: true, role: 'admin', roles: ['admin'] };
const superUser: Caller = { ...base, athleteId: 'su', isSuperUser: true };

let caller: Caller | null;
let reads: string[];
let writes: Array<{ table: string; op: string; row: Record<string, unknown> }>;
let notes: Array<Record<string, unknown>>;
let missing: boolean;

vi.mock('@/lib/auth/self-or-staff', async () => {
  const { NextResponse } = await import('next/server');
  const signedOut = () => ({ denied: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }), caller: base });
  return {
    resolveVerifiedCaller: async () => (caller ? { denied: null, caller } : signedOut()),
    requireStaffCaller: async () => {
      if (!caller) return signedOut();
      return caller.isStaff || caller.isSuperUser
        ? { denied: null, caller }
        : { denied: NextResponse.json({ error: 'Staff access required' }, { status: 403 }), caller };
    },
  };
});
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsOf: async () => [] }));
vi.mock('@/lib/academy/thread-server', () => ({ academyManagerAthleteIds: async () => [] }));

const missingErr = { code: '42P01', message: 'relation "athlete_coach_notes" does not exist' };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const q: Record<string, unknown> = {};
      const err = () => (missing && table === 'athlete_coach_notes' ? missingErr : null);
      const match = () => notes.filter((n) => filters.every(([c, v]) => (c === 'deleted_at' ? n.deleted_at == null : n[c] === v)));
      Object.assign(q, {
        select: () => { reads.push(table); return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        is: (c: string) => { filters.push([c, null]); return q; },
        in: () => q, order: () => q, limit: () => q,
        insert: (row: Record<string, unknown>) => { writes.push({ table, op: 'insert', row }); notes.push({ id: 'n-new', created_at: 'now', edited_at: null, ...row }); filters.push(['id', 'n-new']); return q; },
        update: (row: Record<string, unknown>) => { writes.push({ table, op: 'update', row }); return q; },
        single: async () => ({ data: err() ? null : match()[0] ?? null, error: err() }),
        maybeSingle: async () => {
          if (table === 'athletes') return { data: { is_academy: false, id: 'c1', name: 'Coach One' }, error: null };
          return { data: err() ? null : match()[0] ?? null, error: err() };
        },
        then: (ok: (v: unknown) => unknown) => {
          if (table === 'athletes') return Promise.resolve({ data: [{ id: 'c1', name: 'Coach One' }], error: null }).then(ok);
          return Promise.resolve({ data: err() ? null : match(), error: err() }).then(ok);
        },
      });
      return q;
    },
  }),
}));

const list = await import('@/app/api/coach/athlete/[id]/notes/route');
const one = await import('@/app/api/coach/athlete/[id]/notes/[noteId]/route');
const req = (method = 'GET', body?: unknown) => new Request('http://x/api/coach/athlete/a1/notes', { method, body: body ? JSON.stringify(body) : undefined });
const P = { params: Promise.resolve({ id: 'a1' }) };
const PN = (noteId = 'n1') => ({ params: Promise.resolve({ id: 'a1', noteId }) });

beforeEach(() => {
  caller = coach;
  reads = [];
  writes = [];
  missing = false;
  notes = [
    { id: 'n1', athlete_id: 'a1', author_id: 'c1', body: 'old knee issue', created_at: '2026-11-01', edited_at: null, deleted_at: null },
    { id: 'n2', athlete_id: 'a1', author_id: 'c1', body: 'deleted', created_at: '2026-11-02', edited_at: null, deleted_at: '2026-11-03' },
    { id: 'n3', athlete_id: 'a9', author_id: 'c1', body: 'someone else', created_at: '2026-11-02', edited_at: null, deleted_at: null },
  ];
});

const bodies = async (res: Response) => JSON.stringify(await res.json().catch(() => null));

describe('E1 19.12: exactly the author coach, the athlete and managers read a note', () => {
  const allowed: Array<[string, Caller]> = [['the author coach', coach], ['the athlete', runner], ['an admin', admin], ['the super user', superUser]];
  for (const [who, c] of allowed) {
    it(`${who} → 200 on the note and the list`, async () => {
      caller = c;
      const one1 = await one.GET(req(), PN());
      expect(one1.status).toBe(200);
      expect((await one1.json()).note).toMatchObject({ id: 'n1', body: 'old knee issue' });
      const l = await list.GET(req(), P);
      expect(l.status).toBe(200);
      expect((await l.json()).notes.map((n: { id: string }) => n.id)).toEqual(['n1']);
    });
  }
  const refusedBeforeRead: Array<[string, Caller]> = [['a teammate', teammate], ['an academy coach (other staff role)', academyCoach], ['the academy manager (other staff role)', academyManager]];
  for (const [who, c] of refusedBeforeRead) {
    it(`${who} → 403 with no data, nothing read`, async () => {
      caller = c;
      const r1 = await one.GET(req(), PN());
      expect(r1.status).toBe(403);
      expect(await bodies(r1)).not.toContain('knee');
      const r2 = await list.GET(req(), P);
      expect(r2.status).toBe(403);
      expect(await bodies(r2)).not.toContain('knee');
      expect(reads.includes('athlete_coach_notes')).toBe(false);
    });
  }
  it('another coach (not the author) → 403 on the note; the list holds none of it', async () => {
    caller = otherCoach;
    const r1 = await one.GET(req(), PN());
    expect(r1.status).toBe(403);
    expect(await bodies(r1)).not.toContain('knee');
    const r2 = await list.GET(req(), P);
    expect(r2.status).toBe(200);
    const j = await r2.json();
    expect(j.notes).toEqual([]);
    expect(JSON.stringify(j)).not.toContain('knee');
  });
  it('another coach sees the notes they wrote themselves', async () => {
    caller = otherCoach;
    notes.push({ id: 'n4', athlete_id: 'a1', author_id: 'c2', body: 'mine', created_at: '2026-11-04', edited_at: null, deleted_at: null });
    expect((await (await list.GET(req(), P)).json()).notes.map((n: { id: string }) => n.id)).toEqual(['n4']);
    expect((await one.GET(req(), PN('n4'))).status).toBe(200);
  });
  it('signed out → 401 on every verb', async () => {
    caller = null;
    expect((await one.GET(req(), PN())).status).toBe(401);
    expect((await list.GET(req(), P)).status).toBe(401);
    expect((await list.POST(req('POST', { body: 'x' }), P)).status).toBe(401);
    expect((await one.PATCH(req('PATCH', { body: 'x' }), PN())).status).toBe(401);
    expect((await one.DELETE(req('DELETE'), PN())).status).toBe(401);
    expect(reads).toEqual([]);
  });
});

describe('the athlete reads, never writes', () => {
  it('the runner: notes come back read-only; every write is 403, nothing written', async () => {
    caller = runner;
    const j = await (await list.GET(req(), P)).json();
    expect(j.readOnly).toBe(true);
    expect(j.notes[0].canEdit).toBe(false);
    expect((await list.POST(req('POST', { body: 'x' }), P)).status).toBe(403);
    expect((await one.PATCH(req('PATCH', { body: 'x' }), PN())).status).toBe(403);
    expect((await one.DELETE(req('DELETE'), PN())).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('a teammate cannot write either', async () => {
    caller = teammate;
    expect((await list.POST(req('POST', { body: 'x' }), P)).status).toBe(403);
    expect((await one.PATCH(req('PATCH', { body: 'x' }), PN())).status).toBe(403);
    expect((await one.DELETE(req('DELETE'), PN())).status).toBe(403);
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });
  it('staff reading notes about themselves are the athlete: read-only, no writes', async () => {
    caller = { ...admin, athleteId: 'a1' };
    const j = await (await list.GET(req(), P)).json();
    expect(j.notes.map((n: { id: string; canEdit: boolean }) => [n.id, n.canEdit])).toEqual([['n1', false]]);
    expect((await list.POST(req('POST', { body: 'x' }), P)).status).toBe(403);
    expect((await one.PATCH(req('PATCH', { body: 'x' }), PN())).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('a note of another athlete is 404 to the runner', async () => {
    caller = runner;
    expect((await one.GET(req(), PN('n3'))).status).toBe(404);
  });
});

describe('staff notes', () => {
  it('GET lists the athlete\'s live notes with author names', async () => {
    const j = await (await list.GET(req(), P)).json();
    expect(j.notes).toEqual([expect.objectContaining({ id: 'n1', body: 'old knee issue', authorName: 'Coach One', canEdit: true })]);
  });
  it('POST writes as the caller and ignores an author in the body', async () => {
    const res = await list.POST(req('POST', { body: '  prefers mornings  ', author_id: 'spoof' }), P);
    expect(res.status).toBe(201);
    expect(writes[0]).toEqual({ table: 'athlete_coach_notes', op: 'insert', row: { athlete_id: 'a1', author_id: 'c1', body: 'prefers mornings' } });
  });
  it('POST without a body → 400', async () => {
    expect((await list.POST(req('POST', { body: '  ' }), P)).status).toBe(400);
  });
  it('another coach may not edit someone else\'s note; an admin may', async () => {
    caller = otherCoach;
    expect((await one.PATCH(req('PATCH', { body: 'x' }), PN())).status).toBe(403);
    caller = admin;
    expect((await one.PATCH(req('PATCH', { body: 'updated' }), PN())).status).toBe(200);
    expect(writes[0].row).toMatchObject({ body: 'updated' });
  });
  it('DELETE is soft; a note of another athlete is 404', async () => {
    expect((await one.DELETE(req('DELETE'), PN('n3'))).status).toBe(404);
    expect((await one.DELETE(req('DELETE'), PN())).status).toBe(200);
    expect(writes[0].row).toHaveProperty('deleted_at');
  });
  it('viewing-as is read-only', async () => {
    caller = { ...coach, viewingAsBy: 'owner@x' };
    expect((await list.POST(req('POST', { body: 'x' }), P)).status).toBe(403);
  });
  it('before 353: GET migrationPending, POST 503', async () => {
    missing = true;
    expect((await (await list.GET(req(), P)).json()).migrationPending).toBe(true);
    expect((await list.POST(req('POST', { body: 'x' }), P)).status).toBe(503);
  });
});
