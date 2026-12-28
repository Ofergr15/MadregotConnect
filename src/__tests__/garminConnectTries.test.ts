// The rows that count Garmin connect tries change nothing on the staff's joining screens, whoever tried and however often. Synthetic data only.
import { expect, it } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import he from '../../messages/he.json';
import { readFileSync } from 'node:fs';
import { GARMIN_BRAKE_ERROR, GARMIN_RATE_LIMITED_ERROR, garminFinishLaterError } from '@/lib/garmin/auth-mfa';
import { leadTimeline } from '@/lib/admin/leads';
import { CLIENT_STEPS, ONB_STEPS } from '@/lib/onboarding/events';
import { loadOnboardingJourney } from '@/lib/onboarding/journey-load';
import { createMemoryDb } from './helpers/memory-db';

const OLD = '00000000-0000-4000-8000-000000000001';   // a member from before the funnel
const NEW = '00000000-0000-4000-8000-000000000002';   // joined through it, no watch yet
const LINKED = '00000000-0000-4000-8000-000000000003';
const AT = new Date('2026-12-28T10:00:00Z');
const tables = (expected as { tables: Record<string, { columns: Record<string, string> }> }).tables;
const world = () => {
  const db = createMemoryDb({ schema: Object.fromEntries(Object.entries(tables).map(([t, d]) => [t, Object.keys(d.columns)])) });
  const person = (id: string, created_at: string, more = {}) => db.tables.athletes.push({
    id, name: `Runner ${id.slice(-1)}`, email: `${id}@example.test`, status: 'active', created_at, approved_at: created_at, first_seen_at: created_at,
    last_seen_at: created_at, garmin_authed_at: null, has_garmin: false, has_strava: false, onboarding_tour_seen_at: null, onboarding_completed_at: null, ...more,
  });
  person(OLD, '2026-08-01T00:00:00Z', { has_garmin: true });
  person(NEW, '2026-12-01T00:00:00Z');
  person(LINKED, '2026-12-01T00:00:00Z', { has_garmin: true, garmin_authed_at: '2026-12-02T00:00:00Z' });
  return db;
};
const row = (athlete_id: string, step: string, meta: object, i: number) =>
  ({ id: `00000000-0000-4000-9000-00000000000${i}`, athlete_id, step, meta, created_at: `2026-12-01T0${i}:00:00Z`, device: null, signup_request_id: null });

it('the funnel and the joiners are the same with the rows and without them', async () => {
  const db = world();
  const before = await loadOnboardingJourney(db.client as never, AT);
  expect(before.members.map((m) => m.athleteId).sort()).toEqual([NEW, LINKED]);
  let i = 0;
  for (const id of [OLD, NEW, LINKED]) {
    db.tables.onboarding_events.push(row(id, 'garmin_connect_failed', { code: 'rate_limited', via: 'app', askedGarmin: true }, ++i),
      row(id, 'garmin_connect_failed', { code: 'refused', via: 'website', askedGarmin: true }, ++i), row(id, 'garmin_connected', { via: 'app' }, ++i));
  }
  expect(await loadOnboardingJourney(db.client as never, AT)).toEqual(before);
});
it("a connect on the website is still read, as before", async () => {
  const db = world();
  db.tables.onboarding_events.push(row(NEW, 'garmin_connected', {}, 1));
  const r = await loadOnboardingJourney(db.client as never, AT);
  expect(r.members.find((m) => m.athleteId === NEW)!.reached.watch).toBe('2026-12-01T01:00:00Z');
});
it("a lead's timeline leaves them out", () => {
  const events = [row(NEW, 'garmin_connect_failed', { via: 'app' }, 1), row(NEW, 'garmin_connected', { via: 'app' }, 2), row(NEW, 'garmin_connected', {}, 3)];
  expect(leadTimeline({ athleteId: NEW, signupIds: [], candidateIds: [], refs: [] } as never, { emails: [], touches: [], events }).map((x) => x.at)).toEqual(['2026-12-01T03:00:00Z']);
});
it('a browser cannot write one', () => {
  expect(ONB_STEPS).toContain('garmin_connect_failed');
  expect(CLIENT_STEPS.has('garmin_connect_failed')).toBe(false);
});
it('the server and the website say the same words', () => {
  expect([GARMIN_RATE_LIMITED_ERROR, GARMIN_BRAKE_ERROR]).toEqual([he.garminBusy.notNow, he.garminBusy.soon]);
  expect(garminFinishLaterError(Date.parse('2026-12-28T10:15:00Z'))).toBe(he.garminBusy.finishUntil.replace('{time}', '12:15'));
});
it('the count of the day has a column for a locked account, and does not count it twice', () => {
  const sql = readFileSync('supabase/ops/garmin-connect-tries.sql', 'utf8');
  expect(sql).toContain("meta->>'code' = 'account_locked') AS account_locked");
  expect(sql).toMatch(/NOT IN \('rate_limited', 'account_locked', 'key_file', 'key_file_limited'\)\) AS other_failures/);
  expect(sql.replace(/--.*/g, '')).not.toMatch(/\b(insert|update|delete|alter|create|drop)\b/i);
});
