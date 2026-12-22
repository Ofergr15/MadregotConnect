import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DetectorKey, Finding } from '@/lib/bugs/detectors';

/**
 * lib/bugs/run.ts — the nightly pass around the pure detectors (those are pinned in bugDetectors.test.ts).
 * What is checked here: what each detector is fed from the tables (credentials filtered on, never read),
 * that a missing table skips only its own detectors and the five client ones report "not checked" rather
 * than a clean zero, muted detectors, the open-vs-refresh filing on finding_key, and storageMissing.
 */

const produced: Partial<Record<DetectorKey, Finding | Finding[] | null>> = {};
const fedWith: Record<string, unknown[]> = {};
const spy = (name: string, key: DetectorKey, list: boolean) => (...args: unknown[]) => {
  fedWith[name] = args;
  const v = produced[key];
  return list ? (v ? (Array.isArray(v) ? v : [v]) : []) : (Array.isArray(v) ? v[0] : v ?? null);
};
vi.mock('@/lib/bugs/detectors', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/bugs/detectors')>();
  return {
    ...real,
    detectGarminSilent: spy('garmin', 'garmin_silent', false),
    detectPushOrphan: spy('push', 'push_orphan', false),
    detectParseGap: spy('parse', 'parse_gap', false),
    detectDuplicateAthlete: spy('dup', 'duplicate_athlete', false),
    detectPhantomActivity: spy('phantom', 'phantom_activity', false),
    detectSuspiciousPace: spy('pace', 'suspicious_pace', false),
    detectClientError: spy('clientError', 'client_error', true),
    detectBlankScreen: spy('blank', 'blank_screen', true),
    detectDroppedForm: spy('dropped', 'dropped_form', true),
    detectServerError: spy('server', 'server_error', true),
    detectStuckVersion: spy('stuck', 'stuck_version', true),
  };
});
vi.mock('@/lib/auth/test-accounts', () => ({ TEST_ACCOUNT_IDS: new Set(['test-acct']) }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '9.9.9' }));

const { runDetectors } = await import('@/lib/bugs/run');
const { CLIENT_DETECTORS, LIVE_DETECTORS } = await import('@/lib/bugs/detectors');

// ── a small recording stand-in for the supabase query builder ─────────────────────────────────────────────

interface Q { table: string; op: 'select' | 'insert' | 'update' | 'upsert'; cols?: string; filters: string[]; payload?: unknown }
type Res = { data: unknown; error: unknown };
const MISSING = { code: 'PGRST205', message: 'missing' };

function fakeDb(answer: (q: Q) => Res) {
  const calls: Q[] = [];
  const from = (table: string) => {
    const q: Q = { table, op: 'select', filters: [] };
    calls.push(q);
    const f = (name: string) => (...a: unknown[]) => { q.filters.push(`${name}:${a.map(String).join(',')}`); return b; };
    const b: Record<string, unknown> = {
      select: (cols: string) => { if (q.op === 'select') q.cols = cols; return b; },
      eq: f('eq'), in: f('in'), not: f('not'), like: f('like'), gte: f('gte'), order: f('order'), limit: f('limit'), range: f('range'),
      insert: (p: unknown) => { q.op = 'insert'; q.payload = p; return b; },
      update: (p: unknown) => { q.op = 'update'; q.payload = p; return b; },
      upsert: (p: unknown) => { q.op = 'upsert'; q.payload = p; return b; },
      maybeSingle: () => Promise.resolve(answer(q)),
      then: (ok: (r: Res) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(answer(q)).then(ok, bad),
    };
    return b;
  };
  return { client: { from } as never, calls };
}

const NOW = Date.now();
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();

/** The default night: every table there, a small club, nothing filed yet. */
function tables(over: Partial<Record<string, (q: Q) => Res>> = {}) {
  const filed = new Map<string, string>(); // finding_key → id
  const base: Record<string, (q: Q) => Res> = {
    athletes: (q) => {
      if (q.filters.some((x) => x.startsWith('not:garmin_auth'))) return { data: [{ id: 'a1' }], error: null };
      if (q.filters.some((x) => x.startsWith('not:strava_auth'))) return { data: [{ id: 'a2' }], error: null };
      if (q.filters.some((x) => x.startsWith('like:email'))) return { data: [{ id: 'a3' }], error: null };
      if (q.cols?.includes('garmin_last_sync_at')) return { data: [{ id: 'a1', name: 'Dana' }, { id: 'a2', name: 'Noa' }], error: null };
      return { data: [{ id: 'a1', name: 'Dana' }, { id: 'a3', name: 'Dana' }], error: null };
    },
    athlete_activities: () => ({
      data: [
        { id: 'r2', athlete_id: 'a1', start_time: iso(1), duration: 1, distance: 1, has_polyline: true, source: 'garmin' },
        { id: 'r1', athlete_id: 'a1', start_time: iso(3), duration: 1, distance: 1, has_polyline: true, source: 'garmin' },
      ],
      error: null,
    }),
    push_subscriptions: () => ({ data: [{ id: 's1', athlete_id: 'a1', created_at: iso(10), last_success_at: null }], error: null }),
    weekly_plans: () => ({
      data: [
        { id: 'p1', athlete_id: null, week_start_date: '2026-12-06', parsed_workouts: [{}, {}, {}] },
        { id: 'p2', athlete_id: 'a1', week_start_date: '2026-12-06', parsed_workouts: { group1: {} } },
      ],
      error: null,
    }),
    client_events: () => ({
      data: [
        { id: 'e1', athlete_id: 'a1', kind: 'error', route: '/', message: 'x', app_version: '1', created_at: iso(1) },
        { id: 'e2', athlete_id: 'test-acct', kind: 'error', route: '/', message: 'x', app_version: '1', created_at: iso(1) },
      ],
      error: null,
    }),
    bug_detectors: (q) => (q.op === 'upsert' ? { data: null, error: null } : { data: [], error: null }),
    feedback: (q) => {
      if (q.op === 'select') {
        const key = q.filters.find((x) => x.startsWith('eq:finding_key,'))?.slice('eq:finding_key,'.length);
        const id = key ? filed.get(key) : undefined;
        return { data: id ? { id, first_seen_version: '1.0.0' } : null, error: null };
      }
      return { data: null, error: null };
    },
  };
  const all = { ...base, ...over };
  return {
    filed,
    answer: (q: Q): Res => (all[q.table] ? all[q.table]!(q) : { data: null, error: MISSING }),
  };
}

const finding = (detector: DetectorKey, key: string, affected = 1, strength: Finding['strength'] = 'finding'): Finding =>
  ({ detector, key, title: `${detector} ${key}`, affected, strength, evidence: { n: affected } } as unknown as Finding);

beforeEach(() => {
  for (const k of Object.keys(produced)) delete produced[k as DetectorKey];
  for (const k of Object.keys(fedWith)) delete fedWith[k];
});

describe('runDetectors: what the detectors are fed', () => {
  it('builds the provider roster from three reads and the latest run per athlete', async () => {
    const t = tables();
    const db = fakeDb(t.answer);
    await runDetectors(db.client);
    const [athletes, now] = fedWith.garmin as [Array<Record<string, unknown>>, number];
    expect(athletes).toEqual([
      { id: 'a1', name: 'Dana', lastActivityAt: iso(1), garminConnected: true, stravaConnected: false },
      { id: 'a2', name: 'Noa', lastActivityAt: null, garminConnected: false, stravaConnected: true },
    ]);
    expect(typeof now).toBe('number');
  });

  it('never selects a credential column or the email — it filters on them', async () => {
    const db = fakeDb(tables().answer);
    await runDetectors(db.client);
    const athleteSelects = db.calls.filter((c) => c.table === 'athletes').map((c) => c.cols ?? '');
    expect(athleteSelects.length).toBe(5);
    for (const cols of athleteSelects) expect(cols).not.toMatch(/garmin_auth|strava_auth|email/);
    expect(db.calls.some((c) => c.filters.includes('not:garmin_auth,is,null'))).toBe(true);
    expect(db.calls.some((c) => c.filters.includes('like:email,strava_%'))).toBe(true);
  });

  it('counts a plan\'s workouts only when parsed_workouts is an array', async () => {
    await runDetectors(fakeDb(tables().answer).client);
    expect(fedWith.parse[0]).toEqual([
      { id: 'p1', athlete_id: null, week_start_date: '2026-12-06', workoutCount: 3 },
      { id: 'p2', athlete_id: 'a1', week_start_date: '2026-12-06', workoutCount: 0 },
    ]);
  });

  it('marks the synthetic Strava rows on the duplicate-name input', async () => {
    await runDetectors(fakeDb(tables().answer).client);
    expect(fedWith.dup[0]).toEqual([
      { id: 'a1', name: 'Dana', synthetic: false },
      { id: 'a3', name: 'Dana', synthetic: true },
    ]);
  });

  it('drops test accounts from the client events and gives stuck-version the app version', async () => {
    await runDetectors(fakeDb(tables().answer).client);
    const events = fedWith.clientError[0] as Array<{ id: string }>;
    expect(events.map((e) => e.id)).toEqual(['e1']);
    expect(fedWith.stuck[1]).toBe('9.9.9');
  });

  it('reads detector kinds only: tester trace rows (native_trace) never reach the detectors', async () => {
    const db = fakeDb(tables().answer);
    await runDetectors(db.client);
    const read = db.calls.find((c) => c.table === 'client_events' && c.op === 'select');
    expect(read?.filters).toContain('in:kind,error,api_error,blank,form_abandon,boot');
    expect(read?.filters.join(' ')).not.toMatch(/screen_view|api_result/);
  });
});

describe('runDetectors: missing tables', () => {
  it('a missing activities table is skipped by name; the other detectors still run', async () => {
    const t = tables({ athlete_activities: () => ({ data: null, error: MISSING }) });
    const r = await runDetectors(fakeDb(t.answer).client);
    expect(r.skipped).toContain('athlete_activities');
    expect(fedWith.phantom[0]).toEqual([]);
    expect(fedWith.push).toBeDefined();
  });

  it('no client_events table: the five client detectors are not checked, not "clean"', async () => {
    const t = tables({ client_events: () => ({ data: null, error: MISSING }) });
    const db = fakeDb(t.answer);
    const r = await runDetectors(db.client);
    expect(r.skipped).toContain('client_events');
    expect(r.notChecked).toEqual(CLIENT_DETECTORS);
    expect(fedWith.clientError).toBeUndefined();
    const upsert = db.calls.find((c) => c.table === 'bug_detectors' && c.op === 'upsert');
    const keys = (upsert?.payload as Array<{ key: string }>).map((x) => x.key);
    expect(keys).toEqual(LIVE_DETECTORS.filter((k) => !CLIENT_DETECTORS.includes(k)));
  });

  it('every read failing still finishes, and names each table it skipped', async () => {
    const t = tables({
      athletes: () => ({ data: null, error: MISSING }),
      athlete_activities: () => ({ data: null, error: MISSING }),
      push_subscriptions: () => ({ data: null, error: MISSING }),
      weekly_plans: () => ({ data: null, error: MISSING }),
      client_events: () => ({ data: null, error: MISSING }),
    });
    const r = await runDetectors(fakeDb(t.answer).client);
    expect(r.skipped.sort()).toEqual(['athlete_activities', 'athletes', 'client_events', 'push_subscriptions', 'weekly_plans']);
    expect(r.findings).toEqual([]);
  });
});

describe('runDetectors: filing', () => {
  it('opens new findings as status new, high priority from 5 affected, stamped with the version', async () => {
    produced.garmin_silent = finding('garmin_silent', 'g:1', 5);
    produced.push_orphan = finding('push_orphan', 'p:1', 2);
    const db = fakeDb(tables().answer);
    const r = await runDetectors(db.client);
    expect(r).toMatchObject({ opened: 2, refreshed: 0, storageMissing: false, notChecked: [] });
    const inserts = db.calls.filter((c) => c.table === 'feedback' && c.op === 'insert').map((c) => c.payload as Record<string, unknown>);
    expect(inserts).toHaveLength(2);
    expect(inserts[0]).toMatchObject({
      source: 'detector', detector: 'garmin_silent', finding_key: 'g:1', affected_count: 5, status: 'new',
      priority: 'high', first_seen_version: '9.9.9', category: 'bug_report', message: 'garmin_silent g:1',
    });
    expect(inserts[1]).toMatchObject({ priority: 'normal' });
  });

  it('a known finding_key refreshes the row and never rewrites first_seen_version or status', async () => {
    produced.parse_gap = finding('parse_gap', 'pg:1');
    const t = tables();
    t.filed.set('pg:1', 'fb-1');
    const db = fakeDb(t.answer);
    const r = await runDetectors(db.client);
    expect(r).toMatchObject({ opened: 0, refreshed: 1 });
    const upd = db.calls.find((c) => c.table === 'feedback' && c.op === 'update')!;
    expect(upd.filters).toContain('eq:id,fb-1');
    expect(upd.payload).not.toHaveProperty('first_seen_version');
    expect(upd.payload).not.toHaveProperty('status');
    expect(upd.payload).not.toHaveProperty('priority');
  });

  it('returns the findings strongest first (keepProvable order)', async () => {
    produced.garmin_silent = finding('garmin_silent', 'weak', 9, 'weak');
    produced.push_orphan = finding('push_orphan', 'small', 1);
    produced.client_error = [finding('client_error', 'big', 4), finding('client_error', 'other', 2)];
    const r = await runDetectors(fakeDb(tables().answer).client);
    expect(r.findings.map((f) => f.key)).toEqual(['big', 'other', 'small', 'weak']);
  });

  it('muted detectors are not filed and not counted', async () => {
    produced.garmin_silent = finding('garmin_silent', 'g:1');
    produced.push_orphan = finding('push_orphan', 'p:1');
    const t = tables({
      bug_detectors: (q) => (q.op === 'upsert' ? { data: null, error: null } : { data: [{ key: 'garmin_silent' }], error: null }),
    });
    const db = fakeDb(t.answer);
    const r = await runDetectors(db.client);
    expect(r.findings.map((f) => f.detector)).toEqual(['push_orphan']);
    const state = db.calls.find((c) => c.table === 'bug_detectors' && c.op === 'upsert')!.payload as Array<{ key: string; last_found_count: number }>;
    expect(state.find((s) => s.key === 'garmin_silent')?.last_found_count).toBe(0);
    expect(state.find((s) => s.key === 'push_orphan')?.last_found_count).toBe(1);
  });

  it('records a zero for every checked detector that found nothing', async () => {
    const db = fakeDb(tables().answer);
    await runDetectors(db.client);
    const state = db.calls.find((c) => c.table === 'bug_detectors' && c.op === 'upsert')!.payload as Array<{ key: string; last_found_count: number; last_run_at: string }>;
    expect(state.map((s) => s.key)).toEqual(LIVE_DETECTORS);
    expect(state.every((s) => s.last_found_count === 0 && !!s.last_run_at)).toBe(true);
  });

  it('storageMissing when the feedback read fails (migration 117 not applied) — nothing is inserted', async () => {
    produced.garmin_silent = finding('garmin_silent', 'g:1');
    const t = tables({ feedback: () => ({ data: null, error: { code: '42703', message: 'no column' } }) });
    const db = fakeDb(t.answer);
    const r = await runDetectors(db.client);
    expect(r).toMatchObject({ opened: 0, refreshed: 0, storageMissing: true });
    expect(db.calls.some((c) => c.table === 'feedback' && c.op !== 'select')).toBe(false);
  });

  it('storageMissing when the insert fails', async () => {
    produced.garmin_silent = finding('garmin_silent', 'g:1');
    const t = tables({ feedback: (q) => (q.op === 'select' ? { data: null, error: null } : { data: null, error: { code: 'x' } }) });
    expect((await runDetectors(fakeDb(t.answer).client)).storageMissing).toBe(true);
  });

  it('storageMissing when the state table cannot be written, even with nothing found', async () => {
    const t = tables({ bug_detectors: (q) => (q.op === 'upsert' ? { data: null, error: MISSING } : { data: null, error: MISSING }) });
    const r = await runDetectors(fakeDb(t.answer).client);
    expect(r).toMatchObject({ opened: 0, storageMissing: true });
  });
});
