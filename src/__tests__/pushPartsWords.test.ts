import { describe, expect, it } from 'vitest';
import en from '../../messages/en.json';
import he from '../../messages/he.json';
import { postWorkoutPromptCopy } from '@/lib/notifications/copy';
import { scoreShown } from '@/lib/plan-execution/run-page-score';

/** The push after a run whose plan has no repeats never says that repeats are missing: it says what the website says. */
type Verdict = Parameters<typeof scoreShown>[0];
const verdict = (over: Partial<Verdict> = {}): Verdict => ({
  activityId: 'run', status: 'graded', score: 61, direction: 'incomplete', workoutName: 'w',
  plannedKm: 10, plannedType: 'tempo', mainBlock: null, reps: null, blockPaceSec: null, targetPaceSec: null, ...over,
});
const FORMS = [
  { asks: false, km: 10 }, { asks: false, km: null }, { asks: true, km: 10 }, { asks: true, km: null },
  { asks: true, km: 10, question: 'q?' }, { asks: true, km: null, question: 'q?' },
];
const REPS = { he: 'חסרות חזרות', en: 'Reps missing' };
const PARTS = { he: he.execution.dir_incomplete_parts, en: en.execution.dir_incomplete_parts };

describe.each(['he', 'en'] as const)('%s', (locale) => {
  const push = (form: (typeof FORMS)[number], v: Verdict) => postWorkoutPromptCopy(locale, { activityType: 'running', ...form, execution: scoreShown(v, 10) });
  it.each(FORMS)('parts are missing, no repeats in the plan: the website\'s words, and nothing else in the push changes (%j)', (form) => {
    const reps = push(form, verdict()), parts = push(form, verdict({ partsNotReps: true }));
    expect(reps.body).toContain(REPS[locale]);
    expect(parts.title).toBe(reps.title);
    expect(parts.body).toBe(reps.body.replace(REPS[locale], PARTS[locale]));
    expect(parts.body).not.toContain(REPS[locale]);
  });
  it.each(['on_target', 'too_fast', 'too_slow', 'mixed', 'too_long', 'too_short'] as const)('%s: the same words with the mark or without it', (direction) => {
    for (const form of FORMS) expect(push(form, verdict({ direction, partsNotReps: true }))).toEqual(push(form, verdict({ direction })));
  });
});

it('the mark never decides whether there is a grade, and is passed on only when it is there', () => {
  for (const over of [{}, { score: null }, { status: 'ungraded' }, { direction: 'unknown' }, { plannedType: 'easy' }, { plannedKm: 20 }] as Array<Partial<Verdict>>) {
    const without = scoreShown(verdict(over), 10), withIt = scoreShown(verdict({ ...over, partsNotReps: true }), 10);
    expect(withIt).toEqual(without && { ...without, partsNotReps: true });
  }
  expect(scoreShown(verdict(), 10)).toEqual({ score: 61, direction: 'incomplete' });
});
