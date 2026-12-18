import { describe, it, expect } from 'vitest';
import { shouldNotifyReporter, type ResolutionStatus } from '@/lib/feedback-resolution';

/**
 * Complements feedbackResolution.test.ts, which pins the individual conditions.
 * This file pins the whole previous × next matrix and replays triage sessions as
 * the PATCH handler sees them: each save compares the stored status with the
 * status in the body, which is undefined when the save didn't touch it.
 */
const STATUSES: ResolutionStatus[] = ['new', 'idea', 'sprint', 'denied', 'done', null, undefined];

/** Replays saves over one report and returns the indexes of those that notify. */
function notifyingSaves(
  initial: ResolutionStatus,
  saves: ResolutionStatus[],
  athleteId: string | null = 'athlete-1',
): number[] {
  let stored = initial;
  const sent: number[] = [];
  saves.forEach((next, i) => {
    if (shouldNotifyReporter(stored, next, athleteId)) sent.push(i);
    if (next !== undefined) stored = next;
  });
  return sent;
}

describe('shouldNotifyReporter: every transition', () => {
  const pairs = STATUSES.flatMap(previous => STATUSES.map(next => ({ previous, next })));

  it.each(pairs)('$previous → $next', ({ previous, next }) => {
    const entersDone = next === 'done' && previous !== 'done';
    expect(shouldNotifyReporter(previous, next, 'athlete-1')).toBe(entersDone);
  });

  it.each([null, undefined, ''])('never notifies when the athlete id is %j', athleteId => {
    for (const { previous, next } of pairs) {
      expect(shouldNotifyReporter(previous, next, athleteId)).toBe(false);
    }
  });
});

describe('shouldNotifyReporter: a triage session', () => {
  it('notifies once across the whole path to done and the edits after it', () => {
    // sprint, note only, done, note only, done re-sent with another field
    expect(notifyingSaves('new', ['sprint', undefined, 'done', undefined, 'done'])).toEqual([2]);
  });

  it('stays silent when a legacy report without a status only gets its note edited', () => {
    expect(notifyingSaves(null, [undefined, undefined])).toEqual([]);
  });

  it('counts a reopened report that is closed again as a new transition', () => {
    expect(notifyingSaves('new', ['done', 'new', 'done'])).toEqual([0, 2]);
  });

  it('stays silent on a denial, then notifies if the decision is reversed to done', () => {
    expect(notifyingSaves('idea', ['denied', 'done'])).toEqual([1]);
  });

  it('never notifies for a report nobody is attached to', () => {
    expect(notifyingSaves('new', ['sprint', 'done', 'new', 'done'], null)).toEqual([]);
  });
});
