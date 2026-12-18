import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * SC-4 (15.12 gaps): a runner receives their OWN official race result — once, when the chip time is first recorded
 * (the cron job or the staff paste: both go through recordOfficialResult), to that runner only, kind
 * race_official_result_self, category `events`. Flag notif_official_result_self (club scope, default off).
 * The staff push is unchanged. In-memory DB, no real sends.
 */
vi.mock('@/lib/push', () => ({
  notifyAthlete: vi.fn(async () => ({ subscriptions: 1, delivered: 1 })),
  subscriptionsForAthletes: async () => [],
  sendPushLocalized: async () => ({ sent: 0, byAthlete: {} }),
  persistNotifications: async () => {},
}));
let mem: ReturnType<typeof world>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.db.client }));

import { notifyAthlete } from '@/lib/push';
import { FEATURES } from '@/lib/features/flags';
import { KIND_CATEGORY } from '@/lib/notifications/prefs';
import { officialSelfCopy } from '@/lib/race-live/official-results';
import { OFFICIAL_SELF_FEATURE, OFFICIAL_SELF_KIND, recordOfficialResult } from '@/lib/race-live/official-results-server';
import { applyOfficialRows } from '@/lib/race-live/official-manual-server';

const EVENT = '00000000-0000-4000-8000-0000000000e1';

function world() {
  const db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out'],
      athletes: ['id', 'name', 'gender'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'payload', 'occurred_at'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
      events: ['id', 'name', 'location', 'race_class', 'date'],
      race_official_audit: ['event_id', 'kind', 'athlete_id', 'bib', 'seconds', 'previous_seconds', 'previous_source', 'start_at', 'previous_start_at', 'changed_by', 'changed_at'],
    },
    unique: { race_splits: [['event_id', 'athlete_id', 'point']] },
  });
  db.tables.athletes.push({ id: 'a1', name: 'Sample Runner', gender: 'male' }, { id: 'a2', name: 'Dana', gender: 'female' });
  db.tables.race_entries.push({ event_id: EVENT, athlete_id: 'a1', bib: '0001', live_opt_out: false }, { event_id: EVENT, athlete_id: 'a2', bib: '77', live_opt_out: false });
  return { db, t: db.tables };
}
const flagOn = () => mem.t.feature_enablements.push({ feature: OFFICIAL_SELF_FEATURE, scope_type: 'club', scope_id: '*', enabled: true });
const runner = vi.mocked(notifyAthlete);
const staff = vi.fn(async () => ({ recipients: 2, sent: 2 }));
const record = (over: Partial<Parameters<typeof recordOfficialResult>[3]> = {}) =>
  recordOfficialResult(mem.db.client as never, EVENT, { athleteId: 'a1', bib: '0001', chipSec: 7738, name: 'Sample Runner' }, { notify: staff, notifyRunner: runner, ...over });

beforeEach(() => { mem = world(); runner.mockClear(); staff.mockClear(); });

describe('SC-4: the runner hears their own official result', () => {
  it('the flag is default off; the kind sits in `events` (there is no `races` category)', () => {
    expect(FEATURES.notif_official_result_self.defaultEnabled).toBe(false);
    expect(OFFICIAL_SELF_KIND).toBe('race_official_result_self');
    expect(KIND_CATEGORY[OFFICIAL_SELF_KIND]).toBe('events');
  });

  it('flag off: only the staff, as before', async () => {
    const r = await record();
    expect(r).toEqual({ pushed: 2, ledger: true });
    expect(staff).toHaveBeenCalledTimes(1);
    expect(runner).not.toHaveBeenCalled();
  });

  it('flag on: exactly one push, to that runner alone, about their own result; the staff push unchanged', async () => {
    flagOn();
    const r = await record();
    expect(r).toEqual({ pushed: 2, ledger: true });
    expect(runner).toHaveBeenCalledTimes(1);
    const o = runner.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(o).toMatchObject({ athleteId: 'a1', kind: 'race_official_result_self', category: 'events', url: `/events/${EVENT}/live?runner=a1` });
    expect(o.actorAthleteId).toBeUndefined();
    expect((o.copy as (l: string) => { body: string })('en').body).toBe('2:08:58 · official chip time 🏅');
    expect(staff.mock.calls[0]).toEqual([expect.objectContaining({ kind: 'race_official_result', category: 'management', actorAthleteId: 'a1' })]);
  });

  it('once: a re-apply (ledger already there) tells nobody again', async () => {
    flagOn();
    await record({ ledgerHas: true });
    expect(runner).not.toHaveBeenCalled();
  });

  it('no ledger row written → no push (a missed push beats a repeated one)', async () => {
    flagOn();
    const real = mem.db.client.from.bind(mem.db.client);
    (mem.db.client as { from: unknown }).from = (table: string) => {
      const q = real(table);
      if (table === 'scheduled_notifications') q.insert = () => Promise.resolve({ data: null, error: { message: 'boom' } }) as never;
      return q;
    };
    expect(await record()).toEqual({ pushed: 0, ledger: false });
    expect(runner).not.toHaveBeenCalled();
  });

  it('a failing runner push never fails the write or the staff push', async () => {
    flagOn();
    runner.mockRejectedValueOnce(new Error('boom'));
    expect(await record()).toEqual({ pushed: 2, ledger: true });
    expect(staff).toHaveBeenCalledTimes(1);
  });

  it('the staff paste (manual apply) tells each pasted runner their own time, nobody else', async () => {
    flagOn();
    const entries = mem.t.race_entries.map((e) => ({ athleteId: String(e.athlete_id), bib: String(e.bib), name: null, optOut: false }));
    const out = await applyOfficialRows(mem.db.client as never, EVENT, [{ bib: '1', time: '2:08:58', line: 1 }], { ok: true, entries, current: new Map() } as never, 'staff');
    expect(out.summary.applied).toBe(1);
    expect(runner.mock.calls.map((c) => (c[0] as { athleteId: string }).athleteId)).toEqual(['a1']);
  });
});

describe('officialSelfCopy', () => {
  it('he and en at parity', () => {
    expect(officialSelfCopy('he', { chipSec: 7738 })).toEqual({ title: 'התוצאה הרשמית שלך · מרתון ולנסיה', body: '2:08:58 · זמן שבב רשמי 🏅' });
    expect(officialSelfCopy('en', { chipSec: 7738 })).toEqual({ title: 'Your official result · Valencia Marathon', body: '2:08:58 · official chip time 🏅' });
  });
});
