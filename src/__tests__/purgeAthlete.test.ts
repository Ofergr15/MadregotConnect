import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import expected from '@/lib/supabase/expected-schema.json';
import { purgeAthlete, SUBJECT_COLUMNS, softRemove } from '@/lib/admin/purge-athlete';
import { createMemoryDb, uid } from './helpers/memory-db';

describe('full delete: what counts as "about the person"', () => {
  it('never deletes rows that only NAME them as somebody else (a coach on a trainee\'s test)', () => {
    expect(SUBJECT_COLUMNS.some(([, c]) => c === 'author_id')).toBe(false);
  });
  it('covers their runs, their posts, their login plumbing and both sides of a follow', () => {
    const has = (t: string, c: string) => SUBJECT_COLUMNS.some(([a, b]) => a === t && b === c);
    expect(has('athlete_activities', 'athlete_id')).toBe(true);
    expect(has('feed_items', 'author_athlete_id')).toBe(true);
    expect(has('push_subscriptions', 'athlete_id')).toBe(true);
    expect(has('athlete_follows', 'follower_id') && has('athlete_follows', 'followee_id')).toBe(true);
  });
});

describe('soft removal: the date they left', () => {
  const COLS = ['id', 'status', 'garmin_auth', 'strava_auth', 'removed_at'];
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T10:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); });
  const remove = async (row: Record<string, unknown>, cols = COLS) => {
    const db = createMemoryDb({ schema: { athletes: cols, push_subscriptions: ['id', 'athlete_id'] } });
    const id = uid();
    db.tables.athletes.push({ id, garmin_auth: 'g', strava_auth: 's', ...row });
    db.tables.push_subscriptions.push({ id: uid(), athlete_id: id });
    expect(await softRemove(db.client as unknown as SupabaseClient, id)).toEqual({ ok: true });
    expect(db.tables.athletes[0]).toMatchObject({ status: 'removed', garmin_auth: null, strava_auth: null });
    expect(db.tables.push_subscriptions).toEqual([]);
    return db.tables.athletes[0].removed_at;
  };
  const NOW = '2027-01-05T10:00:00.000Z', FIRST = '2026-11-20T10:00:00.000Z';

  it('is written the first time', async () => { expect(await remove({ status: 'active', removed_at: null })).toBe(NOW); });
  it('stays the first one when they are removed again', async () => { expect(await remove({ status: 'removed', removed_at: FIRST })).toBe(FIRST); });
  it('is written when they were out with no date', async () => { expect(await remove({ status: 'removed', removed_at: null })).toBe(NOW); });
  it('is new for somebody who came back and left again', async () => { expect(await remove({ status: 'active', removed_at: FIRST })).toBe(NOW); });
  it('not read: nothing changes and it is said; pressed again, the first date stays', async () => {
    let fails = true;
    const id = uid();
    const db = createMemoryDb({ schema: { athletes: COLS, push_subscriptions: ['id', 'athlete_id'] }, fail: (q) => (fails && q.table === 'athletes' && q.columns?.includes('removed_at') ? { message: 'TimeoutError: x' } : null) });
    db.tables.athletes.push({ id, status: 'removed', removed_at: FIRST });
    db.tables.push_subscriptions.push({ id: uid(), athlete_id: id });
    const before = JSON.stringify(db.tables);
    const go = () => softRemove(db.client as unknown as SupabaseClient, id);
    expect(await go()).toEqual({ ok: false, error: 'TimeoutError: x' });
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(db.log.filter((q) => q.op !== 'select')).toEqual([]);
    fails = false;
    expect(await go()).toEqual({ ok: true });
    expect(db.tables.athletes[0].removed_at).toBe(FIRST);
  });
  it('before migration 209 the removal still happens', async () => { expect(await remove({ status: 'active' }, COLS.filter((c) => c !== 'removed_at'))).toBeUndefined(); });
});

describe('full delete: what the server wrote down when it took a workout off their watch', () => {
  it('goes with them, and nobody else\'s line does', async () => {
    const schema = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
    const db = createMemoryDb({ schema });
    const [gone, stays] = [uid(), uid()];
    for (const id of [gone, stays]) {
      db.tables.athletes.push({ id, email: `${id}@example.test`, role: 'runner', status: 'removed' });
      for (const step of ['garmin_connect_failed', 'garmin_connected']) db.tables.onboarding_events.push({ id: uid(), step, athlete_id: id, meta: { via: 'app' } });
      db.tables.client_events.push({ id: uid(), kind: 'watch_left_academy', message: 'taking_off', athlete_id: id });
    }
    const client = Object.assign(db.client, { auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } } });
    const r = await purgeAthlete(client as unknown as SupabaseClient, { id: gone, email: `${gone}@example.test`, strava_athlete_id: null });
    expect(r).toMatchObject({ ok: true, removed: { client_events: 1, onboarding_events: 2 } });
    expect(db.tables.onboarding_events.map((e) => e.athlete_id)).toEqual([stays, stays]);   // their Garmin tries too
    expect(db.tables.client_events.map((e) => e.athlete_id)).toEqual([stays]);
  });
});
