// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ComponentProps } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { WorkoutCard } from '@/components/run-chat/WorkoutCard';

/**
 * The run chat's workout card reads its copy from messages/{he,en}.json under
 * `runChatWorkoutCard`. Hebrew renders as it did before the move; English has no Hebrew left.
 */

const HEBREW = /[֐-׿]/;

type Workout = NonNullable<ComponentProps<typeof WorkoutCard>['plannedWorkout']>;
const WORKOUT: Workout = {
  segments: [
    { kind: 'warmup', distanceM: 2000 },
    { kind: 'interval', reps: 6, distanceM: 400, targetPaceSec: 215 },
    { kind: 'recovery', durationSec: 90 },
    { kind: 'rest', durationSec: 120 },
    { kind: 'easy', distanceM: 12500, targetHrPct: 75 },
    { kind: 'repeat', reps: 3 },
    { kind: 'cooldown', detail: 'jog' },
    { kind: 'strides' as 'easy', note: 'loose' },
  ],
};

/** Each row as [kind chip, description]. */
function rows(locale: 'he' | 'en') {
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <WorkoutCard plannedText={null} plannedWorkout={WORKOUT} />
    </NextIntlClientProvider>,
  );
  return {
    text: container.textContent ?? '',
    rows: [...container.querySelectorAll('.divide-y > div')].map((row) =>
      [...row.querySelectorAll('span')].map((s) => s.textContent)),
  };
}

afterEach(() => cleanup());

describe('runChatWorkoutCard copy', () => {
  it('keeps he and en keys in step and sorted', () => {
    const keys = Object.keys(he.runChatWorkoutCard);
    expect(Object.keys(en.runChatWorkoutCard)).toEqual(keys);
    expect(keys).toEqual([...keys].sort());
  });

  it('renders the Hebrew exactly as before', () => {
    const out = rows('he');
    expect(out.text.startsWith('תוכנית אימון')).toBe(true);
    expect(out.rows).toEqual([
      ['חימום', '2ק"מ'],
      ['חזרה', '6× 400מ @ 3:35'],
      ['התאוששות', "1 דק'"],
      ['מנוחה', "2 דק'"],
      ['קל', '12.5ק"מ @ 75% דופק'],
      ['חזרה', '3×'],
      ['שחרור', 'jog'],
      ['strides', 'loose'],
    ]);
  });

  it('renders English with no Hebrew', () => {
    const out = rows('en');
    expect(out.text).not.toMatch(HEBREW);
    expect(out.text.startsWith('Workout plan')).toBe(true);
    expect(out.rows).toEqual([
      ['Warm-up', '2 km'],
      ['Rep', '6× 400 m @ 3:35'],
      ['Recovery', '1 min'],
      ['Rest', '2 min'],
      ['Easy', '12.5 km @ 75% HR'],
      ['Repeat', '3×'],
      ['Cool-down', 'jog'],
      ['strides', 'loose'],
    ]);
  });
});
