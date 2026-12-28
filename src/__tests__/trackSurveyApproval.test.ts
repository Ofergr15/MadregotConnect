// A survey to one track of the academy, written by somebody who writes for approval: the real gate, list and routes. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ on: true, down: false, noGrants: false, user: {} as Record<string, unknown>, grants: {} as Record<string, unknown>,
  survey: vi.fn(async (..._a: unknown[]) => ({ survey: { id: 's1' }, sent: 1 })), told: vi.fn(async (_n: { athleteId: string }) => ({})) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (o) => ({ ...(await o<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (k: string) => h.on && k === 'academy_track_audience' }));
vi.mock('@/lib/access/grants', async (o) => ({ ...(await o<object>()), readGrants: async (_db: unknown, o?: { orThrow?: boolean }) => { if (!h.noGrants) return h.grants; if (o?.orThrow) throw new Error('not read'); return {}; } }));
vi.mock('@/lib/push', async (o) => ({ ...(await o<object>()), notifyAthlete: h.told }));
vi.mock('@/lib/week-setup/server', async (o) => ({ ...(await o<object>()), logWeek: async () => true }));
vi.mock('@/lib/surveys', async (o) => ({ ...(await o<object>()), createAndSendSurvey: h.survey, scheduleSurveyReminders: async () => 0 }));

const surveys = await import('@/app/api/admin/surveys/route');
const drafts = await import('@/app/api/admin/content/drafts/route');

const person = (athleteId: string, role: string, more: object = {}) => ({ athleteId, email: `${athleteId}@x.test`, name: athleteId, role, roles: [role], isStaff: false, isSuperUser: false, canApprove: false, ...more });
const MANAGER = person('manager', 'academy_manager'), COACH = person('coach', 'academy_coach', { isStaff: true });
const ADMIN = person('admin', 'admin', { isStaff: true, canApprove: true });
const POLL = { question_he: 'q', options_he: ['a', 'b'], audience_type: 'academy_online', feed: true };
type Post = (r: Request) => Promise<Response>;
const call = async (post: Post, as: object, body: object) => {
  h.user = as as Record<string, unknown>;
  const r = await post(new Request('https://x.test/api', { method: 'POST', body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};
const write = (as: object, body: object = POLL) => call(surveys.POST, as, body);
const approve = async (as: object, more: object = {}) => call(drafts.POST, as, { id: kept()[0].id, action: 'approve', ...more });
const kept = () => JSON.parse((db.tables.app_settings.find((r) => r.key === 'content_drafts')?.value as string | undefined) ?? '[]') as Array<{ id: string; body: typeof POLL; publishing?: unknown }>;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(h, { on: true, down: false, noGrants: false, grants: { manager: { content: { surveys: 2 } }, coach: { content: { surveys: 2 } } } });
  h.survey.mockClear(); h.told.mockClear();
  db = createMemoryDb({
    schema: {
      app_settings: ['key', 'value', 'updated_at'],
      athletes: ['id', 'name', 'email', 'coach_id', 'group_id', 'is_academy', 'role', 'extra_roles', 'is_youth', 'status', 'academy_track'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'occurred_at', 'pinned_until', 'group_id', 'visibility'],
    },
    unique: { app_settings: [['key']] },
    fail: (q: { table: string; filters: string[] }) => (h.down && q.table === 'athletes' && JSON.stringify(q.filters).includes('academy_track') ? { code: '57014', message: 'timeout' } : null),
  } as never);
  const p = (id: string, over: object = {}) => db.tables.athletes.push({ id, name: id, email: `${id}@x.test`, coach_id: COACH_ID, group_id: null, is_academy: false, role: 'runner', extra_roles: [], is_youth: false, status: 'active', academy_track: null, ...over });
  p('owner', { email: SUPER_USER_EMAIL }); p('manager'); p('coach'); p('admin'); p('online', { is_academy: true, academy_track: 'online' });
});

describe('writing it', () => {
  it('an academy manager who writes for approval: it is kept with its audience, and the owner is told once', async () => {
    expect(await write(MANAGER)).toMatchObject({ status: 202, body: { draft: true } });
    expect(kept().map((d) => d.body)).toEqual([POLL]);
    expect(h.told.mock.calls.map(([n]) => n.athleteId)).toEqual(['owner']);
    expect(h.survey).not.toHaveBeenCalled();
  });
  it('a coach is refused, and with the switch off everybody: nothing is kept and nobody is told', async () => {
    expect(await write(COACH)).toMatchObject({ status: 403, body: { code: 'track_audience_not_yours' } });
    h.on = false;
    expect(await write(MANAGER)).toMatchObject({ status: 409, body: { code: 'track_audience_off' } });
    expect(kept()).toEqual([]);
    expect(h.told).not.toHaveBeenCalled();
  });
  it('a coach\'s survey to everybody is kept as before', async () => {
    expect((await write(COACH, { ...POLL, audience_type: 'all' })).status).toBe(202);
  });
});

describe('approving it', () => {
  beforeEach(async () => { await write(MANAGER); h.told.mockClear(); });
  const waits = () => { expect(h.survey).not.toHaveBeenCalled(); expect(kept()).toHaveLength(1); expect(kept()[0].publishing).toBeUndefined(); expect(h.told).not.toHaveBeenCalled(); };

  it('the list says who it is for', async () => {
    h.user = ADMIN;
    const { drafts: list } = (await (await drafts.GET(new Request('https://x.test/api'))).json()) as { drafts: Array<{ body: typeof POLL }> };
    expect(list.map((d) => d.body.audience_type)).toEqual(['academy_online']);
  });
  it('an admin: it goes to the track, with no card for the whole club', async () => {
    expect((await approve(ADMIN)).status).toBe(200);
    expect(h.survey.mock.calls.map(([a]) => (a as { audienceType: string }).audienceType)).toEqual(['academy_online']);
    expect(db.tables.feed_items ?? []).toEqual([]);
    expect(kept()).toEqual([]);
  });
  it('an approver who may not write to a track is refused, and it waits', async () => {
    expect(await approve({ ...COACH, canApprove: true })).toMatchObject({ status: 403, body: { code: 'track_audience_not_yours' } });
    waits();
  });
  it('an academy manager who only writes for approval can\'t approve their own; one who publishes can', async () => {
    const me = { ...MANAGER, canApprove: true };
    expect((await approve(me)).status).toBe(403);
    waits();
    h.grants = { manager: { content: { surveys: 3 } } };
    expect((await approve(me)).status).toBe(200);
    expect(h.survey).toHaveBeenCalledTimes(1);
  });
  it('the track\'s people not read, or the switch turned off since: nothing goes out, and it waits', async () => {
    h.down = true;
    expect(await approve(ADMIN)).toMatchObject({ status: 409, body: { code: 'track_audience_not_read' } });
    waits();
    h.down = false; h.on = false;
    expect(await approve(ADMIN)).toMatchObject({ status: 409, body: { code: 'track_audience_off' } });
    waits();
  });
  it('a survey to everybody goes by the same: whoever can\'t publish surveys is refused, nothing goes out and no second draft appears', async () => {
    await call(drafts.POST, ADMIN, { id: kept()[0].id, action: 'reject' });
    await write(MANAGER, { ...POLL, audience_type: 'all' });
    const before = kept(); h.told.mockClear();
    for (const level of [2, 1]) {
      h.grants = { coach: { content: { surveys: level } } };
      expect(await approve({ ...COACH, canApprove: true })).toMatchObject({ status: 403, body: { code: 'track_audience_not_yours' } });
      waits();
      expect(kept()).toEqual(before);
    }
    h.grants = { coach: { content: { surveys: 3 } } };
    expect((await approve({ ...COACH, canApprove: true })).status).toBe(200);
    expect(h.survey).toHaveBeenCalledTimes(1);
    expect(kept()).toEqual([]);
  });
  it('what the approver may do was not read: "not read", not "you may not", and it waits', async () => {
    h.noGrants = true;
    expect(await approve({ ...MANAGER, canApprove: true })).toMatchObject({ status: 409, body: { code: 'track_audience_not_read' } });
    waits();
    h.noGrants = false;
    await call(drafts.POST, ADMIN, { id: kept()[0].id, action: 'reject' });
    await write(MANAGER, { ...POLL, audience_type: 'all' }); h.told.mockClear(); h.noGrants = true;
    expect(await approve({ ...COACH, canApprove: true })).toMatchObject({ status: 409, body: { code: 'track_audience_not_read' } });
    waits();
  });
  it('one that may be out already keeps that mark through a refusal', async () => {
    h.survey.mockRejectedValueOnce(new Error('cut'));
    expect((await approve(ADMIN)).body.code).toBe('publish-unclear');
    h.down = true;
    expect((await approve(ADMIN, { again: true })).status).toBe(409);
    expect(kept()[0].publishing).toMatchObject({ unclear: true });
  });
});
