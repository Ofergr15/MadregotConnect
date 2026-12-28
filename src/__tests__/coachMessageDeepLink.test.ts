import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readAcademyDeepLink } from '@/lib/academy/deep-links';
import { coachMessageUrl } from '@/lib/notifications/coach-message-link';
import { shapeInboxItem } from '@/lib/notifications/inbox';
import { isValidPushUrl } from '@/lib/notifications/push-targets';

/**
 * Q-011: a coach_message opens the conversation (an academy trainee) or the sending coach's
 * runner screen (anyone else), never the generic inbox — on the push and on rows already stored.
 */

const COACH = '11111111-1111-4111-8111-111111111111';
const RUNNER = '22222222-2222-4222-8222-222222222222';
const THREAD = '/dashboard/academy?thread=mine';
const COACH_PAGE = `/dashboard/teammate/${COACH}`;
const INBOX = '/dashboard/notifications';

let sender: string | null = COACH;
let target: Record<string, unknown> = {};
let told: Record<string, unknown> = {};
const sent: Array<{ url?: string; athleteId: string }> = [];

vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireStaffCaller: async () => ({ denied: null, caller: { athleteId: sender, isStaff: true } }),
}));
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { url?: string; athleteId: string }) => { sent.push(o); return { subscriptions: 0, delivered: 0, ...told }; },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      select: (cols: string) => ({
        eq: (_c: string, id: string) => ({
          maybeSingle: async () => {
            if (id !== RUNNER) return { data: { name: 'המאמן דן' }, error: null };
            // Only the columns asked for, so dropping is_academy / role from the select fails here.
            return { data: Object.fromEntries(cols.split(',').map((c) => [c.trim(), target[c.trim()]])), error: null };
          },
        }),
      }),
    }),
  }),
}));

const { POST } = await import('@/app/api/coach/message/route');
const send = () => POST(new Request('http://x/api/coach/message', { method: 'POST', body: JSON.stringify({ athleteId: RUNNER, text: 'בוא נדבר' }) }));

beforeEach(() => { sent.length = 0; told = {}; sender = COACH; target = { id: RUNNER, role: 'runner', is_academy: false }; });

describe('POST /api/coach/message: the url on the push and the stored row', () => {
  it('an academy trainee lands on their own thread', async () => {
    target = { id: RUNNER, role: 'runner', is_academy: true };
    expect((await send()).status).toBe(200);
    expect(sent[0]).toMatchObject({ athleteId: RUNNER, url: THREAD });
    expect(readAcademyDeepLink(new URL(`http://x${sent[0].url}`).searchParams).thread).toBe('mine');
  });

  it('a club runner, who has no thread, lands on the coach who wrote', async () => {
    await send();
    expect(sent[0].url).toBe(COACH_PAGE);
  });

  it('a staff recipient never gets the trainee link', async () => {
    target = { id: RUNNER, role: 'coach', is_academy: true };
    await send();
    expect(sent[0].url).toBe(COACH_PAGE);
  });

  it('a sender with no athlete row falls back to the inbox', async () => {
    sender = null;
    await send();
    expect(sent[0].url).toBe(INBOX);
  });

  it('the coach is told when nothing went out at all, and only then', async () => {
    expect(await (await send()).json()).toEqual({ sent: true, result: { subscriptions: 0, delivered: 0 } });
    told = { suppressed: true };
    expect(await (await send()).json()).toEqual({ sent: true, result: { subscriptions: 0, delivered: 0, suppressed: true } });
  });

  it('every url is a registered push target', () => {
    for (const isAcademy of [true, false]) {
      for (const from of [COACH, null]) {
        expect(isValidPushUrl(coachMessageUrl({ isAcademy, isStaff: false }, from))).toBe(true);
      }
    }
  });
});

describe('inbox rows stored with the old inbox url', () => {
  const row = {
    id: 'n1', kind: 'coach_message', title_he: 't', body_he: 'b', url: INBOX,
    last_sent_at: '2026-12-15T10:00:00Z', actor_athlete_id: COACH as string | null,
  };
  const url = (over: Partial<typeof row>, viewer?: { isStaff: boolean; isAcademy?: boolean }) =>
    shapeInboxItem({ ...row, ...over }, '1970-01-01', viewer).url;

  it('are rewritten for the reader', () => {
    expect(url({}, { isStaff: false, isAcademy: true })).toBe(THREAD);
    expect(url({}, { isStaff: false, isAcademy: false })).toBe(COACH_PAGE);
    expect(url({ actor_athlete_id: null }, { isStaff: false })).toBe(INBOX);
  });

  it('nothing else is touched', () => {
    expect(url({ url: '/dashboard/plan' }, { isStaff: false, isAcademy: true })).toBe('/dashboard/plan');
    expect(url({ kind: 'custom' }, { isStaff: false, isAcademy: true })).toBe(INBOX);
    expect(url({})).toBe(INBOX);
  });
});
