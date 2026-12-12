import { describe, expect, it } from 'vitest';
import {
  GAP_FLAG_SEC, WATCH_START_WINDOW_MS, buildLists, courseMeters, deriveRow, isBigGap, raceDayCandidates, raceTimeZone,
  startOffsetSec, wallClockMs, withOfficialRecordTimes, type RaceFrame, type RunnerInput, type WatchRun,
} from '@/lib/race-results/match';
import { countPlan, parseBackfillBody, parsePaste, planBackfill, plausibleBand, type RosterEntry } from '@/lib/race-results/backfill';
import { memberView, staffView, unofficialTag } from '@/lib/race-results/view';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// S4: Valencia 06.12.2026, gun 08:15 Madrid = 07:15Z = 09:15 Israel. athlete_activities.start_time is the
// device's wall clock in UTC parts (Convention A), so a Spanish-time watch says 08:16, an Israel-time one 09:16.
const VALENCIA: RaceFrame = { date: '2026-12-06', gunAt: '2026-12-06T07:15:00.000Z', timeZone: 'Europe/Madrid', courseM: 42195 };

let n = 0;
const run = (over: Partial<WatchRun> = {}): WatchRun => ({
  id: `act-${++n}`, athleteId: 'a1', startTime: '2026-12-06T08:16:30', distanceM: 42450, movingSec: 11400, elapsedSec: 11530,
  source: 'garmin', hasMap: true, ...over,
});
const runner = (over: Partial<RunnerInput> = {}): RunnerInput => ({
  athleteId: 'a1', name: 'Dana Levi', bib: '8123', optOut: false, officialSec: 11518, runs: [], decision: null, ...over,
});

describe('the race frame', () => {
  it('Valencia gun in the race zone and in Israel', () => {
    expect(new Date(wallClockMs(VALENCIA.gunAt!, 'Europe/Madrid')!).toISOString()).toBe('2026-12-06T08:15:00.000Z');
    expect(new Date(wallClockMs(VALENCIA.gunAt!, 'Asia/Jerusalem')!).toISOString()).toBe('2026-12-06T09:15:00.000Z');
  });
  it('zone: configured > Valencia → Madrid > Israel', () => {
    expect(raceTimeZone({ name: 'Valencia Marathon' }, null)).toBe('Europe/Madrid');
    expect(raceTimeZone({ name: 'Tel Aviv' }, null)).toBe('Asia/Jerusalem');
    expect(raceTimeZone({ name: 'Valencia' }, 'Europe/Berlin')).toBe('Europe/Berlin');
    expect(raceTimeZone({ name: 'Tel Aviv' }, 'Not/AZone')).toBe('Asia/Jerusalem');
  });
  it('course: race_class, else the distances label', () => {
    expect(courseMeters({ race_class: 'marathon' })).toBe(42195);
    expect(courseMeters({ race_class: 'half' })).toBe(21097);
    expect(courseMeters({ race_class: null, distances: ['42.2K'] })).toBe(42195);
    expect(courseMeters({ race_class: 'trail', distances: [] })).toBeNull();
  });
  it('a watch on Israel time is read in Israel time, not 1 h late', () => {
    expect(startOffsetSec('2026-12-06T09:16:30', VALENCIA)).toBe(90);
    expect(startOffsetSec('2026-12-06T08:16:30', VALENCIA)).toBe(90);
  });
});

describe('finding the watch run', () => {
  it('a real match: the race-day run near the gun, the official time stays the result', () => {
    const r = deriveRow(runner({ runs: [run({ id: 'race' })] }), VALENCIA);
    expect(r.status).toBe('official');
    expect(r.officialSec).toBe(11518);
    expect(r.watch).toMatchObject({ activityId: 'race', sec: 11530, source: 'garmin', hasMap: true, startOffsetSec: 90 });
    expect(r.watch!.paceSecPerKm).toBe(Math.round(11530 / 42.45));
    expect(r.gapSec).toBe(12);
    expect(r.flags).toEqual([]);
  });

  it('no run that day: flagged for staff, still in the official results (f)', () => {
    const r = deriveRow(runner({ runs: [run({ startTime: '2026-12-05T08:16:30' })] }), VALENCIA);
    expect(r.watch).toBeNull();
    expect(r.flags).toEqual(['no_run']);
    const lists = buildLists([r]);
    expect(lists.official.map((p) => p.row.athleteId)).toEqual(['a1']);
    expect(lists.podium).toEqual([{ place: 1, tied: false, athleteId: 'a1' }]);
  });

  it('a runner with no Garmin or Strava at all: the official result appears, no watch', () => {
    const r = deriveRow(runner({ runs: [] }), VALENCIA);
    expect(r).toMatchObject({ status: 'official', officialSec: 11518, watch: null, flags: ['no_run'] });
    expect(memberView([r], VALENCIA, 'he').official[0]).toMatchObject({ place: 1, officialSec: 11518, watch: null });
  });

  it('two different runs the same day near the gun: flagged, neither is guessed', () => {
    const a = run({ id: 'garmin-race', startTime: '2026-12-06T08:14:00' });
    const b = run({ id: 'strava-other', source: 'strava', startTime: '2026-12-06T08:42:00', distanceM: 42000, movingSec: 11000, elapsedSec: 11100 });
    const r = deriveRow(runner({ runs: [a, b] }), VALENCIA);
    expect(r.watch).toBeNull();
    expect(r.flags).toEqual(['multiple_candidates']);
    expect(r.candidates.map((c) => c.activityId).sort()).toEqual(['garmin-race', 'strava-other']);
  });

  it('the Garmin + Strava copy of ONE run is one candidate (the sync dedup), Garmin kept', () => {
    const g = run({ id: 'g' });
    const s = run({ id: 's', source: 'strava', startTime: '2026-12-06T08:16:31', distanceM: 42380, hasMap: true });
    const r = deriveRow(runner({ runs: [s, g] }), VALENCIA);
    expect(r.flags).toEqual([]);
    expect(r.watch?.activityId).toBe('g');
  });

  it('a warm-up, a run too far from the gun and a run off the course are not the race', () => {
    const warm = run({ id: 'warm', startTime: '2026-12-06T07:40:00', distanceM: 2500, movingSec: 900, elapsedSec: 900 });
    const late = run({ id: 'late', startTime: '2026-12-06T10:00:00' });
    const short = run({ id: 'short', distanceM: 39000 });
    expect(raceDayCandidates([warm, late, short], VALENCIA)).toEqual([]);
    const edge = run({ id: 'edge', startTime: '2026-12-06T08:45:00' });
    expect(raceDayCandidates([edge], VALENCIA).map((c) => c.id)).toEqual(['edge']);
    expect(WATCH_START_WINDOW_MS).toBe(30 * 60_000);
  });

  it('a big gap (a stopped watch, pauses) is flagged; the official time still ranks', () => {
    const r = deriveRow(runner({ runs: [run({ elapsedSec: 11518 + 420 })] }), VALENCIA);
    expect(r.flags).toEqual(['big_gap']);
    expect(r.gapSec).toBe(420);
    expect(buildLists([r]).official[0].row.officialSec).toBe(11518);
  });

  it('gap thresholds: over 3 minutes, or over 5% (a 5K)', () => {
    expect(isBigGap(11518, 11518 + GAP_FLAG_SEC)).toBe(false);
    expect(isBigGap(11518, 11518 + GAP_FLAG_SEC + 1)).toBe(true);
    expect(isBigGap(11518, 11518 - GAP_FLAG_SEC - 1)).toBe(true);
    expect(isBigGap(1500, 1575)).toBe(false);
    expect(isBigGap(1500, 1576)).toBe(true);
  });
});

describe('a watch run with no official result (g)', () => {
  const watchOnly = () => deriveRow(runner({ athleteId: 'w1', name: 'Noa Bar', officialSec: null, runs: [run({ athleteId: 'w1', elapsedSec: 10000 })] }), VALENCIA);
  const official = () => deriveRow(runner({ athleteId: 'o1', name: 'Avi Cohen', officialSec: 12000 }), VALENCIA);

  it('listed apart with the tag, after the official list, never on the podium — even when faster', () => {
    const view = memberView([watchOnly(), official()], VALENCIA, 'he');
    expect(view.official.map((r) => r.athleteId)).toEqual(['o1']);
    expect(view.unofficial).toEqual([expect.objectContaining({ place: 1, athleteId: 'w1', tag: he.raceResults.unofficialTag, tagKey: 'raceResults.unofficialTag' })]);
    expect(view.unofficial[0].watch?.sec).toBe(10000);
    expect(view.podium.map((p) => p.athleteId)).toEqual(['o1']);
  });

  it('the tag copy comes from messages, in both locales', () => {
    expect(unofficialTag('he')).toBe('לא רשמי · לפי השעון');
    expect(unofficialTag('en')).toBe(en.raceResults.unofficialTag);
  });

  it('an official result arriving later replaces the tag by itself (derived, not stored)', () => {
    const before = memberView([watchOnly()], VALENCIA, 'he');
    expect(before.unofficial).toHaveLength(1);
    const later = deriveRow(runner({ athleteId: 'w1', name: 'Noa Bar', officialSec: 10060, runs: [run({ athleteId: 'w1', elapsedSec: 10000 })] }), VALENCIA);
    const after = memberView([later], VALENCIA, 'he');
    expect(after.unofficial).toEqual([]);
    expect(after.official[0]).toMatchObject({ athleteId: 'w1', officialSec: 10060, watch: expect.objectContaining({ sec: 10000 }) });
    expect(after.podium).toEqual([{ place: 1, tied: false, athleteId: 'w1' }]);
  });

  it('staff can hide it: gone for members, kept in the staff list as hidden', () => {
    const hidden = deriveRow(runner({ athleteId: 'w1', officialSec: null, runs: [run({ athleteId: 'w1' })], decision: { kind: 'hide' } }), VALENCIA);
    expect(hidden.status).toBe('hidden');
    const m = memberView([hidden], VALENCIA, 'he');
    expect([...m.official, ...m.unofficial, ...m.noTime]).toEqual([]);
    expect(staffView([hidden], VALENCIA, 'he', true).runners[0].status).toBe('hidden');
  });
});

describe('staff decisions', () => {
  it('attach picks one of two candidates; no_run clears the flag; a vanished run is flagged', () => {
    const a = run({ id: 'x1', startTime: '2026-12-06T08:14:00' });
    const b = run({ id: 'x2', source: 'strava', startTime: '2026-12-06T08:42:00' });
    expect(deriveRow(runner({ runs: [a, b], decision: { kind: 'attach', activityId: 'x2' } }), VALENCIA)).toMatchObject({ watch: expect.objectContaining({ activityId: 'x2' }), flags: [] });
    expect(deriveRow(runner({ runs: [], decision: { kind: 'no_run' } }), VALENCIA).flags).toEqual([]);
    expect(deriveRow(runner({ runs: [], decision: { kind: 'attach', activityId: 'gone' } }), VALENCIA).flags).toEqual(['attached_run_missing']);
  });

  it('staff view: thresholds and flag count; members never get flags or candidates', () => {
    const r = deriveRow(runner({ runs: [] }), VALENCIA);
    const s = staffView([r], VALENCIA, 'he', false);
    expect(s).toMatchObject({ flagged: 1, linksReady: false, thresholds: { distanceTolerance: 0.05, startWindowMin: 30, gapFlagSec: 180, gapFlagRatio: 0.05 } });
    expect(JSON.stringify(memberView([r], VALENCIA, 'he'))).not.toMatch(/flags|candidates|decision/);
  });
});

describe('places', () => {
  it('equal official times share a place (1, 1, 3); the unofficial list has its own places', () => {
    const rows = [
      deriveRow(runner({ athleteId: 'a', name: 'A A', bib: '1', officialSec: 11000 }), VALENCIA),
      deriveRow(runner({ athleteId: 'b', name: 'B B', bib: '2', officialSec: 11000 }), VALENCIA),
      deriveRow(runner({ athleteId: 'c', name: 'C C', bib: '3', officialSec: 12000 }), VALENCIA),
      deriveRow(runner({ athleteId: 'd', name: 'D D', bib: '4', officialSec: null, runs: [run({ athleteId: 'd' })] }), VALENCIA),
    ];
    const l = buildLists(rows);
    expect(l.official.map((p) => [p.row.athleteId, p.place])).toEqual([['a', 1], ['b', 1], ['c', 3]]);
    expect(l.unofficial.map((p) => [p.row.athleteId, p.place])).toEqual([['d', 1]]);
  });
});

describe('club records read the official time (c)', () => {
  it('only on the race bucket of the run, re-sorted', () => {
    const entries = [
      { athleteId: 'x', name: 'X', seconds: 11000, date: '2026-10-01', activityId: 'other' },
      { athleteId: 'y', name: 'Y', seconds: 11100, date: '2026-12-06', activityId: 'race' },
    ];
    const official = new Map([['race', { bucket: 'fm', seconds: 10900 }]]);
    const fm = withOfficialRecordTimes('fm', entries, official);
    expect(fm.map((e) => [e.athleteId, e.seconds])).toEqual([['y', 10900], ['x', 11000]]);
    expect(fm[0].officialTime).toBe(true);
    expect(withOfficialRecordTimes('10k', entries, official).map((e) => e.seconds)).toEqual([11000, 11100]);
  });
});

// ─── the backfill paste ──────────────────────────────────────────────────────

const ROSTER: RosterEntry[] = [
  { athleteId: 'a1', bib: '8123', name: 'Dana Levi', optOut: false },
  { athleteId: 'a2', bib: '08124', name: 'Avi Cohen', optOut: false },
  { athleteId: 'a3', bib: null, name: 'Noa Bar', optOut: true },
  { athleteId: 'a4', bib: null, name: 'Yael Cohen', optOut: false },
];

describe('backfill: parsing', () => {
  it("the organizer's table, header included (Tiempo real = chip, Tiempo oficial = gun, the pace ignored)", () => {
    const text = [
      'Pos. oficial\tDorsal\tPos. Cat.\tNombre\tTiempo oficial\tTiempo real\tPromedio real\tCategoría',
      '1234\t8123\t55\tLEVI, DANA\t3:13:40\t3:11:58\t4:33\tF-SENIOR',
    ].join('\n');
    expect(parsePaste(text)).toEqual([{ line: 2, athleteId: null, bib: '8123', name: 'LEVI, DANA', chip: 11518, gun: 11620, times: [], badTime: false }]);
  });

  it('headerless lines: one number = the bib, words = the name, clocks resolved later', () => {
    const [r] = parsePaste('8124 Avi Cohen 3:20:01 3:21:30');
    expect(r).toMatchObject({ bib: '8124', name: 'Avi Cohen', times: [12001, 12090] });
    const [noBib] = parsePaste('Yael Cohen, 3:55:00');
    expect(noBib).toMatchObject({ bib: null, name: 'Yael Cohen', times: [14100] });
    const [two] = parsePaste('17 8124 Avi Cohen 3:20:01');
    expect(two.bib).toBeNull();
  });

  it('body: dryRun is required; provider is preview-only', () => {
    expect(parseBackfillBody({ text: 'x' })).toMatchObject({ code: 'bad_request' });
    expect(parseBackfillBody({ dryRun: false, source: 'provider' })).toMatchObject({ code: 'bad_request' });
    expect(parseBackfillBody({ dryRun: true, source: 'provider' })).toMatchObject({ source: 'provider', rows: [] });
    expect(parseBackfillBody({ dryRun: true, rows: [{ athleteId: 'a4', chip: '3:55:00' }] })).toMatchObject({ rows: [expect.objectContaining({ athleteId: 'a4', chip: 14100 })] });
  });
});

describe('backfill: the plan', () => {
  const plan = (text: string, current = new Map()) => planBackfill(parsePaste(text), ROSTER, current, 42195);

  it('bib (leading zeros ignored), name, chip before gun; gun only is marked', () => {
    const p = plan(['Dorsal,Nombre,Tiempo real,Tiempo oficial', '8124,COHEN AVI,3:20:01,3:21:30', ',Yael Cohen,,3:55:10'].join('\n'));
    expect(p[0]).toMatchObject({ status: 'change', matchedBy: 'bib', seconds: 12001, timeKind: 'chip', gunSec: 12090, runner: { athleteId: 'a2' } });
    expect(p[1]).toMatchObject({ status: 'change', matchedBy: 'name', seconds: 14110, timeKind: 'gun', runner: { athleteId: 'a4' } });
  });

  it("never a stranger's row: a bib with another surname, an ambiguous name, an unknown runner", () => {
    const p = plan(['8123 Moshe Katz 3:11:58', 'Cohen 3:30:00', '9999 Someone Else 3:30:00'].join('\n'));
    expect(p.map((r) => r.reason)).toEqual(['name_mismatch', 'unknown_runner', 'unknown_runner']);
    // "Cohen" alone matches nobody (first + last needed); "Avi Yael Cohen" matches two.
    expect(plan('Avi Yael Cohen 3:30:00')[0].reason).toBe('ambiguous_name');
  });

  it('two rows for one runner: both refused; an implausible time refused; unchanged is idempotent', () => {
    const dup = plan(['8123 3:11:58', 'Dana Levi 3:12:00'].join('\n'));
    expect(dup.map((r) => r.reason)).toEqual(['duplicate_runner', 'duplicate_runner']);
    expect(plan('8123 0:59:00')[0].reason).toBe('implausible_time');
    const same = plan('8123 3:11:58', new Map([['a1', { sec: 11518, source: 'manual' }]]));
    expect(same[0].status).toBe('unchanged');
    const watchOnly = plan('8123 3:11:58', new Map([['a1', { sec: 11600, source: 'livetrack' }]]));
    expect(watchOnly[0]).toMatchObject({ status: 'change', current: { sec: 11600, source: 'livetrack' } });
    expect(countPlan([...dup, ...same])).toEqual({ total: 3, change: 0, unchanged: 1, rejected: 2 });
  });

  it('plausible band follows the course', () => {
    expect(plausibleBand(42195)).toEqual({ min: 6329, max: 32912 });
    expect(plausibleBand(5000)).toEqual({ min: 750, max: 3900 });
  });
});
