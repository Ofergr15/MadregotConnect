import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The official results job (lib/race-live/official-results*.ts): dry runs against the recorded
 * Valencia 2025 answer (#412's fixture) and a made-up "strangers" answer. No network: every
 * fetch is a stub, every write lands in an in-memory DB.
 */
vi.mock('@/lib/push', () => ({
  subscriptionsForAthletes: async () => [],
  sendPushLocalized: async () => ({ sent: 0, byAthlete: {} }),
  persistNotifications: async () => {},
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => { throw new Error('no db in this test'); } }));

import {
  BIB_DELAY_MS, OFFICIAL_RESULTS_USER_AGENT, ROUND_BUDGET_MS, blockedReason, categoryConsistent, matchOfficialRow,
  nameConsistent, nextRoundDelayMs, officialBlockedCopy, officialResultCopy, parseResultsHtml, roundDue, resultsWindow,
  isValenciaMarathon, EMPTY_STATE,
} from '@/lib/race-live/official-results';
import { OFFICIAL_STATE_KEY, runOfficialResults } from '@/lib/race-live/official-results-server';
import { reconcile } from '@/lib/race-live/results';
import { raceDayStatus } from '@/lib/race-live/status';
import { createMemoryDb } from './helpers/memory-db';

const fixture = (f: string) => readFileSync(join(__dirname, 'fixtures', f), 'utf8');
const REAL_2025 = fixture('valencia-2025-buscar-row.html');
const STRANGERS = fixture('valencia-2025-buscar-strangers.html');

// Valencia 2026: gun 08:15 CET = 07:15 UTC → results window 11:00–16:00 CET = 10:00–15:00 UTC.
const START = '2026-12-06T08:15:00+01:00';
const at = (hhmm: string) => Date.parse(`2026-12-06T${hhmm}:00+01:00`);

describe('the recorded Valencia 2025 answer', () => {
  it('parses to one row: bib, name, gun and chip time by header, not position', () => {
    const r = parseResultsHtml(REAL_2025);
    expect(r).toEqual({ rows: [{ bib: '1', name: 'RUNNER, SAMPLE', category: 'M-SENIOR', gunSec: 7738, chipSec: 7738 }] });
  });

  it('is our runner when the bib (normalised) and the surname agree', () => {
    const { rows } = parseResultsHtml(REAL_2025) as { rows: any[] };
    const m = matchOfficialRow(rows, { athleteId: 'a1', bib: '001', name: 'Sample Runner', gender: 'male' });
    expect(m).toMatchObject({ ok: true, chipSec: 7738 });
  });

  it('a page without the Dorsal / Tiempo real columns is a layout change, never guessed at', () => {
    expect(parseResultsHtml(REAL_2025.replace('Tiempo real', 'Tiempo neto'))).toEqual({ error: 'layout' });
    expect(parseResultsHtml('<html><body>Mantenimiento</body></html>')).toEqual({ error: 'layout' });
  });
});

describe('a stranger\'s row is never ours', () => {
  const { rows } = parseResultsHtml(STRANGERS) as { rows: any[] };

  it('a search by number that returns longer bibs (asked 12, got 120 and 1203) → no row', () => {
    expect(rows.map((r) => r.bib)).toEqual(['120', '1203', '77']);
    expect(matchOfficialRow(rows, { athleteId: 'a', bib: '12', name: 'First Stranger', gender: 'male' })).toEqual({ ok: false, reason: 'no-row' });
  });

  it('our exact bib with another runner\'s name → refused (our bib must be wrong)', () => {
    expect(matchOfficialRow(rows, { athleteId: 'a', bib: '77', name: 'Dana Cohen', gender: 'female' })).toEqual({ ok: false, reason: 'name-mismatch' });
  });

  it('the right surname but the other sex in the category → refused', () => {
    expect(matchOfficialRow(rows, { athleteId: 'a', bib: '77', name: 'Juana Garcia', gender: 'female' })).toEqual({ ok: false, reason: 'category-mismatch' });
  });

  it('accents and a second surname do not stop a real match', () => {
    expect(matchOfficialRow(rows, { athleteId: 'a', bib: '077', name: 'Juan Garcia', gender: 'male' })).toMatchObject({ ok: true, chipSec: 3 * 3600 + 15 * 60 });
  });

  it('two rows with our bib → ambiguous; a name we cannot compare → skipped; no chip time → not final', () => {
    const dup = [...rows, { ...rows[2], name: 'GARCIA, PEDRO' }];
    expect(matchOfficialRow(dup, { athleteId: 'a', bib: '77', name: 'Juan Garcia', gender: 'male' })).toEqual({ ok: false, reason: 'ambiguous' });
    expect(matchOfficialRow(rows, { athleteId: 'a', bib: '77', name: 'חואן', gender: 'male' })).toEqual({ ok: false, reason: 'name-unknown' });
    const running = [{ ...rows[2], chipSec: null }];
    expect(matchOfficialRow(running, { athleteId: 'a', bib: '77', name: 'Juan Garcia', gender: 'male' })).toEqual({ ok: false, reason: 'not-final' });
    expect(matchOfficialRow([{ ...rows[2], chipSec: 40 * 60 }], { athleteId: 'a', bib: '77', name: 'Juan Garcia', gender: 'male' })).toEqual({ ok: false, reason: 'not-final' });
  });

  it('name and category helpers', () => {
    expect(nameConsistent('Sample Runner', 'RUNNER, SAMPLE')).toBe(true);
    expect(nameConsistent('Sample Runner', 'SAMPLE, OTHER')).toBe(false);
    expect(nameConsistent('', 'RUNNER, SAMPLE')).toBeNull();
    expect(categoryConsistent('male', 'M-SENIOR')).toBe(true);
    expect(categoryConsistent('female', 'F-45')).toBe(true);
    expect(categoryConsistent('female', 'M-45')).toBe(false);
    expect(categoryConsistent(null, 'M-45')).toBeNull();
    expect(categoryConsistent('male', 'MASTER')).toBeNull();
  });
});

describe('refusals', () => {
  it('403, 429 and a captcha page are refusals', () => {
    expect(blockedReason(403, '')).toBe('refused (403)');
    expect(blockedReason(429, '')).toBe('refused (429)');
    expect(blockedReason(200, '<div class="g-recaptcha"></div>')).toBe('captcha');
    expect(blockedReason(200, REAL_2025)).toBeNull();
  });
});

describe('the window: 11:00 → 16:00 Valencia from race_start_at, every 5 minutes, backing off', () => {
  it('is 08:15 + 2:45 → 08:15 + 7:45', () => {
    expect(resultsWindow(START)).toEqual({ fromMs: at('11:00'), toMs: at('16:00') });
    expect(resultsWindow(null)).toBeNull();
  });

  it('due only inside the window, and not twice within 5 minutes', () => {
    expect(roundDue(at('10:55'), START, EMPTY_STATE)).toEqual({ due: false, reason: 'before-window' });
    expect(roundDue(at('11:00'), START, EMPTY_STATE)).toEqual({ due: true });
    expect(roundDue(at('16:01'), START, EMPTY_STATE)).toEqual({ due: false, reason: 'after-window' });
    expect(roundDue(at('12:00'), null, EMPTY_STATE)).toEqual({ due: false, reason: 'no-start-time' });
    const ran = { ...EMPTY_STATE, lastRoundAt: new Date(at('12:00')).toISOString() };
    expect(roundDue(at('12:03'), START, ran)).toEqual({ due: false, reason: 'too-soon' });
    expect(roundDue(at('12:05'), START, ran)).toEqual({ due: true });
  });

  it('doubles the wait after failed rounds, capped at an hour', () => {
    expect([0, 1, 2, 3, 4, 9].map((n) => nextRoundDelayMs(n) / 60_000)).toEqual([5, 10, 20, 40, 60, 60]);
    const failing = { ...EMPTY_STATE, failCount: 2, lastRoundAt: new Date(at('12:00')).toISOString() };
    expect(roundDue(at('12:15'), START, failing)).toEqual({ due: false, reason: 'too-soon' });
    expect(roundDue(at('12:20'), START, failing)).toEqual({ due: true });
  });

  it('only the Valencia marathon event', () => {
    expect(isValenciaMarathon({ name: 'מרתון ולנסיה', location: null, race_class: 'marathon' })).toBe(true);
    expect(isValenciaMarathon({ name: 'Maratón Valencia', location: 'Valencia', race_class: 'marathon' })).toBe(true);
    expect(isValenciaMarathon({ name: 'Medio Maratón Valencia', location: 'Valencia', race_class: 'half' })).toBe(false);
    expect(isValenciaMarathon({ name: 'מרתון תל אביב', location: 'Tel Aviv', race_class: 'marathon' })).toBe(false);
  });
});

describe('copy', () => {
  it('staff push in both languages, no gender slashes', () => {
    expect(officialResultCopy('en', { name: 'Sample Runner', chipSec: 7738 })).toEqual({ title: 'Official result · Valencia Marathon', body: 'Sample Runner · 2:08:58 · official chip time' });
    const he = officialResultCopy('he', { name: 'Sample Runner', chipSec: 7738 });
    expect(he.body).toContain('2:08:58');
    expect(he.body).not.toContain('/');
    expect(officialBlockedCopy('en', 'refused (403)').body).toContain('manual');
  });
});

// ─── the job end to end, against an in-memory DB ─────────────────────────────

const EVENT = '00000000-0000-4000-8000-0000000000e1';
function world(opts: { flag?: boolean } = {}) {
  const db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      race_live_config: ['event_id', 'source', 'active', 'race_start_at', 'poll_from', 'poll_to'],
      events: ['id', 'name', 'location', 'race_class', 'date'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out'],
      athletes: ['id', 'name', 'gender'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'payload', 'occurred_at'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
      app_settings: ['key', 'value', 'updated_at'],
    },
    unique: { race_splits: [['event_id', 'athlete_id', 'point']], app_settings: [['key']] },
  });
  const t = db.tables;
  if (opts.flag !== false) t.feature_enablements.push({ feature: 'race_official_results', scope_type: 'club', scope_id: '*', enabled: true });
  t.race_live_config.push({ event_id: EVENT, source: 'manual', active: true, race_start_at: '2026-12-06T07:15:00.000Z' });
  t.events.push({ id: EVENT, name: 'מרתון ולנסיה', location: 'Valencia', race_class: 'marathon', date: '2026-12-06' });
  t.athletes.push({ id: 'ours', name: 'Sample Runner', gender: 'male' }, { id: 'wrongbib', name: 'Dana Cohen', gender: 'female' }, { id: 'hidden', name: 'Opted Out', gender: null });
  t.race_entries.push(
    { event_id: EVENT, athlete_id: 'ours', bib: '0001', live_opt_out: false },
    // Our race_entries holds 77 for Dana by mistake: the site's bib 77 is Juan García → must not be written.
    { event_id: EVENT, athlete_id: 'wrongbib', bib: '77', live_opt_out: false },
    { event_id: EVENT, athlete_id: 'hidden', bib: '555', live_opt_out: true },
  );
  // Her watch already wrote a finish; the official time must win in the reconcile.
  t.race_splits.push({ event_id: EVENT, athlete_id: 'ours', point: 'finish', elapsed_sec: 7790, source: 'livetrack', recorded_at: 'x' });
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const page = (bib: string) => (bib === '1' || bib === '0001' ? REAL_2025 : STRANGERS);
  let respond = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(page(new URLSearchParams(String(init.body)).get('txtdorsal') ?? ''));
  }) as unknown as typeof fetch;
  const notify = vi.fn(async () => ({ recipients: 2, sent: 2 }));
  const sleeps: number[] = [];
  const deps = (nowMs: number) => ({ nowMs, fetcher, notify, sleep: async (ms: number) => { sleeps.push(ms); }, clock: () => 0 });
  return { db: db.client, t, calls, notify, sleeps, deps, setRespond: (f: typeof respond) => { respond = f; } };
}

describe('runOfficialResults (dry run against recorded pages)', () => {
  it('flag off (the default): not one request, nothing written', async () => {
    const w = world({ flag: false });
    const out = await runOfficialResults(w.db, w.deps(at('12:00')));
    expect(out).toEqual({ flag: false, events: [] });
    expect(w.calls).toHaveLength(0);
    expect(w.t.app_settings).toHaveLength(0);
  });

  it('flag on but outside the window: no request', async () => {
    const w = world();
    const out = await runOfficialResults(w.db, w.deps(at('10:30')));
    expect(out.events[0]).toMatchObject({ ran: false, skipped: 'before-window' });
    expect(w.calls).toHaveLength(0);
  });

  it('inside the window: our bibs only, one sequential POST each, the official chip time written, staff pushed once', async () => {
    const w = world();
    const out = await runOfficialResults(w.db, w.deps(at('11:30')));
    // The opted-out runner is not looked up; the other two are, once each.
    expect(w.calls.map((c) => new URLSearchParams(String(c.init.body)).get('txtdorsal')).sort()).toEqual(['0001', '77']);
    expect(w.calls[0].url).toBe('https://resultados.valenciaciudaddelrunning.com/2026/maraton-buscar.php');
    expect(w.calls[0].init.method).toBe('POST');
    expect((w.calls[0].init.headers as Record<string, string>)['user-agent']).toBe(OFFICIAL_RESULTS_USER_AGENT);
    expect(w.sleeps).toEqual([BIB_DELAY_MS]);

    expect(out.events[0].written).toEqual([{ athleteId: 'ours', bib: '0001', chipSec: 7738 }]);
    expect(out.events[0].skippedRows).toEqual([{ athleteId: 'wrongbib', bib: '77', reason: 'name-mismatch' }]);
    // Official chip time over the watch's finish, at the staff-entry rank.
    const fin = w.t.race_splits.filter((r) => r.athlete_id === 'ours' && r.point === 'finish');
    expect(fin).toEqual([expect.objectContaining({ elapsed_sec: 7738, source: 'manual' })]);
    // Nothing at all for the stranger's row.
    expect(w.t.race_splits.filter((r) => r.athlete_id === 'wrongbib')).toEqual([]);
    // The club card carries the official time.
    expect(w.t.feed_items).toEqual([expect.objectContaining({ author_athlete_id: 'ours', payload: expect.objectContaining({ kind: 'race_result', chipSec: 7738 }) })]);
    // Staff, once, through the staff fan-out (never a member broadcast).
    expect(w.notify).toHaveBeenCalledTimes(1);
    expect(w.notify.mock.calls[0]).toEqual([expect.objectContaining({ kind: 'race_official_result', category: 'management', actorAthleteId: 'ours' })]);

    // Five minutes later: the finished runner is not asked again and the staff are not pushed again.
    w.calls.length = 0;
    await runOfficialResults(w.db, w.deps(at('11:35')));
    expect(w.calls.map((c) => new URLSearchParams(String(c.init.body)).get('txtdorsal'))).toEqual(['77']);
    expect(w.notify).toHaveBeenCalledTimes(1);

    // Two minutes after that: too soon, no request at all.
    w.calls.length = 0;
    await runOfficialResults(w.db, w.deps(at('11:37')));
    expect(w.calls).toHaveLength(0);
  });

  it('the reconcile then ranks the official time above Garmin', () => {
    expect(reconcile({ sec: 7738, source: 'manual' }, { id: 'g', source: 'garmin', distanceM: 42400, sec: 7801, startTime: 'x' })).toEqual({ finishSec: 7738, source: 'manual', deltaToLiveSec: 0 });
  });

  it('a 403 stops the round after one request, is recorded, tells the staff once, and backs off', async () => {
    const w = world();
    w.setRespond(() => new Response('Forbidden', { status: 403 }));
    const out = await runOfficialResults(w.db, w.deps(at('12:00')));
    expect(w.calls).toHaveLength(1);
    expect(out.events[0].error).toBe('refused (403)');
    const state = JSON.parse(w.t.app_settings.find((r) => r.key === OFFICIAL_STATE_KEY)!.value)[EVENT];
    expect(state).toMatchObject({ failCount: 1, lastError: 'refused (403)' });
    expect(w.notify).toHaveBeenCalledTimes(1);
    expect(w.notify.mock.calls[0]).toEqual([expect.objectContaining({ kind: 'race_official_result', tag: `race-official-blocked-${EVENT}` })]);
    expect(w.t.race_splits.filter((r) => r.source === 'manual')).toEqual([]);

    // Backing off: 5 minutes later is too soon after a failed round (10 min).
    await runOfficialResults(w.db, w.deps(at('12:05')));
    expect(w.calls).toHaveLength(1);
    // 10 minutes: asks again, refused again — recorded, but the staff are not told twice.
    await runOfficialResults(w.db, w.deps(at('12:10')));
    expect(w.calls).toHaveLength(2);
    expect(w.notify).toHaveBeenCalledTimes(1);
    const again = JSON.parse(w.t.app_settings.find((r) => r.key === OFFICIAL_STATE_KEY)!.value)[EVENT];
    expect(again.failCount).toBe(2);

    // The staff status screen says what to do.
    const status = raceDayStatus({ nowMs: at('12:11'), runners: [], poller: null, official: again });
    expect(status.errors[0]).toMatchObject({ source: 'official' });
    expect(status.errors[0].message).toContain('use manual chip entry');
  });

  it('a network error on every bib is a failed round (backoff), not a refusal', async () => {
    const w = world();
    const failing = (async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch;
    const out = await runOfficialResults(w.db, { ...w.deps(at('12:00')), fetcher: failing });
    expect(out.events[0].error).toMatch(/unreachable/);
    expect(w.notify).not.toHaveBeenCalled();
  });

  it('stops at the round budget and starts with the unreached bib next round', async () => {
    const w = world();
    let now = 0;
    const out = await runOfficialResults(w.db, { ...w.deps(at('12:00')), clock: () => { const t = now; now += ROUND_BUDGET_MS / 2; return t; } });
    expect(out.events[0].asked).toBe(1);
    const firstAsked = new URLSearchParams(String(w.calls[0].init.body)).get('txtdorsal');
    w.calls.length = 0;
    now = 0;
    await runOfficialResults(w.db, { ...w.deps(at('12:05')), clock: () => { const t = now; now += ROUND_BUDGET_MS / 2; return t; } });
    expect(new URLSearchParams(String(w.calls[0].init.body)).get('txtdorsal')).not.toBe(firstAsked);
  });
});

describe('the tick', () => {
  it('checks cron_paused before anything, and runs the job behind its own try', () => {
    const src = readFileSync(join(__dirname, '../app/api/cron/tick/route.ts'), 'utf8');
    const paused = src.indexOf('if (await cronPaused()) return');
    const job = src.indexOf('runOfficialResults(supabase');
    expect(paused).toBeGreaterThan(0);
    expect(job).toBeGreaterThan(paused);
    expect(src.slice(job, job + 600)).toContain("cron.fail('race official results'");
  });
});
