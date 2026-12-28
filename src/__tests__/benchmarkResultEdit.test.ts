import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R26-03 / S86: POST /api/academy/benchmarks with an `id` corrects a result. It used to look the
 * runner up again by name (the result left the profile, or moved to a namesake), approve
 * whatever waited for approval, and forget who had submitted it. Real route and the real
 * self-or-staff rule on a small table; made-up data.
 */
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ db: {} as Record<string, Array<Record<string, unknown>>>, caller: {} as Record<string, unknown>, failRead: false }));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const keep: Array<(r: Row) => boolean> = [];
      let one = false; let del = false; let patch: Row | null = null; let added: Row | null = null; let max = Infinity;
      let sortBy: [string, boolean] | null = null;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.order = (c: string, o?: { ascending?: boolean }) => { sortBy = [c, o?.ascending !== false]; return q; };
      q.limit = (n: number) => { max = n; return q; };
      q.eq = (c: string, v: unknown) => { keep.push((r) => r[c] === v); return q; };
      q.neq = (c: string, v: unknown) => { keep.push((r) => r[c] !== v); return q; };
      q.in = (c: string, v: unknown[]) => { keep.push((r) => v.includes(r[c])); return q; };
      q.ilike = (c: string, v: string) => { keep.push((r) => String(r[c]).toLowerCase() === v.toLowerCase()); return q; };
      q.update = (p: Row) => { patch = p; return q; };
      q.delete = () => { del = true; return q; };
      q.insert = (r: Row) => { added = { id: 'new', ...r }; h.db[table].push(added); return q; };
      q.maybeSingle = () => { one = true; return q; };
      q.single = () => { one = true; return q; };
      q.then = (ok: (v: unknown) => unknown) => {
        if (h.failRead && table === 'benchmark_results' && !patch && !added) return Promise.resolve({ data: null, error: { message: 'timeout' } }).then(ok);
        const hit = (h.db[table] ?? []).filter((r) => keep.every((k) => k(r)));
        if (sortBy) { const [c, asc] = sortBy; hit.sort((x, y) => (Number(x[c]) - Number(y[c])) * (asc ? 1 : -1)); }
        const rows = added ? [added] : hit.slice(0, max);
        if (patch) rows.forEach((r) => Object.assign(r, patch));
        if (del) h.db[table] = h.db[table].filter((r) => !rows.includes(r));
        return Promise.resolve({ data: one ? rows[0] ?? null : rows, error: null }).then(ok);
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/constants', () => ({ COACH_ID: 'club' }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }),
}));

// 'ac' coaches a1 and nobody else.
vi.mock('@/lib/academy/trainee-coaches', () => ({ traineeIdsOfCoach: async (_s: unknown, id: string) => (id === 'ac' ? ['a1'] : []) }));

import { PATCH, POST } from '@/app/api/academy/benchmarks/route';

const AT = '2026-12-01T08:00:00.000Z';
const coach = { isStaff: true, isSuperUser: false, athleteId: 'coach', role: 'coach', roles: ['coach'] };
const runner = (id: string) => ({ isStaff: false, isSuperUser: false, athleteId: id, role: 'runner', roles: ['runner'] });
const row = (id: string) => h.db.benchmark_results.find((r) => r.id === id)!;
/** What the website's results page and the phones before v134 send: the id, the name, no athleteId. */
const edit = async (id: string, over: Row = {}) => {
  const res = await POST(new Request('http://x/api/academy/benchmarks', {
    method: 'POST', body: JSON.stringify({ id, testName: '2000m', athleteName: row(id)?.athlete_name ?? 'x', timeSeconds: 402, notes: null, recordedOn: null, ...over }),
  }));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  h.caller = coach; h.failRead = false;
  h.db = {
    athletes: [
      { id: 'twin', coach_id: 'club', name: 'Dor Levi' }, { id: 'a1', coach_id: 'club', name: 'Dor Levi' },
      { id: 'a2', coach_id: 'club', name: 'Noa Gal' }, { id: 'a3', coach_id: 'club', name: 'Tal Bar' },
    ],
    benchmark_results: [
      { id: 'mine', coach_id: 'club', test_name: '2000m', athlete_name: 'Dor Levi', athlete_id: 'a1', time_seconds: 400, status: 'pending', submitted_by: 'a1', submitted_at: AT },
      { id: 'short', coach_id: 'club', test_name: '2000m', athlete_name: 'Noa', athlete_id: 'a2', time_seconds: 410, status: 'approved', submitted_by: null, submitted_at: null },
      { id: 'loose', coach_id: 'club', test_name: '2000m', athlete_name: 'Tal Bar', athlete_id: null, time_seconds: 420, status: 'approved', submitted_by: null, submitted_at: null },
    ],
  };
});

describe('a correction keeps whose result it is', () => {
  it('a name written differently from the account stays linked', async () => {
    expect((await edit('short')).status).toBe(200);
    expect(row('short')).toMatchObject({ athlete_id: 'a2', time_seconds: 402 });
  });
  it('with two people of one name it does not move to the other', async () => {
    await edit('mine', { athleteName: '  dor levi ' });
    expect(row('mine').athlete_id).toBe('a1');
  });
  it('an unlinked result with the same name stays unlinked', async () => {
    await edit('loose');
    expect(row('loose').athlete_id).toBeNull();
  });
  it('a new name is looked up; one nobody has leaves it unlinked', async () => {
    await edit('short', { athleteName: 'Tal Bar' });
    expect(row('short')).toMatchObject({ athlete_id: 'a3', athlete_name: 'Tal Bar' });
    await edit('short', { athleteName: 'A Guest' });
    expect(row('short').athlete_id).toBeNull();
  });
  it('an athleteId from staff (the app from v134) is used as sent', async () => {
    await edit('mine', { athleteId: 'a1' });
    expect(row('mine').athlete_id).toBe('a1');
    await edit('mine', { athleteId: null });
    expect(row('mine').athlete_id).toBeNull();
  });
});

describe('a correction does not approve', () => {
  it('waiting stays waiting, and the answer says so', async () => {
    expect((await edit('mine')).body).toMatchObject({ pending: true, result: { status: 'pending' } });
    expect(row('mine').status).toBe('pending');
  });
  it('approved stays approved', async () => {
    expect((await edit('short')).body.pending).toBe(false);
    expect(row('short').status).toBe('approved');
  });
  it('approving is still its own action', async () => {
    await PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ id: 'mine', action: 'approve' }) }));
    expect(row('mine').status).toBe('approved');
  });
  it('the runner cannot approve their own by correcting it', async () => {
    h.caller = runner('a1');
    expect((await edit('mine')).status).toBe(200);
    expect(row('mine')).toMatchObject({ status: 'pending', time_seconds: 402 });
  });
});

describe('who may correct it', () => {
  it('the submitter still may after a coach did, with the first submission time', async () => {
    await edit('mine', { submittedBy: 'a2' });
    expect(row('mine')).toMatchObject({ submitted_by: 'a1', submitted_at: AT });
    h.caller = runner('a1');
    expect((await edit('mine', { timeSeconds: 401 })).status).toBe(200);
  });
  it('another runner may not, and changes nothing', async () => {
    h.caller = runner('a2');
    expect((await edit('mine')).status).toBe(403);
    expect(row('mine').time_seconds).toBe(400);
  });
  it('a result handed to another runner leaves its submitter', async () => {
    await edit('mine', { athleteName: 'Noa Gal' });
    expect(row('mine')).toMatchObject({ athlete_id: 'a2', submitted_by: null, submitted_at: null });
    h.caller = runner('a1');
    expect((await edit('mine')).status).toBe(403);
    h.caller = runner('a2');
    expect((await edit('mine')).status).toBe(200);
  });
  it('an unlinked result given a name nobody has leaves its submitter too', async () => {
    Object.assign(row('loose'), { submitted_by: 'a3', submitted_at: AT });
    await edit('loose');
    expect(row('loose').submitted_by).toBe('a3');           // the same name: still theirs
    await edit('loose', { athleteName: 'A Guest' });
    expect(row('loose')).toMatchObject({ athlete_id: null, submitted_by: null, submitted_at: null });
    h.caller = runner('a3');
    expect((await edit('loose')).status).toBe(403);
  });
  it('a runner cannot move their result to somebody else', async () => {
    h.caller = runner('a1');
    await edit('mine', { athleteId: 'a2', athleteName: 'Noa Gal' });
    expect(row('mine')).toMatchObject({ athlete_id: 'a1', athlete_name: 'Dor Levi', submitted_by: 'a1' });
  });
  it('a result that is gone is 404 for staff and 403 for a runner', async () => {
    expect((await edit('nope')).status).toBe(404);
    h.caller = runner('a1');
    expect((await edit('nope')).status).toBe(403);
  });
  it('an unread result is an error and nothing is written', async () => {
    h.failRead = true;
    expect((await edit('mine')).status).toBe(500);
    expect(row('mine').time_seconds).toBe(400);
  });
});

describe('an academy coach edits what they may approve and delete', () => {
  const academyCoach = { isStaff: true, isSuperUser: false, athleteId: 'ac', role: 'academy_coach', roles: ['academy_coach'] };
  const approve = async (id: string) => (await PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ id, action: 'approve' }) }))).status;
  beforeEach(() => { h.caller = academyCoach; });

  it('their own trainee: yes', async () => {
    expect((await edit('mine')).status).toBe(200);
    expect(row('mine').time_seconds).toBe(402);
  });
  it.each(['short', 'loose'])('%s, not their trainee: refused with the words of approve, nothing changed', async (id) => {
    const before = { ...row(id) };
    expect(await edit(id)).toEqual({ status: 403, body: { error: 'Not your trainee' } });
    expect(row(id)).toEqual(before);
    expect(await approve(id)).toBe(403);
  });
  it('their own result: corrected as a runner does, and it cannot be moved', async () => {
    Object.assign(row('short'), { athlete_id: 'ac', submitted_by: 'ac', submitted_at: AT, status: 'pending' });
    expect((await edit('short', { athleteId: 'a2', timeSeconds: 409 })).status).toBe(200);
    expect(row('short')).toMatchObject({ athlete_id: 'ac', submitted_by: 'ac', time_seconds: 409, status: 'pending' });
  });
  it('a club coach and the super user still edit everybody', async () => {
    h.caller = coach;
    expect((await edit('short')).status).toBe(200);
    h.caller = { isStaff: false, isSuperUser: true, athleteId: null, role: null, roles: [] };
    expect((await edit('loose')).status).toBe(200);
  });
});

it('a new result is as before', async () => {
  const add = async (body: Row) => (await POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }))).status;
  expect(await add({ athleteName: 'Noa Gal', timeSeconds: 500 })).toBe(201);
  expect(row('new')).toMatchObject({ athlete_id: 'a2', status: 'approved', submitted_by: null });
  h.db.benchmark_results.pop();
  h.caller = runner('a2');
  expect(await add({ athleteName: 'Noa Gal', timeSeconds: 300, athleteId: 'a2', submittedBy: 'a2' })).toBe(201);
  expect(row('new')).toMatchObject({ athlete_id: 'a2', status: 'pending', submitted_by: 'a2' });
});

describe("a runner's own result is theirs, and the top 3 waits for approval", () => {
  const post = async (body: Row) => {
    const res = await POST(new Request('http://x/api/academy/benchmarks', { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  it('a runner posts only as themselves, under the name on their own row', async () => {
    h.caller = runner('a2');
    const r = await post({ testName: '2000m', athleteName: 'Tal Bar', athleteId: 'a3', submittedBy: 'a2', timeSeconds: 999 });
    expect(r.status).toBe(201);
    expect(r.body.result).toMatchObject({ athlete_id: 'a2', athlete_name: 'Noa Gal', submitted_by: 'a2' });
  });
  it("a runner's correction that would enter the top 3 waits for approval", async () => {
    h.caller = runner('a2');
    await edit('short', { timeSeconds: 300 });
    expect(row('short')).toMatchObject({ time_seconds: 300, status: 'pending' });
  });
  it("a runner's correction that stays out of the top 3 stays on the board", async () => {
    h.db.benchmark_results.unshift(
      { id: 'f1', coach_id: 'club', test_name: '2000m', athlete_name: 'A', athlete_id: null, time_seconds: 350, status: 'approved' },
      { id: 'f2', coach_id: 'club', test_name: '2000m', athlete_name: 'B', athlete_id: null, time_seconds: 360, status: 'approved' },
      { id: 'f3', coach_id: 'club', test_name: '2000m', athlete_name: 'C', athlete_id: null, time_seconds: 370, status: 'approved' },
    );
    h.caller = runner('a2');
    await edit('short', { timeSeconds: 405 });
    expect(row('short')).toMatchObject({ time_seconds: 405, status: 'approved' });
  });
  it("staff correct a result without sending it back for approval", async () => {
    await edit('short', { timeSeconds: 300 });
    expect(row('short')).toMatchObject({ time_seconds: 300, status: 'approved' });
  });
});

describe('a runner edit stays inside the rules (review round 1)', () => {
  const post = async (body: Row) => {
    const res = await POST(new Request('http://x/api/academy/benchmarks', { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const top = (id: string, sec: number) => ({ id, coach_id: 'club', test_name: '2000m', athlete_name: id, athlete_id: null, time_seconds: sec, status: 'approved' });
  it('cannot move an approved result to another test', async () => {
    h.caller = runner('a2');
    await edit('short', { testName: '5000m', timeSeconds: 410 });
    expect(row('short')).toMatchObject({ test_name: '2000m', status: 'approved' });
  });
  it('an edit that names no test keeps the one it had (staff)', async () => {
    row('short').test_name = '5000m';
    await edit('short', { testName: undefined });
    expect(row('short').test_name).toBe('5000m');
  });
  it('a correction of a result already in the top 3 waits too; the 4th approved time decides (rows out of order)', async () => {
    h.db.benchmark_results.push(top('f3', 395), top('f1', 380), top('f2', 390));
    row('short').time_seconds = 385;   // short is 3rd of 380, 385, 390, 395
    h.caller = runner('a2');
    await edit('short', { timeSeconds: 392 });   // still ahead of 395
    expect(row('short')).toMatchObject({ time_seconds: 392, status: 'pending' });
  });
  it('a result linked to someone else is not the submitter\'s to correct', async () => {
    Object.assign(row('short'), { submitted_by: 'a3' });   // a3 once posted it for a2
    h.caller = runner('a3');
    expect((await edit('short')).status).toBe(403);
    expect(row('short').time_seconds).toBe(410);
  });
  it('a runner with no row of their own, or no name, posts nothing', async () => {
    h.caller = runner('ghost');
    expect((await post({ athleteName: 'X', timeSeconds: 500, submittedBy: 'ghost' })).status).toBe(403);
    h.db.athletes.push({ id: 'noname', coach_id: 'club', name: null });
    h.caller = runner('noname');
    expect((await post({ athleteName: 'X', timeSeconds: 500, submittedBy: 'noname' })).status).toBe(403);
    expect(h.db.benchmark_results.some((r) => r.id === 'new')).toBe(false);
  });
  it('a runner naming someone else as the submitter is refused', async () => {
    h.caller = runner('a2');
    expect((await post({ athleteName: 'Tal Bar', timeSeconds: 500, submittedBy: 'a3' })).status).toBe(403);
  });
  it('a time that is not a positive number is refused', async () => {
    h.caller = runner('a2');
    expect((await post({ athleteName: 'Noa Gal', timeSeconds: 'soon', submittedBy: 'a2' })).status).toBe(400);
    expect((await edit('short', { timeSeconds: -3 })).status).toBe(400);
  });
  it('an academy coach correcting their own result is not sent back for approval', async () => {
    h.caller = { isStaff: true, isSuperUser: false, athleteId: 'ac', role: 'academy_coach', roles: ['academy_coach'] };
    Object.assign(row('short'), { athlete_id: 'ac', submitted_by: 'ac', status: 'approved' });
    await edit('short', { timeSeconds: 300 });
    expect(row('short')).toMatchObject({ time_seconds: 300, status: 'approved' });
  });
});

describe('the top 3 rule, review round 2', () => {
  const post = async (body: Row) => {
    const res = await POST(new Request('http://x/api/academy/benchmarks', { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const top = (id: string, sec: number, athlete: string | null = null) => ({ id, coach_id: 'club', test_name: '2000m', athlete_name: id, athlete_id: athlete, time_seconds: sec, status: 'approved' });
  beforeEach(async () => (await import('@/lib/youth/world')).clearYouthCache());

  it('staff entering a runner\'s time from a profile (submittedBy) are not sent to approve it', async () => {
    const r = await post({ athleteName: 'Noa Gal', athleteId: 'a2', submittedBy: 'a2', timeSeconds: 300 });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ pending: false, result: { status: 'approved' } });
  });
  it('a tie with the 3rd place counts as a place', async () => {
    h.db.benchmark_results.push(top('f1', 350), top('f2', 360), top('f3', 370));
    h.caller = runner('a2');
    expect((await post({ athleteName: 'Noa Gal', submittedBy: 'a2', timeSeconds: 370 })).body.pending).toBe(true);
    h.db.benchmark_results = h.db.benchmark_results.filter((r) => r.id !== 'new');
    expect((await post({ athleteName: 'Noa Gal', submittedBy: 'a2', timeSeconds: 371 })).body.pending).toBe(false);
  });
  it('a place held by a youth does not count on a member\'s board (they would show 3rd unapproved)', async () => {
    h.db.athletes.push({ id: 'y1', coach_id: 'club', name: 'Young One', is_youth: true });
    h.db.benchmark_results.push(top('f1', 350), top('f2', 360), top('fy', 365, 'y1'), top('f3', 370));
    h.caller = runner('a2');
    // 368 is 4th of everyone, but 3rd of what a member sees (350, 360, 370).
    expect((await post({ athleteName: 'Noa Gal', submittedBy: 'a2', timeSeconds: 368 })).body.pending).toBe(true);
  });
  it('a place a youth submitted does not count on a member\'s board either, linked to a member or under a name only', async () => {
    h.db.athletes.push({ id: 'y1', coach_id: 'club', name: 'Young One', is_youth: true });
    h.db.benchmark_results.push(top('f1', 350), top('f2', 360), { ...top('fy', 365, 'a1'), submitted_by: 'y1' }, { ...top('fn', 366), submitted_by: 'y1' }, top('f3', 370));
    h.caller = runner('a2');
    // 368 is 5th of everyone, but 3rd of what a member sees (350, 360, 370).
    expect((await post({ athleteName: 'Noa Gal', submittedBy: 'a2', timeSeconds: 368 })).body.pending).toBe(true);
  });
  it('a result with no account counts for a member and not for a closed-world runner (whose board leaves it out)', async () => {
    h.db.athletes.push({ id: 'y2', coach_id: 'club', name: 'Young Two', is_youth: true });
    h.db.benchmark_results.push(top('f1', 350), top('f2', 360), top('g1', 365), top('f3', 370));
    h.caller = runner('a2');
    // A member sees the guest row: 368 is 4th, no approval needed.
    expect((await post({ athleteName: 'Noa Gal', submittedBy: 'a2', timeSeconds: 368 })).body.pending).toBe(false);
    // A youth sees only their own results, so the same time is 1st on their board and waits.
    h.caller = runner('y2');
    expect((await post({ athleteName: 'Young Two', submittedBy: 'y2', timeSeconds: 368 })).body.pending).toBe(true);
  });
  it('a runner sending another test with a time that is top 3 there: the result stays on its own test, decided by that board', async () => {
    h.db.benchmark_results.push(
      top('f1', 350), top('f2', 360), top('f3', 370),
      { ...top('g1', 900), test_name: '5000m' },
    );
    h.caller = runner('a2');
    await edit('short', { testName: '5000m', timeSeconds: 405 });
    expect(row('short')).toMatchObject({ test_name: '2000m', time_seconds: 405, status: 'approved' });
  });
  it('a runner cannot correct a result they submitted with no account linked', async () => {
    h.db.benchmark_results.push({ id: 'typed', coach_id: 'club', test_name: '2000m', athlete_name: 'Noa Gal', athlete_id: null, time_seconds: 430, status: 'approved', submitted_by: 'a2', submitted_at: AT });
    h.caller = runner('a2');
    expect((await edit('typed')).status).toBe(403);
    expect(row('typed').time_seconds).toBe(430);
  });
  it('a time must be a number of seconds under a day', async () => {
    h.caller = runner('a2');
    for (const t of [true, [300], 1e12, 86400, '']) {
      expect((await post({ athleteName: 'Noa Gal', submittedBy: 'a2', timeSeconds: t })).status, String(t)).toBe(400);
    }
    expect((await post({ athleteName: 'Noa Gal', submittedBy: 'a2', timeSeconds: ' 300 ' })).status).toBe(201);
  });
});

describe('review round 3', () => {
  const patch = async (body: Row) => {
    const res = await PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const post = async (body: Row) => (await POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }))).status;

  it('approving the time staff saw works; a time the runner changed since is 400 changed and stays pending', async () => {
    expect((await patch({ id: 'mine', action: 'approve', seenSeconds: 400 })).status).toBe(200);
    expect(row('mine').status).toBe('approved');
    row('mine').status = 'pending';
    h.caller = runner('a1');
    await edit('mine', { timeSeconds: 310 });
    h.caller = coach;
    const r = await patch({ id: 'mine', action: 'approve', seenSeconds: 400 });
    expect(r).toMatchObject({ status: 400, body: { code: 'changed' } });
    expect(row('mine')).toMatchObject({ status: 'pending', time_seconds: 310 });
  });
  it('rejecting a time that changed since is 400 changed and changes nothing', async () => {
    row('mine').time_seconds = 310;
    expect((await patch({ id: 'mine', action: 'reject', seenSeconds: 400 })).status).toBe(400);
    expect(row('mine').status).toBe('pending');
    expect((await patch({ id: 'mine', action: 'reject', seenSeconds: 310 })).status).toBe(200);
    expect(row('mine').status, 'kept, as rejected').toBe('rejected');
  });
  it('a name or test that is not short text is 400, not a server error', async () => {
    expect(await post({ athleteName: 42, timeSeconds: 300 })).toBe(400);
    expect(await post({ athleteName: { a: 1 }, timeSeconds: 300 })).toBe(400);
    expect(await post({ athleteName: 'Noa Gal', testName: ['2000m'], timeSeconds: 300 })).toBe(400);
    expect(await post({ athleteName: 'x'.repeat(121), timeSeconds: 300 })).toBe(400);
  });
  it('a runner correcting a result with no name on it puts the name from their own row', async () => {
    row('short').athlete_name = '';
    h.caller = runner('a2');
    await edit('short', { athleteName: 'Someone Else', timeSeconds: 410 });
    expect(row('short').athlete_name).toBe('Noa Gal');
  });
  it('a seenSeconds that is not a time is 400; digits are a time', async () => {
    expect((await patch({ id: 'mine', action: 'approve', seenSeconds: { a: 1 } })).status).toBe(400);
    expect((await patch({ id: 'mine', action: 'approve', seenSeconds: 'soon' })).status).toBe(400);
    expect(row('mine').status).toBe('pending');
    expect((await patch({ id: 'mine', action: 'approve', seenSeconds: '400' })).status).toBe(200);
  });
  it('notes, date and ids must be what they say', async () => {
    expect(await post({ athleteName: 'Noa Gal', timeSeconds: 300, notes: 'x'.repeat(501) })).toBe(400);
    expect(await post({ athleteName: 'Noa Gal', timeSeconds: 300, recordedOn: 'yesterday' })).toBe(400);
    expect(await post({ athleteName: 'Noa Gal', timeSeconds: 300, recordedOn: '2026-02-31' })).toBe(400);
    expect(await post({ athleteName: 'Noa Gal', timeSeconds: 300, athleteId: { id: 'a2' } })).toBe(400);
    expect(await post({ athleteName: 'Noa Gal', timeSeconds: 300, submittedBy: ['a2'] })).toBe(400);
    expect(await post({ athleteName: 'Noa Gal', timeSeconds: 300, notes: 'windy', recordedOn: '2026-12-20' })).toBe(201);
  });
});

describe('a rejected result is kept, off the board, and can be undone (review of Ofer\'s answer)', () => {
  const patch = async (body: Row) => {
    const res = await PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const post = async (body: Row) => {
    const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const top = (id: string, sec: number) => ({ id, coach_id: 'club', test_name: '2000m', athlete_name: id, athlete_id: null, time_seconds: sec, status: 'approved', notes: null });

  it('rejecting keeps the row as rejected; restore sends it back to the queue', async () => {
    expect((await patch({ id: 'mine', action: 'reject', seenSeconds: 400 })).status).toBe(200);
    expect(row('mine')).toMatchObject({ status: 'rejected', time_seconds: 400 });
    const back = await patch({ id: 'mine', action: 'restore' });
    expect(back.status).toBe(200);
    // A 2000 m result comes back marked for a coach; every reader is shown 'pending'.
    expect(row('mine').status).toBe('recheck');
    expect(back.body.result.status).toBe('pending');
  });
  it('restore is only for a rejected result', async () => {
    const r = await patch({ id: 'short', action: 'restore' });
    expect(r).toMatchObject({ status: 400, body: { code: 'not_rejected' } });
    expect(row('short').status).toBe('approved');
  });
  it('a rejected result takes no top-3 place', async () => {
    // Approved besides 'short': 350, 360 and 'loose' at 420, so 405 is 3rd and waits. Counted, the
    // rejected 300 would push 405 out of the top 3 and it would stay approved.
    h.db.benchmark_results.push({ ...top('r1', 300), status: 'rejected' }, top('f1', 350), top('f2', 360));
    h.caller = runner('a2');
    await edit('short', { timeSeconds: 405 });
    expect(row('short').status).toBe('pending');
  });
  it('a rejected result sent back unchanged stays rejected', async () => {
    Object.assign(row('mine'), { status: 'rejected', notes: null, recorded_on: null });
    h.caller = runner('a1');
    await edit('mine', { timeSeconds: 400 });
    expect(row('mine').status).toBe('rejected');
    await edit('mine', { timeSeconds: 400, recordedOn: '2026-12-20' });
    expect(row('mine').status, 'a changed date is a correction').toBe('recheck');
  });
  it('a runner reading their unvetted results by name gets only their own, not a namesake\'s', async () => {
    h.db.benchmark_results.push({ id: 'twin-r', coach_id: 'club', test_name: '2000m', athlete_name: 'Dor Levi', athlete_id: null, time_seconds: 500, status: 'rejected', submitted_by: null });
    row('mine').status = 'rejected';
    h.caller = runner('a1');
    const { GET } = await import('@/app/api/academy/benchmarks/route');
    const res = await GET(new Request('http://x/api/academy/benchmarks?status=rejected&name=Dor%20Levi'));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { results: Array<{ id: string }> }).results.map((r) => r.id)).toEqual(['mine']);
  });
  it('a runner correcting their rejected result sends it back to the queue; a new submission works too', async () => {
    row('mine').status = 'rejected';
    h.caller = runner('a1');
    expect((await edit('mine', { timeSeconds: 405 })).status).toBe(200);
    const r = await edit('mine', { timeSeconds: 406 });
    expect(row('mine')).toMatchObject({ status: 'recheck', time_seconds: 406 });
    expect(r.body).toMatchObject({ pending: true, result: { status: 'pending' } });
    expect((await post({ athleteName: 'Dor Levi', submittedBy: 'a1', timeSeconds: 900 })).status).toBe(201);
  });
  it('a result that came back, moved by staff to another test, is an ordinary pending result there', async () => {
    row('mine').status = 'recheck';
    await edit('mine', { testName: '5000m', timeSeconds: 1200 });
    expect(row('mine')).toMatchObject({ test_name: '5000m', status: 'pending' });
  });
  it('staff editing a rejected result leave it rejected (approve is its own action)', async () => {
    row('mine').status = 'rejected';
    await edit('mine', { timeSeconds: 405 });
    expect(row('mine').status).toBe('rejected');
  });

  it('a runner\'s changed note on a result that holds a top-3 place waits for approval', async () => {
    Object.assign(row('short'), { notes: 'windy' });
    h.caller = runner('a2');
    await edit('short', { timeSeconds: 410, notes: 'a new note' });
    expect(row('short')).toMatchObject({ notes: 'a new note', status: 'pending' });
  });
  it('the same note, or a changed note outside the top 3, stays approved', async () => {
    Object.assign(row('short'), { notes: 'windy' });
    h.caller = runner('a2');
    await edit('short', { timeSeconds: 410, notes: 'windy' });
    expect(row('short').status).toBe('approved');
    h.db.benchmark_results.push(top('f1', 350), top('f2', 360), top('f3', 370));
    await edit('short', { timeSeconds: 410, notes: 'changed' });
    expect(row('short')).toMatchObject({ notes: 'changed', status: 'approved' });
  });
  it('staff change a note on a top-3 result without approval', async () => {
    await edit('short', { timeSeconds: 410, notes: 'staff note' });
    expect(row('short')).toMatchObject({ notes: 'staff note', status: 'approved' });
  });
});
