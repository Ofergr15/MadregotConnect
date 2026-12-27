import { describe, it, expect } from 'vitest';
import { buildQueue, paceDeviationSec, reviewKey } from '@/lib/academy/queue';
import type { AcademyWeekReport, WorkoutAdherenceRow } from '@/lib/academy/report';
import { assessPace, DEFAULT_TOLERANCES } from '@/lib/academy/adherence';

// What is under test here is an ORDER, which is the whole product of the queue
// screen: the mentor's evening is spent top-down, so a row in the wrong place is
// not a cosmetic bug, it is a trainee who does not get a message this week.
//
// Each test is one of the ordering rules stated in queue.ts, written so that if
// someone later "simplifies" the urgency bands into a single score, the test says
// which promise broke rather than just going red.

function workout(over: Partial<WorkoutAdherenceRow> & { date: string }): WorkoutAdherenceRow {
  return {
    // `date` comes from the spread below — it is required in the override type, so
    // naming it here too was a value TS could see was about to be overwritten.
    name: over.name ?? 'אימון',
    completed: over.completed ?? true,
    planned: {} as any,
    actual: over.actual ?? ({ id: `act-${over.date}` } as any),
    distance: { status: 'on_target', plannedMin: 10000, plannedMax: 10000, actual: 10000, pct: 0 },
    duration: { status: 'on_target', planned: 3000, actual: 3000, pct: 0, estimated: false },
    pace: { status: 'on_target', plannedMin: 300, plannedMax: 300, comparedMin: 300, comparedMax: 300, actual: 300 },
    score: 1,
    ...over,
  };
}

/** A run at `actual` s/km against a 4:55–5:05 band. */
function paced(date: string, actual: number | null, over: Partial<WorkoutAdherenceRow> = {}) {
  return workout({
    date,
    pace: { status: assessPace(actual, 295, 305), plannedMin: 295, plannedMax: 305, comparedMin: 295, comparedMax: 305, actual },
    ...over,
  });
}

function report(athletes: { athleteId: string; name: string; workouts: WorkoutAdherenceRow[] }[]): AcademyWeekReport {
  return {
    weekStart: '2026-09-13',
    weekEnd: '2026-09-19',
    tolerances: DEFAULT_TOLERANCES,
    athletes: athletes.map(a => ({
      athleteId: a.athleteId,
      name: a.name,
      week: {
        plannedCount: a.workouts.length,
        completedCount: a.workouts.filter(w => w.completed).length,
        completionRate: 0,
        avgScore: 0,
        workouts: a.workouts,
      },
    })),
  };
}

describe('paceDeviationSec', () => {
  it('signs the deviation the way the feedback table does: negative ran faster', () => {
    expect(paceDeviationSec(paced('2026-09-14', 283))).toBe(-12);
    expect(paceDeviationSec(paced('2026-09-14', 317))).toBe(12);
  });

  it('is 0 inside the band, and null when there is nothing to compare', () => {
    expect(paceDeviationSec(paced('2026-09-14', 300))).toBe(0);
    expect(paceDeviationSec(paced('2026-09-14', null))).toBeNull();
  });

  it('is 0 while the run still counts as on target: the tolerance is the score\'s own', () => {
    expect(paceDeviationSec(paced('2026-09-14', 308))).toBe(0);
    expect(paceDeviationSec(paced('2026-09-14', 285))).toBe(0);
    // Past it, the whole distance from the band, not what is left after the tolerance.
    expect(paceDeviationSec(paced('2026-09-14', 316))).toBe(11);
    const q = buildQueue(report([{ athleteId: 'a', name: 'א', workouts: [paced('2026-09-14', 308)] }]), new Set());
    expect(q.rows[0].reason).toBe('unreviewed');
  });

  it('measures against the band the status was judged on, not the work band', () => {
    // A session with a warmup: the work band is 4:00–4:10, the whole-session band
    // it is actually graded against is 4:50–5:10. Measuring off the work band would
    // report this perfectly-run session as 55 seconds slow.
    const w = workout({
      date: '2026-09-14',
      pace: { status: 'on_target', plannedMin: 240, plannedMax: 250, comparedMin: 290, comparedMax: 310, actual: 305 },
    });
    expect(paceDeviationSec(w)).toBe(0);
  });
});

describe('buildQueue ordering', () => {
  it('puts a missed session above any deviation, however large', () => {
    const q = buildQueue(report([
      { athleteId: 'a', name: 'Alon', workouts: [paced('2026-09-14', 360)] },      // 55 s/km slow
      { athleteId: 'b', name: 'Bar', workouts: [workout({ date: '2026-09-14', completed: false, actual: null })] },
    ]), new Set());
    expect(q.rows.map(r => r.athleteId)).toEqual(['b', 'a']);
    expect(q.rows[0].reason).toBe('missed');
    expect(q.rows[1].reason).toBe('off_target');
  });

  it('drops a reviewed week below every unreviewed one', () => {
    const q = buildQueue(report([
      // Reviewed, and it was the worst week of the two by a wide margin.
      { athleteId: 'a', name: 'Alon', workouts: [paced('2026-09-14', 400)] },
      // Unreviewed and entirely on target — nothing to say, but nobody has said it.
      { athleteId: 'b', name: 'Bar', workouts: [paced('2026-09-14', 300)] },
    ]), new Set(['a|2026-09-14']));
    expect(q.rows.map(r => r.athleteId)).toEqual(['b', 'a']);
    expect(q.rows[1].reason).toBe('reviewed');
  });

  it('orders two off-target weeks by magnitude, either direction', () => {
    const q = buildQueue(report([
      { athleteId: 'slow', name: 'A', workouts: [paced('2026-09-14', 317)] },  // +12
      { athleteId: 'fast', name: 'B', workouts: [paced('2026-09-14', 275)] },  // −20
    ]), new Set());
    // Running 20 s/km too fast is as much a coaching event as running slow — an easy
    // run done hard is the most common way an academy week goes wrong.
    expect(q.rows.map(r => r.athleteId)).toEqual(['fast', 'slow']);
  });

  it('orders by how many sessions were missed before it looks at the numbers', () => {
    const missed = (date: string) => workout({ date, completed: false, actual: null });
    const q = buildQueue(report([
      { athleteId: 'one', name: 'A', workouts: [missed('2026-09-14'), paced('2026-09-16', 340)] },
      { athleteId: 'two', name: 'B', workouts: [missed('2026-09-14'), missed('2026-09-16')] },
    ]), new Set());
    expect(q.rows.map(r => r.athleteId)).toEqual(['two', 'one']);
  });

  it('breaks a tie by name so the order does not shuffle between refreshes', () => {
    const q = buildQueue(report([
      { athleteId: 'z', name: 'Yuval', workouts: [paced('2026-09-14', 300)] },
      { athleteId: 'a', name: 'Amit', workouts: [paced('2026-09-14', 300)] },
    ]), new Set());
    expect(q.rows.map(r => r.name)).toEqual(['Amit', 'Yuval']);
  });
});

describe('buildQueue headline', () => {
  it('names the FIRST missed session, because consecutive misses are one story', () => {
    const missed = (date: string) => workout({ date, completed: false, actual: null, name: `ריצה ${date}` });
    const q = buildQueue(report([
      { athleteId: 'a', name: 'A', workouts: [missed('2026-09-17'), missed('2026-09-15')] },
    ]), new Set());
    expect(q.rows[0].headline?.date).toBe('2026-09-15');
  });

  it('names the worst session when the row is here for a deviation', () => {
    const q = buildQueue(report([
      { athleteId: 'a', name: 'A', workouts: [paced('2026-09-14', 308), paced('2026-09-16', 330)] },
    ]), new Set());
    expect(q.rows[0].headline?.date).toBe('2026-09-16');
  });

  it('never headlines a session that has already been reviewed', () => {
    // The 25-second run is done and answered; the row is still here for the other one.
    const q = buildQueue(report([
      { athleteId: 'a', name: 'A', workouts: [paced('2026-09-14', 330), paced('2026-09-16', 308)] },
    ]), new Set(['a|2026-09-14']));
    expect(q.rows[0].headline?.date).toBe('2026-09-16');
  });
});

describe('buildQueue counts', () => {
  it('does not count a missed session as run perfectly', () => {
    const q = buildQueue(report([
      { athleteId: 'a', name: 'A', workouts: [workout({ date: '2026-09-14', completed: false, actual: null })] },
    ]), new Set());
    // null, not 0: 0 means "inside the band", which is the opposite of what happened.
    expect(q.rows[0].headline?.deviationSec).toBeNull();
    expect(q.rows[0].pendingCount).toBe(0);
    expect(q.rows[0].missedCount).toBe(1);
  });

  it('totals the mentor workload rather than the club performance', () => {
    const q = buildQueue(report([
      { athleteId: 'a', name: 'A', workouts: [paced('2026-09-14', 330), paced('2026-09-16', 300)] },
      { athleteId: 'b', name: 'B', workouts: [workout({ date: '2026-09-14', completed: false, actual: null })] },
    ]), new Set(['a|2026-09-16']));
    expect(q.totals).toEqual({ athletes: 2, pending: 1, missed: 1, reviewed: 1 });
  });
});

describe('launch N11 — today and the days after it are not missed yet', () => {
  it('counts only sessions dated before today, and the week is not "missed" on its Tuesday', () => {
    const q = buildQueue(report([{
      athleteId: 'a', name: 'א',
      workouts: [
        workout({ date: '2026-09-13', completed: false }),
        workout({ date: '2026-09-15', completed: false }),
        workout({ date: '2026-09-17', completed: false }),
      ],
    }]), new Set(), { today: '2026-09-15' });
    expect(q.rows[0].missedCount).toBe(1);
    expect(q.totals.missed).toBe(1);
  });

  it('a run that carries pain or a note goes above a missed week', () => {
    const q = buildQueue(report([
      { athleteId: 'missed', name: 'א', workouts: [workout({ date: '2026-09-13', completed: false })] },
      { athleteId: 'pain', name: 'ב', workouts: [paced('2026-09-14', 300)] },
    ]), new Set(), { today: '2026-09-16', flagged: [{ athleteId: 'pain', activityId: 'act-2026-09-14', date: '2026-09-14' }] });
    expect(q.rows.map(r => r.athleteId)).toEqual(['pain', 'missed']);
    expect(q.rows[0].headline?.date).toBe('2026-09-14');
  });
});

describe('R9-04: an optional session is never missed', () => {
  const optional = (date: string) => workout({ date, completed: false, actual: null, planned: { optional: true } as never });

  it('not run, it puts nobody above the ones who wait for feedback', () => {
    const q = buildQueue(report([
      { athleteId: 'option', name: 'א', workouts: [optional('2026-09-13')] },
      { athleteId: 'waits', name: 'ב', workouts: [paced('2026-09-14', 300)] },
    ]), new Set(), { today: '2026-09-16' });
    expect(q.rows.map(r => r.athleteId)).toEqual(['waits', 'option']);
    expect(q.totals.missed).toBe(0);
  });

  it('is not the headline of a week that did miss a session', () => {
    const q = buildQueue(report([{ athleteId: 'a', name: 'א', workouts: [
      optional('2026-09-13'), workout({ date: '2026-09-14', completed: false, actual: null }),
    ] }]), new Set(), { today: '2026-09-16' });
    expect(q.rows[0]).toMatchObject({ missedCount: 1, headline: { date: '2026-09-14' } });
  });
});

describe('two runs on one day, reviewed one by one', () => {
  const D = '2026-09-14';
  const run = (id: string, name: string) => workout({ date: D, name, actual: { id } as any });
  const missed = workout({ date: D, name: 'ערב', completed: false, actual: null });
  const of = (workouts: WorkoutAdherenceRow[], ...keys: string[]) => buildQueue(report([{ athleteId: 'a', name: 'א', workouts }]), new Set(keys)).rows[0];

  it('a review of the morning leaves the evening waiting', () => {
    const row = of([run('m', 'בוקר'), run('e', 'ערב')], reviewKey('a', D, 'm'));
    expect(row).toMatchObject({ pendingCount: 1, reviewedCount: 1, reason: 'unreviewed' });
    expect(row.headline?.name).toBe('ערב');
    expect(of([run('m', 'בוקר'), run('e', 'ערב')], reviewKey('a', D, 'm'), reviewKey('a', D, 'e')).pendingCount).toBe(0);
  });

  it('a review that names no run covers the day, as before', () => {
    expect(of([run('m', 'בוקר'), run('e', 'ערב')], reviewKey('a', D, null)).pendingCount).toBe(0);
  });

  it('a session with no run is answered by a review of a run the plan did not match, not by the other session\'s', () => {
    expect(of([run('m', 'בוקר'), missed], reviewKey('a', D, 'm')).missedCount).toBe(1);
    expect(of([missed], reviewKey('a', D, 'x'))).toMatchObject({ missedCount: 0, reviewedCount: 1 });
  });
});

describe('R9-03: a report is found by its run, not by the date', () => {
  const missed = { athleteId: 'missed', name: 'א', workouts: [workout({ date: '2026-09-13', completed: false, actual: null })] };

  it('a run moved to another day still lifts its trainee', () => {
    // Planned for Monday, run on Tuesday: the row carries the planned day.
    const q = buildQueue(report([
      missed, { athleteId: 'pain', name: 'ב', workouts: [paced('2026-09-14', 300, { actual: { id: 'moved', date: '2026-09-15' } as never })] },
    ]), new Set(), { today: '2026-09-16', flagged: [{ athleteId: 'pain', activityId: 'moved', date: '2026-09-15' }] });
    expect(q.rows.map(r => r.athleteId)).toEqual(['pain', 'missed']);
    expect(q.rows[0].headline?.activityId).toBe('moved');
  });

  it('a run no workout claims gets its own row when it carries a report, and only then', () => {
    const r = report([missed, { athleteId: 'pain', name: 'ב', workouts: [paced('2026-09-14', 300)] }]);
    r.athletes[1].week.unmatched = [{ id: 'extra', date: '2026-09-15' }, { id: 'quiet', date: '2026-09-16' }] as never;
    const q = buildQueue(r, new Set(['pain|2026-09-14']), { today: '2026-09-17', flagged: [{ athleteId: 'pain', activityId: 'extra', date: '2026-09-15' }] });
    expect(q.rows.map(x => x.athleteId)).toEqual(['pain', 'missed']);
    expect(q.rows[0].workouts.map(w => w.activityId)).toEqual(['act-2026-09-14', 'extra']);
    expect(q.rows[0]).toMatchObject({ pendingCount: 1, plannedCount: 1, completedCount: 1, headline: { activityId: 'extra', deviationSec: null } });
  });

  it('a report on a copy of the run that the week left out still lifts the run of that day', () => {
    // Garmin and Strava hold the same run; the week keeps one of the two.
    const q = buildQueue(report([
      missed, { athleteId: 'pain', name: 'ב', workouts: [paced('2026-09-14', 300, { actual: { id: 'kept', date: '2026-09-15' } as never })] },
    ]), new Set(), { today: '2026-09-16', flagged: [{ athleteId: 'pain', activityId: 'copy', date: '2026-09-15' }] });
    expect(q.rows.map(r => r.athleteId)).toEqual(['pain', 'missed']);
  });

  it('an answered extra run leaves the top', () => {
    const r = report([missed, { athleteId: 'pain', name: 'ב', workouts: [] }]);
    r.athletes[1].week.unmatched = [{ id: 'extra', date: '2026-09-15' }] as never;
    const q = buildQueue(r, new Set(['pain|2026-09-15']), { today: '2026-09-17', flagged: [{ athleteId: 'pain', activityId: 'extra', date: '2026-09-15' }] });
    expect(q.rows.map(x => x.athleteId)).toEqual(['missed', 'pain']);
  });

  it('with no plan, only an answer to that run, or to its day, takes it off the top', () => {
    const pending = (...keys: string[]) => {
      const r = report([{ athleteId: 'pain', name: 'ב', workouts: [] }]);
      r.athletes[0].noPlan = true;
      r.athletes[0].week.unmatched = [{ id: 'extra', date: '2026-09-15' }] as never;
      return buildQueue(r, new Set(keys), { today: '2026-09-17', flagged: [{ athleteId: 'pain', activityId: 'extra', date: '2026-09-15' }] }).rows[0].pendingCount;
    };
    expect([pending(), pending(reviewKey('pain', '2026-09-15', 'other'))]).toEqual([1, 1]);
    expect([pending(reviewKey('pain', '2026-09-15', 'extra')), pending(reviewKey('pain', '2026-09-15', null))]).toEqual([0, 0]);
  });
});

describe('R9-06: a message after the day of a missed session answers it', () => {
  const missed = (date: string) => workout({ date, completed: false, actual: null });
  const q = (workouts: WorkoutAdherenceRow[], wrote?: string, today = '2026-09-18') => buildQueue(
    report([{ athleteId: 'a', name: 'A', workouts }, { athleteId: 'z', name: 'Z', workouts: [paced('2026-09-14', 300)] }]),
    new Set(), { today, ...(wrote ? { staffWroteOn: new Map([['a', wrote]]) } : {}) });
  const a = (r: ReturnType<typeof q>) => r.rows.find((x) => x.athleteId === 'a')!;

  it('nobody wrote, or before the day was over: they stay on top', () => {
    for (const wrote of [undefined, '2026-09-13', '2026-09-14']) {
      const r = q([missed('2026-09-14')], wrote);
      expect(r.rows[0]).toMatchObject({ athleteId: 'a', reason: 'missed', missedCount: 1 });
      expect(r.rows[0].workouts[0]).not.toHaveProperty('messaged');
    }
  });

  it('written to the day after: off the list, below whoever still waits', () => {
    const r = q([missed('2026-09-14')], '2026-09-15');
    expect(r.rows.map((x) => x.athleteId)).toEqual(['z', 'a']);
    expect(a(r)).toMatchObject({ reason: 'reviewed', missedCount: 0, pendingCount: 0, reviewedCount: 0 });
    expect(a(r).workouts[0]).toMatchObject({ messaged: true, reviewed: false });
    expect(r.totals.missed).toBe(0);
  });

  it('missed again after the message: back, for that one only', () => {
    const r = q([missed('2026-09-14'), missed('2026-09-16')], '2026-09-15');
    expect(a(r)).toMatchObject({ reason: 'missed', missedCount: 1, headline: { date: '2026-09-16' } });
  });

  it('a run they did still waits for its own review', () => {
    const r = q([missed('2026-09-14'), paced('2026-09-15', 300)], '2026-09-16');
    expect(a(r)).toMatchObject({ reason: 'unreviewed', missedCount: 0, pendingCount: 1, headline: { date: '2026-09-15' } });
  });
});
