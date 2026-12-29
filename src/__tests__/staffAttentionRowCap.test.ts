// /api/staff/attention read sixty days of feedback and of thread messages with plain
// selects — PostgREST stops at 1000 rows without a word. A coach's reply past the
// thousandth message was never seen, so an answered pain report read as "waiting".
import { beforeEach, describe, expect, it, vi } from 'vitest';

const CAP = 1000;
const tables: Record<string, Array<Record<string, unknown>>> = { athletes: [{ id: 'runner', is_academy: false }], workout_feedback: [], workout_feedback_messages: [] };
let failMessages = false;
function q(table: string) {
  let range: [number, number] | null = null;
  const b: Record<string, unknown> = {};
  for (const k of ['select', 'gte', 'or', 'order', 'eq', 'in']) b[k] = () => b;
  b.range = (f: number, t: number) => { range = [f, t]; return b; };
  b.then = (res: (v: unknown) => void) => {
    if (table === 'workout_feedback_messages' && failMessages) return res({ data: null, error: { message: 'timeout' } });
    const rows = [...tables[table]].sort((x, y) => String(x.id).localeCompare(String(y.id)));
    const [f, t] = range ?? [0, Infinity];
    return res({ data: rows.slice(f, Math.min(t + 1, f + CAP)), error: null });
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => q(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] } }),
}));

const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
const later = new Date(Date.now() - 86_400_000).toISOString();

beforeEach(() => {
  failMessages = false;
  tables.workout_feedback = [{ id: 'fb-pain', athlete_id: 'runner', created_at: recent, pain: true, wants_feedback: false, comment: null, coach_reply_at: null }];
  // 1,200 messages on other threads, sorted first; the coach's answer is the last one.
  tables.workout_feedback_messages = Array.from({ length: 1200 }, (_, i) => ({
    id: `m${String(i).padStart(5, '0')}`, feedback_id: `other-${i}`, sender_athlete_id: 'x', created_at: recent,
  }));
  tables.workout_feedback_messages.push({ id: 'm99999', feedback_id: 'fb-pain', sender_athlete_id: 'coach', created_at: later });
});

const get = async () => {
  const { GET } = await import('@/app/api/staff/attention/route');
  return (await GET(new Request('http://x/api/staff/attention'))).json();
};

describe('staff attention badge', () => {
  it("a coach's reply past the first thousand messages still counts as an answer", async () => {
    expect(await get()).toEqual({ pain: 0, wantsReply: 0, people: 0, total: 0 });
  });
  it('an unanswered pain report still waits', async () => {
    tables.workout_feedback_messages.pop();
    expect((await get()).pain).toBe(1);
  });
  it('a failed message read is an error: neither every answered thread as waiting, nor "nobody reported pain"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failMessages = true;
    const { GET } = await import('@/app/api/staff/attention/route');
    const res = await GET(new Request('http://x/api/staff/attention'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to load' });
    vi.mocked(console.error).mockRestore();
  });
});
