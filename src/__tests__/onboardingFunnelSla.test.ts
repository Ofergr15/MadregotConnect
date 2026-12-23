import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { withLifecycleExtras } from '@/lib/lifecycle/server';
import type { JourneyPerson } from '@/lib/onboarding/journey';

/**
 * GET /api/admin/onboarding-funnel with member_lifecycle on (LIFECYCLE-SPEC §7.1): additive fields only.
 * Every club person gains sla / channel / decidedBy / lifecycle, the top level gains slaHours, and nothing that
 * was there before changes. A database without the newer columns answers with those fields null, never a 500.
 */

const person = (key: string, o: Partial<JourneyPerson> = {}): JourneyPerson => ({
  key, lane: 'club', name: `שם ${key}`, athleteId: key.startsWith('req:') ? null : key, requestId: `r-${key}`,
  source: 'public-form', startedAt: '2026-12-01T00:00:00Z', at: 'watch', owner: 'member',
  waitingSince: '2026-12-10T00:00:00Z', waitingHours: 10, stuck: false, reached: {}, sent: [], ...o,
});

const answer = (people: JourneyPerson[]) => ({
  summary: { n: people.length }, members: [], eventsRecording: true, at: '2026-12-22T10:00:00Z',
  journey: { club: { stages: [], people }, academy: { stages: [], people: [person('cand:1', { lane: 'academy' })] } },
});

function dbWith(full: boolean) {
  const db = createMemoryDb({ schema: {
    signup_requests: full ? ['id', 'source', 'channel', 'decided_by_id', 'approved_at', 'rejected_at'] : ['id', 'source', 'approved_at'],
    athletes: full ? ['id', 'name', 'availability', 'availability_reason', 'left_reason', 'removed_at'] : ['id', 'name'],
  } });
  db.tables.signup_requests.push(
    { id: 'r-req:w', source: 'public-form', channel: 'app_ios', decided_by_id: null, approved_at: null, rejected_at: null },
    { id: 'r-a', source: 'strava-login', channel: 'web', decided_by_id: 'appr', approved_at: '2026-12-02T09:00:00Z', rejected_at: null },
  );
  db.tables.athletes.push(
    { id: 'a', name: 'א', availability: 'injured', availability_reason: 'injury', left_reason: null, removed_at: null },
    { id: 'appr', name: 'מאשר', availability: 'active', availability_reason: null, left_reason: null, removed_at: null },
  );
  return db;
}

describe('onboarding-funnel lifecycle extras', () => {
  it('adds the fields and leaves every existing one as it was', async () => {
    const people = [person('req:w', { at: 'approved', owner: 'staff', waitingHours: 30, stuck: true }), person('a', { source: 'strava-login' })];
    const before = answer(people);
    const out = await withLifecycleExtras(dbWith(true).client, before, { staff: true });
    expect(out.slaHours).toEqual({ warn: 24, late: 72 });
    const [w, a] = out.journey.club.people;
    expect(w).toMatchObject({ ...people[0], sla: 'warn', channel: 'app_ios', decidedBy: null, lifecycle: null });
    expect(a).toMatchObject({ ...people[1], sla: null, channel: 'web', decidedBy: { name: 'מאשר', at: '2026-12-02T09:00:00Z' },
      lifecycle: { availability: 'injured', leftAt: null, reason: 'injury' } });
    expect(out.journey.academy).toEqual(before.journey.academy);
    expect(out.summary).toEqual(before.summary);
  });

  it('an approver who is not staff gets no pause, injury or leave at all; staff do not get why somebody left', async () => {
    const db = dbWith(true);
    const one = async (opts?: object) => (await withLifecycleExtras(db.client, answer([person('a')]), opts)).journey.club.people[0] as unknown as { lifecycle: unknown };
    expect((await one()).lifecycle).toBeNull();
    Object.assign(db.tables.athletes[0], { removed_at: '2026-12-20T10:00:00Z', left_reason: 'cost' });
    expect((await one({ staff: true })).lifecycle).toMatchObject({ reason: null });
    expect((await one({ staff: true, leaveReasons: true })).lifecycle).toMatchObject({ reason: 'cost' });
  });

  it('the route tells who is staff', () => {
    expect(readFileSync('src/app/api/admin/onboarding-funnel/route.ts', 'utf8')).toContain('staff: auth.user.isStaff || auth.user.isSuperUser');
  });

  it('before migrations 207 / 208 / 458: the fields are null, not a failure', async () => {
    const out = await withLifecycleExtras(dbWith(false).client, answer([person('a', { at: 'approved', owner: 'staff', waitingHours: 100 })]), { staff: true });
    expect(out.journey.club.people[0]).toMatchObject({ sla: 'late', channel: null, lifecycle: null, decidedBy: { name: null, at: '2026-12-02T09:00:00Z' } });
  });
});
