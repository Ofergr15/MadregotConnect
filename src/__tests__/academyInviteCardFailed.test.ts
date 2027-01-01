import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * R3-14: the invitation's row was made, its card was not saved, and the answer was a success: no mail went out, the link
 * led nowhere, and a second try said "already in the app". Now it is a failure that leaves nothing behind.
 */

let db: ReturnType<typeof createMemoryDb>;
let fail: (q: QueryLog) => { message: string } | null = () => null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const mail = vi.fn(async (_p: unknown) => ({ ok: true }));
vi.mock('@/lib/email', () => ({ notifyAcademyExistingForm: (p: unknown) => mail(p) }));
const pair = vi.fn(async (_id: string, _c: string[]) => ({ ok: true }));
vi.mock('@/lib/academy/pairing-server', () => ({ setPairCoaches: (id: string, c: string[]) => pair(id, c) }));

const { createMoveInInvite } = await import('@/lib/academy/move-in-invite');
const COACH = '11111111-1111-4111-8111-111111111111';
const invite = (o: Record<string, unknown> = {}) =>
  createMoveInInvite({ athleteId: 'mgr' } as never, { name: 'Yossi', email: 'yossi@x.test', coachIds: [COACH], ...o });
const people = () => db.tables.athletes.filter((a) => a.id !== COACH);

beforeEach(() => {
  mail.mockClear(); pair.mockClear(); fail = () => null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'status', 'approved', 'invite_token', 'is_academy', 'role', 'extra_roles', 'onboarding_status', 'academy_band_id', 'group_id', 'academy_training_since'],
      academy_candidates: ['id', 'name', 'source', 'athlete_id', 'email', 'phone', 'invite_token', 'invited_at', 'updated_at'],
    },
    fail: (q) => fail(q),
  });
  db.tables.athletes.push({ id: COACH, coach_id: COACH_ID, name: 'Dana', email: 'dana@x.test', role: 'academy_coach', status: 'active' });
});

describe('the invitation card was not saved', () => {
  it('a new card: a failure, no mail, no coach told, and the person is not left behind', async () => {
    fail = (q) => (q.table === 'academy_candidates' && q.op === 'insert' ? { message: 'timeout' } : null);
    const r = await invite();
    expect(r).toEqual({ status: 500, body: { error: 'Failed to create the invitation', code: 'card_failed' } });
    expect(mail).not.toHaveBeenCalled();
    expect(pair).not.toHaveBeenCalled();
    expect(people()).toEqual([]);
    // So the second try is a first one.
    fail = () => null;
    expect((await invite()).status).toBe(200);
    expect(people()).toHaveLength(1);
    expect(db.tables.academy_candidates).toHaveLength(1);
    expect(pair).toHaveBeenCalledWith(people()[0].id, [COACH]);
  });

  it('the card of the import: the same, and it is free to be invited again', async () => {
    db.tables.academy_candidates.push({ id: 'card', name: 'Yossi', source: 'existing', athlete_id: null, email: 'yossi@x.test', invite_token: null, invited_at: null });
    fail = (q) => (q.table === 'academy_candidates' && q.op === 'update' ? { message: 'timeout' } : null);
    expect((await invite({ cardId: 'card' })).status).toBe(500);
    expect(people()).toEqual([]);
    expect(db.tables.academy_candidates[0]).toMatchObject({ athlete_id: null, invite_token: null, invited_at: null });
    fail = () => null;
    expect((await invite({ cardId: 'card' })).body).toMatchObject({ candidateId: 'card', emailed: false });
  });

  it('a card that is gone by now is a failure too', async () => {
    expect((await invite({ cardId: 'gone' })).body).toMatchObject({ code: 'card_failed' });
    expect(people()).toEqual([]);
  });
});
