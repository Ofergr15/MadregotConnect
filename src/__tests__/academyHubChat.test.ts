import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { onMovedClock } from './helpers/moved-clock';
import { COACH_ID } from '@/lib/constants';

/**
 * F-01: "no contact" and "waiting for an answer" on the manager's and the coach's home read the
 * chat too, by the inbox's rule: what a person typed counts, a line the app wrote does not.
 * And people who left, or were never let in, are not trainees there.
 */
const NOW = new Date('2026-12-24T10:00:00Z');
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

let mem = createMemoryDb({ schema: {} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsByTrainee: async (_s: unknown, ids: string[]) => new Map(ids.map((i) => [i, ['dan']])) }));

type Msg = { id: string; text: string; user: { id: string }; created_at: string; academy_feedback?: unknown };
let threads: Record<string, Msg[]> = {};
let stream: 'up' | 'down' | 'hangs' = 'up';
const queryChannels = vi.fn(async (f: { id: { $in: string[] } }, _s?: unknown, _o?: Record<string, unknown>) => {
  if (stream === 'down') throw new Error('stream is down');
  if (stream === 'hangs') return new Promise<never>(() => {});
  return f.id.$in.filter((id) => threads[id]).map((id) => ({ id, state: { messages: threads[id] } }));
});
vi.mock('@/lib/stream/server', async (orig) => ({ ...(await orig<object>()), getStreamServerClient: () => ({ queryChannels }) }));

const { readHub } = await import('@/lib/academy/hub-server');
const { academyChannelId } = await import('@/lib/academy/thread');
const { academyDayWorkoutMessageId } = await import('@/lib/academy/thread-server');
const hub = (view: 'manager' | 'coach' = 'manager') =>
  readHub({ view, views: [view], callerId: 'boss', scope: view === 'coach' ? new Set(['noa', 'gone']) : null, now: NOW });
const noa = async () => (await hub()).trainees.find((t) => t.athleteId === 'noa')!;

const person = (id: string, over = {}) => ({ id, name: id, is_academy: true, approved: true, status: 'active', role: 'runner', extra_roles: [], created_at: ago(9000), ...over });
let n = 0;
const says = (user: string, h: number, over: Partial<Msg> = {}): Msg => ({ id: `typed-${n += 1}`, text: 'שלום', user: { id: user }, created_at: ago(h), ...over });

beforeEach(() => {
  process.env.STREAM_API_KEY = 'k'; process.env.STREAM_API_SECRET = 's';
  vi.useRealTimers();
  stream = 'up';
  threads = {};
  queryChannels.mockClear();
  mem = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'is_academy', 'approved', 'status', 'role', 'extra_roles', 'availability', 'academy_pause_reason', 'academy_capacity', 'garmin_auth', 'created_at'],
    academy_trainee_reports: ['id', 'athlete_id', 'workout_date', 'pain', 'created_at', 'read_at'],
    academy_workout_feedback: ['id', 'athlete_id', 'author_id', 'created_at', 'sent_at'],
  } });
  mem.tables.athletes.push(person('noa'));
});

describe('F-01: contact and answers count the chat', () => {
  it('a coach who writes in the chat is in contact', async () => {
    threads[academyChannelId('noa')] = [says('dan', 30)];
    expect(await noa()).toMatchObject({ daysSinceContact: 1, waitingHours: null, contactLate: false });
  });

  it('a question in the chat waits, and the coach\'s typed answer closes it', async () => {
    const id = academyChannelId('noa');
    threads[id] = [says('dan', 60), says('noa', 30)];
    expect((await noa()).waitingHours).toBeCloseTo(30, 5);
    threads[id].push(says('dan', 5));
    expect((await noa()).waitingHours).toBeNull();
  });

  it('a sent day is neither contact nor an answer', async () => {
    threads[academyChannelId('noa')] = [says('noa', 30), says('dan', 5, { id: academyDayWorkoutMessageId('noa', '2026-12-25') })];
    expect(await noa()).toMatchObject({ daysSinceContact: null });
    expect((await noa()).waitingHours).toBeCloseTo(30, 5);
  });

  it('a report after a run is answered by a typed message too; the pain flag ends only with feedback', async () => {
    mem.tables.academy_trainee_reports.push({ athlete_id: 'noa', workout_date: '2026-12-22', pain: true, created_at: ago(40).replace('Z', '+00:00'), read_at: null });
    mem.tables.academy_workout_feedback.push({ athlete_id: 'noa', author_id: 'dan', created_at: ago(200), sent_at: null });
    expect(await noa()).toMatchObject({ painOpen: true, daysSinceContact: 8 });
    threads[academyChannelId('noa')] = [says('dan', 3)];
    // A chat line may be about anything: it is contact, and it does not close the pain.
    expect(await noa()).toMatchObject({ painOpen: true, waitingHours: null, daysSinceContact: 0 });
    mem.tables.academy_workout_feedback.push({ athlete_id: 'noa', author_id: 'dan', created_at: ago(2), sent_at: null });
    expect((await noa()).painOpen).toBe(false);
  });

  it('reads without a user, so nobody\'s "read" changes', async () => {
    await hub();
    expect(queryChannels.mock.calls[0][2]).not.toHaveProperty('user_id');
    expect(queryChannels.mock.calls[0][2]).toMatchObject({ watch: false, presence: false });
  });

  it.each(['down', 'hangs'] as const)('Stream %s: the home still answers, from the tables alone', async (state) => {
    stream = state;
    mem.tables.academy_workout_feedback.push({ athlete_id: 'noa', author_id: 'dan', created_at: ago(50), sent_at: null });
    const { value, ms } = await onMovedClock(noa);
    expect(value).toMatchObject({ daysSinceContact: 2, waitingHours: null });
    expect(ms).toBe(state === 'hangs' ? 2500 : 0); // Stream is waited for this long, no longer
  });
});

describe('F-01: who is counted', () => {
  it.each(['manager', 'coach'] as const)('%s: not someone who left, was disconnected or is not approved yet', async (view) => {
    mem.tables.athletes.push(person('gone', { status: 'removed' }), person('off', { status: 'disconnected' }), person('new', { approved: false }));
    const h = await hub(view);
    expect(h.trainees.map((t) => t.athleteId)).toEqual(['noa']);
    expect(h.counts.byCoach).toEqual((await (async () => { mem.tables.athletes.splice(1); return hub(view); })()).counts.byCoach);
  });

  it('a coach who left is not in the load list for their old capacity', async () => {
    mem.tables.athletes.push(person('old', { is_academy: false, role: 'academy_coach', academy_capacity: 10, status: 'removed' }), person('dan', { is_academy: false, role: 'academy_coach' }));
    expect((await hub()).coaches!.map((c) => c.id)).toEqual(['dan']);
  });
});

describe('a coach is never full (the owner, 2.1.2027); the number still travels for older apps', () => {
  it.each([[12, 'open'], [1, 'open']] as const)('the setting says %i', async (coachCapacity, state) => {
    mem = createMemoryDb({ schema: {
      athletes: ['id', 'name', 'is_academy', 'approved', 'status', 'role', 'extra_roles', 'availability', 'academy_pause_reason', 'academy_capacity', 'garmin_auth', 'created_at'],
      academy_settings: ['coach_id', 'settings'],
    } });
    mem.tables.athletes.push(person('noa'), person('dan', { is_academy: false, role: 'academy_coach' }));
    mem.tables.academy_settings.push({ coach_id: COACH_ID, settings: { coachCapacity } });
    expect((await hub()).coaches).toEqual([expect.objectContaining({ id: 'dan', active: 1, capacity: coachCapacity, state })]);
  });
});
