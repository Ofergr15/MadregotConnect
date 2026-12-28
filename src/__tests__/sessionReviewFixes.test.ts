import { describe, expect, it } from 'vitest';

/**
 * Second review of #924 (27.12): the staff summary keeps every live question when one taken down
 * since was answered, and a raw watch value still prefills the RPE.
 */

import { garminRpe, questionsFor, type StoredQuestion } from '@/lib/session-review/model';

const question = (over: Partial<StoredQuestion> = {}): StoredQuestion => ({
  id: 'q1', kind: 'session', review_date: null, question: 'Q', options: ['Yes', 'No'],
  active: true, created_at: '2026-12-10T08:00:00Z', ...over,
});

describe('questionsFor', () => {
  const TUE = '2026-12-15';
  const all = [
    question({ id: 'q1', active: false, created_at: '2026-12-01T08:00:00Z' }),
    question({ id: 'q2', created_at: '2026-12-02T08:00:00Z' }),
    question({ id: 'q3', created_at: '2026-12-03T08:00:00Z' }),
    question({ id: 'q4', created_at: '2026-12-04T08:00:00Z' }),
  ];
  it('the form shows the three oldest active questions', () => {
    expect(questionsFor('session', TUE, all).map((q) => q.id)).toEqual(['q2', 'q3', 'q4']);
  });
  it('the staff summary adds an answered one taken down since, without dropping a live one', () => {
    expect(questionsFor('session', TUE, all, new Set(['q1'])).map((q) => q.id)).toEqual(['q1', 'q2', 'q3', 'q4']);
  });
});

describe('garminRpe', () => {
  it('reads a raw watch value (10-100) the way the run screen does', () => {
    const run = { start_time: '2026-12-15T06:00:00', activity_type: 'running', distance: 10000, duration: 3000, perceived_rpe: 70 };
    expect(garminRpe('session', '2026-12-15', [run], () => true)).toBe(7);
  });
  it('a week puts each run on the same scale before it averages them', () => {
    const run = (rpe: number, day: string) => ({ start_time: `${day}T06:00:00`, activity_type: 'running', distance: 10000, duration: 3000, perceived_rpe: rpe });
    expect(garminRpe('week', '2026-12-13', [run(70, '2026-12-14'), run(7, '2026-12-15')], () => true)).toBe(7);
  });
});

describe('rpeForAnonymous', () => {
  it('an anonymous answer never starts from the watch: on clears it, off brings it back, a picked RPE stays', async () => {
    const { rpeForAnonymous } = await import('@/lib/session-review/model');
    expect(rpeForAnonymous(true, { rpe: 7, fromWatch: true }, 7)).toEqual({ rpe: null, fromWatch: false });
    expect(rpeForAnonymous(false, { rpe: null, fromWatch: false }, 7)).toEqual({ rpe: 7, fromWatch: true });
    expect(rpeForAnonymous(true, { rpe: 5, fromWatch: false }, 7)).toEqual({ rpe: 5, fromWatch: false });
    expect(rpeForAnonymous(false, { rpe: 5, fromWatch: false }, 7)).toEqual({ rpe: 5, fromWatch: false });
    expect(rpeForAnonymous(false, { rpe: null, fromWatch: false }, null)).toEqual({ rpe: null, fromWatch: false });
  });
});
