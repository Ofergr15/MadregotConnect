import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/academy/week-moments/receipts — who received / read a week moment.
 * Only the moment's author or the academy manager; anyone else gets a 404 (not a 403).
 * Synthetic data only.
 */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));

const isAcademyManager = vi.fn();
vi.mock('@/lib/academy/pairing-server', () => ({ isAcademyManager: (c: unknown) => isAcademyManager(c) }));

let moment: { author_id?: string } | null = null;
let receipts: Array<{ athlete_id: string; read_at: string | null }> = [];
let names: Array<{ id: string; name: string }> = [];
const tablesRead: string[] = [];
let down = ''; // the table that fails to read

function table(name: string) {
  tablesRead.push(name);
  const result = () => (name === down ? { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } } : name === 'academy_week_moments' ? { data: moment } : name === 'academy_week_moment_receipts' ? { data: receipts } : { data: names });
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.eq = () => (name === 'academy_week_moment_receipts' ? Promise.resolve(result()) : q);
  q.in = () => Promise.resolve(result());
  q.maybeSingle = () => Promise.resolve(result());
  return q;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: table }) }));

const { GET } = await import('@/app/api/academy/week-moments/receipts/route');
const ID = '123e4567-e89b-12d3-a456-426614174000';
const get = (qs = `momentId=${ID}`) => GET(new Request(`http://x/api/academy/week-moments/receipts?${qs}`));

beforeEach(() => {
  vi.clearAllMocks();
  tablesRead.length = 0;
  moment = { author_id: 'coach-1' };
  receipts = [];
  names = [];
  down = '';
  isAcademyManager.mockReturnValue(false);
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'coach-1' } });
});

describe('GET /api/academy/week-moments/receipts', () => {
  it('passes the auth denial through before reading anything', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response(null, { status: 401 }), caller: null });
    expect((await get()).status).toBe(401);
    expect(tablesRead).toEqual([]);
  });

  it('400 for a missing or malformed momentId', async () => {
    expect((await get('')).status).toBe(400);
    expect((await get('momentId=not-a-uuid')).status).toBe(400);
    expect(tablesRead).toEqual([]);
  });

  it('404 when the moment does not exist', async () => {
    moment = null;
    expect((await get()).status).toBe(404);
  });

  it('404 (not 403) for a coach who is neither the author nor the manager', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'other-coach' } });
    const res = await get();
    expect(res.status).toBe(404);
    expect(tablesRead).not.toContain('academy_week_moment_receipts');
  });

  it('the academy manager may read someone else\'s moment', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'mgr' } });
    isAcademyManager.mockReturnValue(true);
    expect((await get()).status).toBe(200);
  });

  it('counts delivered/read and lists unread first, then by name', async () => {
    receipts = [
      { athlete_id: 'a', read_at: '2026-12-18T08:00:00Z' },
      { athlete_id: 'b', read_at: null },
      { athlete_id: 'c', read_at: null },
    ];
    names = [{ id: 'a', name: 'Avi' }, { id: 'b', name: 'Zed' }, { id: 'c', name: 'Dana' }];
    const body = await (await get()).json();
    expect(body.delivered).toBe(3);
    expect(body.read).toBe(1);
    expect(body.people.map((p: { name: string }) => p.name)).toEqual(['Dana', 'Zed', 'Avi']);
  });

  it('an empty receipt list answers zeros and skips the names read', async () => {
    const body = await (await get()).json();
    expect(body).toEqual({ delivered: 0, read: 0, people: [] });
    expect(tablesRead).not.toContain('athletes');
  });

  it('a receipt whose athlete has no name row gets an empty name', async () => {
    receipts = [{ athlete_id: 'ghost', read_at: null }];
    const body = await (await get()).json();
    expect(body.people[0].name).toBe('');
  });

  it.each(['academy_week_moments', 'academy_week_moment_receipts', 'athletes'])('%s not read: an error, not "not found" and not "reached nobody"', async (name) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    receipts = [{ athlete_id: 'a', read_at: null }];
    down = name;
    expect((await get()).status).toBe(500);
  });
});
