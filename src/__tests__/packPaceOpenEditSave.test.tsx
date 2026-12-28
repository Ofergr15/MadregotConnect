// @vitest-environment happy-dom
// The planner's editor, opened on a stored week, edited by hand and saved: a pack changes only when the coach touched it,
// and a pack with no pace stays without one.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, title, children, footer }: { open: boolean; title?: ReactNode; children: ReactNode; footer?: ReactNode }) => (open ? <div>{title}{children}{footer}</div> : null),
  ConfirmSheet: () => null,
}));

import { WorkoutEditorPanel } from '@/components/WorkoutEditor';
import { shiftWorkoutPaces } from '@/lib/academy/repace';
import { applyUnifiedEditsToGroups, openStoredWeek } from '@/lib/ai/splitGroups';
import type { GroupedWeeklyPlans, ParsedWeeklyPlan, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import type { StepOrigin } from '@/lib/plans/step-tree';

afterEach(cleanup);
const w = he.workoutEditor;
const paced = (sec: number, to = sec): Partial<WorkoutStep> => ({ targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: to });
const none: Partial<WorkoutStep> = { targetType: 'no_target' };
const run = (s: Partial<WorkoutStep>): WorkoutStep => ({ order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', ...s });
const list = (s: Partial<WorkoutStep>): ParsedWeeklyPlan => ({ workouts: [{ dayOfWeek: 2, name: 'x', steps: [run(s)] } as ParsedWorkout] });
const packs = (...s: Partial<WorkoutStep>[]): GroupedWeeklyPlans => ({ group1: list(s[0]), group2: list(s[1]), group3: list(s[2]) });

/** What each pack is stored with. */
const stored = (g: GroupedWeeklyPlans) => [g.group1, g.group2, g.group3].map((p) => p.workouts[0].steps[0]);
const paces = (g: GroupedWeeklyPlans) => stored(g).map((s) => {
  const [a, b] = [s.targetPaceMinPerKm ?? null, s.targetPaceMaxPerKm ?? null];
  return a === b ? a : [a, b];
});

/** What the coach is asked to confirm. */
let asked = '';
/** Opens the stored week, opens its one step, does `edit`, saves; the week as it is stored after. */
function edited(week: GroupedWeeklyPlans | ParsedWeeklyPlan, edit: () => void): GroupedWeeklyPlans {
  const { grouped, one } = openStoredWeek(week);
  let out: GroupedWeeklyPlans | undefined;
  const save = (now: ParsedWorkout, origins: StepOrigin[]) => { out = applyUnifiedEditsToGroups(grouped, { ...one, workouts: [now] }, one, { index: 0, origins }); };
  cleanup();
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><WorkoutEditorPanel workout={one.workouts[0]} dayName="day" onChange={save} onClose={() => {}} /></NextIntlClientProvider>);
  fireEvent.click(document.querySelector('[data-id] .truncate')!);
  edit();
  fireEvent.click(screen.getByRole('button', { name: w.closeStep }));
  fireEvent.click(screen.getByRole('button', { name: he.common.save }));
  asked = document.body.textContent ?? '';
  fireEvent.click(screen.getByRole('button', { name: w.saveChanges }));
  return out!;
}
const box = (mark: string) => screen.getByRole('textbox', { name: `${mark} ${w.pacePerKm}` }) as HTMLInputElement;
const type = (el: HTMLElement, v: string) => { fireEvent.focus(el); fireEvent.change(el, { target: { value: v } }); fireEvent.blur(el); };
const pace = (mark: string, v: string) => () => type(box(mark), v);
const longer = () => type(screen.getByRole('textbox', { name: w.duration }), '2');
const tap = (name: string) => () => fireEvent.click(screen.getByRole('button', { name }));

const SAME = packs(paced(230), paced(230), paced(230));
const ONLY3 = packs(paced(230), paced(230), paced(250));
const NO23 = packs(paced(230), none, none);
const NO2 = packs(paced(230), none, paced(250));
const NO1 = packs(none, paced(240), paced(250));

describe('open, edit, save', () => {
  it.each<[string, GroupedWeeklyPlans, () => void, unknown[]]>([
    ['all the same, one row: all three', SAME, pace('❶', '3:40'), [220, 220, 220]],
    ['all the same, by pack, only pack 2', SAME, () => { tap(w.paceByPack)(); pace('❷', '4:00')(); }, [230, 240, 230]],
    ['only pack 3 differs, pack 1 edited', ONLY3, pace('❶', '3:40'), [220, 230, 250]],
    ['only pack 3 differs, pack 3 edited', ONLY3, pace('❸', '4:20'), [230, 230, 260]],
    ['only pack 3 differs, made equal, then edited again', ONLY3, () => { pace('❸', '3:50')(); pace('❸', '4:00')(); }, [230, 230, 240]],
    ['packs 2 and 3 have none, pack 1 edited', NO23, pace('❶', '3:40'), [220, null, null]],
    ['packs 2 and 3 have none, a range added', NO23, tap(w.addRange), [[230, 240], null, null]],
    ['packs 2 and 3 have none, pack 2 given one', NO23, () => { tap(`❷ ${w.addPace}`)(); pace('❷', '4:00')(); }, [230, 240, null]],
    ['packs 2 and 3 have none, one pace for all', NO23, tap(w.onePaceForAll), [230, 230, 230]],
    ['pack 2 has none, pack 1 edited', NO2, pace('❶', '3:40'), [220, null, 250]],
    ['pack 2 has none, pack 3 edited', NO2, pace('❸', '4:20'), [230, null, 260]],
    ['pack 1 has none, pack 3 edited', NO1, pace('❸', '4:20'), [null, 240, 260]],
    ['pack 1 has none, given one', NO1, tap(`❶ ${w.addPace}`), [240, 240, 250]],
  ])('%s', (_, week, edit, want) => {
    const out = edited(week, edit);
    expect(paces(out)).toEqual(want);
    // The packs nobody touched are stored word for word as they were.
    const [was, now] = [stored(week), stored(out)];
    paces(week).forEach((p, i) => { if (JSON.stringify(p) === JSON.stringify(want[i])) expect(now[i]).toEqual(was[i]); });
  });

  it.each([['the same', SAME], ['only pack 3', ONLY3], ['2 and 3 none', NO23], ['2 none', NO2], ['1 none', NO1]])('only the length changed: %s', (_, week) => {
    const out = edited(week, longer);
    stored(out).forEach((s, i) => expect(s).toEqual({ ...stored(week)[i], durationValue: 2000 }));
  });

  it('a pack that has no pace says so', () => {
    edited(NO23, () => {
      expect(screen.queryByRole('textbox', { name: `❷ ${w.pacePerKm}` })).toBeNull();
      expect(screen.getByRole('button', { name: `❷ ${w.addPace}` })).toBeTruthy();
      longer();
    });
  });

  it('the list of changes says which pack changed', () => {
    edited(NO2, pace('❸', '4:20'));
    expect(asked).toContain(`${w.pace} ❸`);
    expect(asked).toContain('4:20');
    expect(asked).not.toContain(`${w.pace} ❶`);
    expect(asked).not.toContain(`${w.pace} ❷`);
  });

  it('a pack nobody touched keeps the pace in its note', () => {
    const out = edited(packs({ ...paced(230), notes: '3:50' }, { ...paced(240), notes: '4:00' }, { ...paced(250), notes: '4:10' }), pace('❶', '3:40'));
    expect(stored(out).map((s) => s.notes)).toEqual([undefined, '4:00', '4:10']);
  });

  it('a pack\'s pace that is only in its note', () => {
    const out = edited(packs({ ...paced(230), notes: '3:50' }, { notes: '4:00' }, { ...paced(250), notes: '4:10' }), pace('❸', '4:20'));
    expect(stored(out).map((s) => [s.targetPaceMinPerKm, s.notes])).toEqual([[230, '3:50'], [240, '4:00'], [260, undefined]]);
  });

  it('one stored list, the packs written only in the note', () => {
    expect(paces(edited(list({ ...paced(230), notes: '3:50 (4:00) ((4:10))' }), pace('❶', '3:40')))).toEqual([220, 240, 250]);
    expect(paces(edited(list({ ...paced(230), notes: 'ריצה 3:50 (4:00) ((4:10))' }), pace('❸', '4:20')))).toEqual([230, 240, 260]);
  });
});

it('moving a week\'s paces makes none up for a pack that has none', () => {
  const none = { min: null, max: null } as never;
  const [moved] = shiftWorkoutPaces(list({ ...paced(230), group2Pace: none, group3Pace: { min: 250, max: 250 } }).workouts[0], 5).steps;
  expect([moved.targetPaceMinPerKm, moved.group2Pace, moved.group3Pace]).toEqual([235, none, { min: 255, max: 255 }]);
});
