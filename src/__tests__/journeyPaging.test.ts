import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** The joining journey reads past PostgREST's 1,000 rows, and a page that failed is a failed read. Synthetic people. */
const h = vi.hoisted(() => ({ db: null as unknown as { client: unknown } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { isSuperUser: true, canApprove: false, athleteId: 'boss' } }) }));
vi.mock('@/lib/lifecycle/events', async (orig) => ({ ...(await orig<object>()), lifecycleOn: async () => false }));

import { loadOnboardingJourney } from '@/lib/onboarding/journey-load';
import { GET } from '@/app/api/admin/onboarding-funnel/route';

const NOW = new Date('2026-12-20T10:00:00Z');
const at = '2026-12-10T10:00:00Z';
const pad = (i: number) => String(i).padStart(5, '0');
const many = (n: number, row: (i: number) => object) => Array.from({ length: n }, (_, i) => row(i)) as never[];
const ath = (id: string, more: object = {}) => ({ id, name: id, email: `${id}@example.com`, status: 'active', group_id: null, created_at: '2025-01-01T00:00:00Z', approved_at: null, first_seen_at: null, last_seen_at: null,
  garmin_authed_at: null, garmin_auth: null, strava_auth: null, onboarding_tour_seen_at: null, onboarding_completed_at: null, phone_app_opened_at: null, ...more });
let db: ReturnType<typeof createMemoryDb>;
/** The table whose SECOND page fails. */
let second: string | null;
/** The table whose every read fails. */
let down: string | null;

beforeEach(() => {
  second = null; down = null;
  const seen: Record<string, number> = {};
  db = createMemoryDb({
    maxRows: 1000,
    schema: {
      athletes: Object.keys(ath('x')),
      signup_requests: ['id', 'email', 'full_name', 'status', 'source', 'created_at', 'approved_at', 'athlete_id', 'group_id', 'notify_email'],
      onboarding_events: ['id', 'athlete_id', 'signup_request_id', 'step', 'device', 'created_at', 'meta'],
      email_log: ['id', 'template', 'recipients', 'status', 'athlete_id', 'signup_request_id', 'candidate_id', 'created_at'],
      scheduled_notifications: ['id', 'kind', 'audience_type', 'audience_id', 'status', 'created_at'],
      push_subscriptions: ['id', 'athlete_id', 'created_at', 'user_agent'],
      academy_candidates: ['id', 'name', 'email', 'goal', 'source', 'athlete_id', 'archived_at', 'archived_reason', 'created_at', 'invited_at', 'accepted_at'],
      academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at'],
    },
    fail: (q) => {
      seen[q.table] = (seen[q.table] ?? 0) + 1;
      return q.table === down || (q.table === second && seen[q.table] === 2) ? { code: '57014', message: 'timeout' } : null;
    },
  });
  h.db = db;
  // 1,000 members from before, then the one who joined now.
  db.tables.athletes.push(...many(1000, (i) => ath(`a${pad(i)}`)), ath('z-new', { created_at: at, first_seen_at: at }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
const load = () => loadOnboardingJourney(db.client as never, NOW);
const club = async () => (await load()).journey.club.people;

describe('past 1,000 rows', () => {
  it('the member who is row 1,001 of the club is on the list', async () => {
    expect((await club()).map((p) => p.athleteId)).toEqual(['z-new']);
  });
  it('their request finds them, so they are one person with an account and not a request without one', async () => {
    db.tables.signup_requests.push({ id: 'r1', email: 'z-new@example.com', full_name: 'New', status: 'approved', source: 'public-form', created_at: at, approved_at: at, athlete_id: 'z-new', group_id: null, notify_email: null });
    expect((await club()).map((p) => [p.athleteId, p.requestId])).toEqual([['z-new', 'r1']]);
  });
  it('academy: the 1,001st card, and its stage from the 1,001st event', async () => {
    const card = (id: string, more: object = {}) => ({ id, name: id, email: null, goal: null, source: 'form', athlete_id: null, archived_at: at, archived_reason: 'other', created_at: at, invited_at: null, accepted_at: null, ...more });
    db.tables.academy_candidates.push(...many(1000, (i) => card(`c${pad(i)}`)), card('z-card', { archived_at: null }));
    db.tables.academy_candidate_events.push(...many(1000, (i) => ({ id: `e${pad(i)}`, candidate_id: `c${pad(i)}`, stage: 'inquiry', occurred_at: at })));
    const before = (await load()).journey.academy.people;
    expect(before).toHaveLength(1);
    db.tables.academy_candidate_events.push({ id: 'z-ev', candidate_id: 'z-card', stage: 'form', occurred_at: at });
    expect((await load()).journey.academy.people[0].at).not.toBe(before[0].at);
  });
  it('devices: read for a hundred people at a time, and past 1,000 rows', async () => {
    db.tables.athletes.push(...many(150, (i) => ath(`n${pad(i)}`, { created_at: at })));
    db.tables.push_subscriptions.push(...many(1000, (i) => ({ id: `d${pad(i)}`, athlete_id: 'n00000', created_at: '2026-12-11T00:00:00Z', user_agent: null })),
      { id: 'z', athlete_id: 'n00001', created_at: '2026-12-12T00:00:00Z', user_agent: null });
    const all = await load();
    const chunks = db.log.filter((q) => q.table === 'push_subscriptions').map((q) => q.filters[0].split(',').length);
    expect(Math.max(...chunks)).toBe(100);
    expect(JSON.stringify(all.members.find((m) => m.athleteId === 'n00001'))).toContain('2026-12-12');
  });
});

describe('a read that failed', () => {
  it('the second page of the members: no list at all, and the route says 500', async () => {
    second = 'athletes';
    await expect(load()).rejects.toMatchObject({ code: '57014' });
    down = 'athletes';
    const res = await GET(new Request('http://x/api/admin/onboarding-funnel'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: expect.any(String), code: 'internal' });
  });
  it.each(['signup_requests', 'push_subscriptions', 'academy_candidates', 'academy_candidate_events'])('%s: the same', async (table) => {
    down = table;
    await expect(load()).rejects.toMatchObject({ code: '57014' });
  });
  it.each(['email_log', 'scheduled_notifications'])('%s: the list stays, and it says that what was sent was not read', async (table) => {
    expect(await load()).not.toHaveProperty('missing');
    down = table;
    expect(await load()).toMatchObject({ missing: ['sent'] });
  });
  it('events: none of them, and `eventsRecording` is false, not the first 1,000', async () => {
    db.tables.onboarding_events.push(...many(1001, (i) => ({ id: `v${pad(i)}`, athlete_id: 'a00000', signup_request_id: null, step: 'app_opened', device: null, created_at: at })));
    expect((await load()).members.map((m) => m.athleteId).sort()).toEqual(['a00000', 'z-new']);
    down = 'onboarding_events';
    const all = await load();
    expect(all.eventsRecording).toBe(false);
    expect(all.members.map((m) => m.athleteId)).toEqual(['z-new']);
  });
  it('a table that is not in the database yet is not a failure', async () => {
    const { client } = db;
    const from = (t: string) => (client as { from: (t: string) => unknown }).from(t === 'academy_candidates' || t === 'push_subscriptions' ? 'not_there' : t);
    expect((await loadOnboardingJourney({ from } as never, NOW)).journey.club.people).toHaveLength(1);
  });
});
