import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_SHA_URL, notesUrlAt } from '@/lib/release-notes';
import { onMovedClock } from './helpers/moved-clock';

/**
 * R22 G2 follow-up (tickets 189/188) — GET /api/whats-new for staff: GitHub never holds
 * the page.
 *
 * main's head and the notes at it come from GitHub. They used to be awaited after the
 * database reads, one after another, with no timeout, so a slow GitHub made the page take
 * over 5 s and a hung one never answered. Now the GitHub chain starts beside the database
 * reads, under one short deadline (GITHUB_PAGE_BUDGET_MS), and on a timeout or failure the
 * page answers with the bundled notes and no `mainSha` (nothing to approve from a list that
 * was not read). The real handler runs against a fake Supabase client and a stubbed fetch;
 * synthetic data only.
 */

vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => ({ denied: null, caller: {} }),
  resolveVerifiedCaller: async () => ({
    denied: null,
    caller: { email: 'coach@madregot.test', athleteId: 'c-1', role: 'coach', isStaff: h.staff, isSuperUser: false },
  }),
}));

const h = vi.hoisted(() => ({ staff: true, events: [] as string[], dbDelayMs: 0 }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'order', 'limit', 'is', 'eq', 'upsert']) q[m] = () => q;
      const answer = async () => {
        h.events.push(`db:${table}`);
        if (h.dbDelayMs) await new Promise((r) => setTimeout(r, h.dbDelayMs));
        return { data: table === 'releases' ? [] : table === 'release_note_picks' ? [] : null, error: null };
      };
      q.maybeSingle = answer;
      q.then = (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) => answer().then(ok, fail);
      return q;
    },
  }),
}));

const SHA = 'd'.repeat(40);
const MAIN_NOTE = { id: 'main-only-note', date: '2030-01-01', kind: 'feature', icon: '✨', title: 'On main', body: 'Synthetic' };

type Body = { mainSha: string | null; pending: { id: string }[]; releases: unknown[] };
const { GET } = await import('@/app/api/whats-new/route');
const { GITHUB_PAGE_BUDGET_MS } = await import('@/lib/release-server');
const read = async () => {
  const { value: res, ms } = await onMovedClock(() => GET(new Request('https://madregot.app/api/whats-new')));
  return { status: res.status, ms, body: (await res.json()) as Body };
};

/** A fetch that answers per URL; `hang` never answers until its signal aborts. */
function stubGithub(byUrl: Record<string, 'hang' | (() => Response)>) {
  const f = vi.fn((url: string, init?: RequestInit) => {
    h.events.push(`gh:${url === MAIN_SHA_URL ? 'head' : 'notes'}`);
    const how = byUrl[url];
    if (how === 'hang') {
      const signal = init?.signal;
      return new Promise<Response>((_ok, fail) => {
        signal?.addEventListener('abort', () => fail(signal.reason ?? new Error('aborted')));
      });
    }
    return Promise.resolve(how ? how() : new Response('nope', { status: 404 }));
  });
  vi.stubGlobal('fetch', f);
  return f;
}

beforeEach(() => { h.staff = true; h.events = []; h.dbDelayMs = 0; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('whats-new: the GitHub calls for staff', () => {
  it('the budget is short', () => {
    expect(GITHUB_PAGE_BUDGET_MS).toBeGreaterThan(0);
    expect(GITHUB_PAGE_BUDGET_MS).toBeLessThanOrEqual(3000);
  });

  it('GitHub starts before the database has answered, and its notes are pinned to main', async () => {
    h.dbDelayMs = 30;
    const f = stubGithub({ [MAIN_SHA_URL]: () => new Response(SHA), [notesUrlAt(SHA)]: () => Response.json([MAIN_NOTE]) });
    const { status, body } = await read();
    expect(status).toBe(200);
    expect(h.events.indexOf('gh:head')).toBeLessThan(h.events.indexOf('db:release_approvals'));
    expect(h.events.indexOf('gh:head')).toBeLessThan(2);   // beside the first database reads, not after them
    expect(f.mock.calls.map((c) => c[0])).toEqual([MAIN_SHA_URL, notesUrlAt(SHA)]);
    for (const c of f.mock.calls) expect(c[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(body.mainSha).toBe(SHA);
    expect(body.pending.map((n) => n.id)).toContain(MAIN_NOTE.id);
  });

  it('a hung GitHub answers within the budget, without main and without its notes', async () => {
    stubGithub({ [MAIN_SHA_URL]: 'hang' });
    const { status, ms, body } = await read();
    expect(status).toBe(200);
    expect(ms).toBe(GITHUB_PAGE_BUDGET_MS); // held until the limit, and no longer
    expect(body.mainSha).toBeNull();
    expect(body.pending.map((n) => n.id)).not.toContain(MAIN_NOTE.id);
    expect(Array.isArray(body.releases)).toBe(true);
  });

  it('a head that answers but notes that hang: the deadline covers both, and the sha is dropped too', async () => {
    stubGithub({ [MAIN_SHA_URL]: () => new Response(SHA), [notesUrlAt(SHA)]: 'hang' });
    const { status, ms, body } = await read();
    expect(status).toBe(200);
    expect(ms).toBe(GITHUB_PAGE_BUDGET_MS);
    expect(body.mainSha).toBeNull();   // never a sha to approve beside notes that were not read at it
  });

  it('GitHub down (network error): same fallback, no wait', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const { status, ms, body } = await read();
    expect(status).toBe(200);
    expect(ms).toBeLessThan(1000);
    expect(body.mainSha).toBeNull();
  });

  it('a member never reaches GitHub', async () => {
    h.staff = false;
    const f = stubGithub({});
    const { status, body } = await read();
    expect(status).toBe(200);
    expect(f).not.toHaveBeenCalled();
    expect(body.mainSha).toBeNull();
  });
});
