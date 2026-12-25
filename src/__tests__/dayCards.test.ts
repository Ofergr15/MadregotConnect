import { describe, expect, it } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { dayCards, type DayCardsInput } from '@/lib/academy/day-cards';
import { plannedLoad } from '@/lib/academy/load';
import { boardRow } from '@/lib/academy/board';
import { sessionSize } from '@/lib/academy/book-steps';
import { planPaceBasis } from '@/lib/academy/plan-basis';

/**
 * lib/academy/day-cards.ts — the planned day as the card the home draws, shared by
 * /api/academy/today and the morning reminder. Whose plan (own row over the club's,
 * never another trainee's), whose paces (a club week restated from its lane), optional
 * sessions never the main one, and rest days with no card at all.
 */

const ME = 'me';
const WEEK = '2026-10-11'; // Sunday
const TUE = '2026-10-13';
const WED = '2026-10-14';
const pace = (sec: number) => ({ targetType: 'pace' as const, targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec });
const reps = (day: number, repSec: number, extra: Partial<ParsedWorkout> = {}): ParsedWorkout => ({
  dayOfWeek: day, name: 'שלישי',
  steps: [
    { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, ...pace(340) },
    {
      order: 2, type: 'interval', durationType: 'distance', targetType: 'no_target', repeatCount: 5,
      repeatSteps: [
        { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, ...pace(repSec) },
        { order: 2, type: 'recovery', durationType: 'time', durationValue: 120, targetType: 'no_target' },
      ],
    },
    { order: 3, type: 'cooldown', durationType: 'distance', durationValue: 2000, ...pace(340) },
  ],
  ...extra,
});
const LANES = { 1: 230, 2: 250, 3: 270, 4: 290 } as const;
const TEST = [{ date: '2026-09-16', thresholdSec: 252 }];

const input = (planRows: DayCardsInput['planRows'], over: Partial<DayCardsInput> = {}): DayCardsInput => ({
  dates: [TUE, WED],
  athleteId: ME,
  groupId: null,
  planRows,
  packs: { refs: LANES, versionOf: () => 2 },
  tests: TEST,
  onWatch: new Set([TUE]),
  doneOn: () => false,
  ...over,
});

describe('dayCards', () => {
  it('the trainee\'s own row is drawn and priced as stored', () => {
    const own = { week_start_date: WEEK, athlete_id: ME, parsed_workouts: { workouts: [reps(2, 245)] }, created_at: '2026-10-10' };
    const { cards, planWeeks } = dayCards(input([own]));
    expect(planWeeks[WEEK]).toBe(true);
    expect(cards[TUE]).toMatchObject({ title: '5 × 1 ק״מ', paceSec: 245, paceOf: 'reps', kind: 'quality', onWatch: true, done: false });
    const steps = reps(2, 245).steps;
    expect(cards[TUE].expectedLoad).toBe(Math.round(plannedLoad(steps, 252)));
    // Sized by the book (the bar's four jogs): 2 × 11:20 + 5 × 4:05 + 4 × 2:00.
    expect(cards[TUE].durationSec).toBe(2 * 680 + 5 * 245 + 4 * 120);
    // Wednesday has no session: no card (a rest day), the week still has a plan.
    expect(cards[WED]).toBeUndefined();
  });

  it('own row over the club\'s, and never another trainee\'s', () => {
    const club = { week_start_date: WEEK, athlete_id: null, parsed_workouts: { workouts: [reps(2, 200)] }, created_at: '2026-10-09' };
    const stranger = { week_start_date: WEEK, athlete_id: 'other', parsed_workouts: { workouts: [reps(2, 300)] }, created_at: '2026-10-11' };
    const own = { week_start_date: WEEK, athlete_id: ME, parsed_workouts: { workouts: [reps(2, 245)] }, created_at: '2026-10-10' };
    expect(dayCards(input([club, stranger, own])).cards[TUE].paceSec).toBe(245);
  });

  it('a club week is the lane\'s session restated to the trainee: drawn and priced at their paces', () => {
    // Unified club plan → lane 1 (230). The trainee's 252 makes the lane's 3:50 reps 4:12.
    const club = { week_start_date: WEEK, athlete_id: null, parsed_workouts: { workouts: [reps(2, 230)] }, created_at: '2026-10-09' };
    const card = dayCards(input([club])).cards[TUE];
    expect(card.paceSec).toBe(252);
    const asIfOwn = dayCards(input([{ ...club, athlete_id: ME, parsed_workouts: { workouts: [reps(2, 252)] } }])).cards[TUE];
    expect(Math.abs((card.expectedLoad ?? 0) - (asIfOwn.expectedLoad ?? 0))).toBeLessThanOrEqual(1);
  });

  it('packs by goal: the version of the trainee\'s pack, restated from its own reference', () => {
    const club = { week_start_date: WEEK, athlete_id: null, parsed_workouts: { group1: { workouts: [reps(2, 230)] }, group2: { workouts: [reps(2, 250)] }, group3: { workouts: [reps(2, 270)] } }, created_at: '2026-10-09' };
    const packs = { refs: { 1: 230, 2: 250, 3: 270 }, versionOf: (g: string | null | undefined) => (g === 'slow' ? 3 as const : 2 as const) };
    expect(dayCards(input([club], { packs, groupId: 'slow' })).cards[TUE].paceSec).toBe(252);
  });

  it('packs that are not clear: the club session is there without a pace, minutes or ⚡; an own week is not touched', () => {
    const packs = { refs: null, versionOf: () => 2 as const };
    const club = { week_start_date: WEEK, athlete_id: null, parsed_workouts: { workouts: [reps(2, 230, { description: 'ב-3:50, לא יותר' })] }, created_at: '2026-10-09' };
    const card = dayCards(input([club], { packs })).cards[TUE];
    expect(card).toMatchObject({ title: '5 × 1 ק״מ', paceSec: null, durationSec: null, expectedLoad: null, paceBasis: 'none' });
    expect(card.distanceM).toBeGreaterThan(9000);
    expect(card.note).not.toContain('3:50');
    const own = { ...club, athlete_id: ME, parsed_workouts: { workouts: [reps(2, 245)] } };
    expect(dayCards(input([own], { packs })).cards[TUE]).toEqual(dayCards(input([own])).cards[TUE]);
  });

  it('an optional session is never the day\'s card', () => {
    const own = { week_start_date: WEEK, athlete_id: ME, parsed_workouts: { workouts: [reps(2, 245, { optional: true }), reps(3, 245)] }, created_at: '2026-10-10' };
    const { cards } = dayCards(input([own]));
    expect(cards[TUE]).toBeUndefined();
    expect(cards[WED]).toBeDefined();
  });

  it('no plan row for the week: no card and no plan', () => {
    const { cards, planWeeks } = dayCards(input([]));
    expect(cards).toEqual({});
    expect(planWeeks[WEEK]).toBe(false);
  });

  it('without a test there is no ⚡, no pace and no minutes: never a lane\'s pace printed as the trainee\'s (issue 2)', () => {
    const own = { week_start_date: WEEK, athlete_id: ME, parsed_workouts: { workouts: [reps(2, 245)] }, created_at: '2026-10-10' };
    const card = dayCards(input([own], { tests: [] })).cards[TUE];
    expect(card.expectedLoad).toBeNull();
    expect(card.paceBasis).toBe('none');
    expect(card.paceSec).toBeNull();
    expect(card.durationSec).toBeNull();
    // The plan's distance still stands: it does not come from a pace.
    expect(card.distanceM).toBeGreaterThan(0);
    const club = { week_start_date: WEEK, athlete_id: null, parsed_workouts: { workouts: [reps(2, 185)] }, created_at: '2026-10-10' };
    const fromClub = dayCards(input([club], { tests: [] })).cards[TUE];
    expect(fromClub.paceSec).toBeNull();
    expect(fromClub.paceBasis).toBe('none');
  });

  it('with a test the card is paced at the trainee\'s own threshold', () => {
    const own = { week_start_date: WEEK, athlete_id: ME, parsed_workouts: { workouts: [reps(2, 245)] }, created_at: '2026-10-10' };
    const card = dayCards(input([own])).cards[TUE];
    expect(card.paceBasis).toBe('own');
    expect(card.paceSec).toBeGreaterThan(0);
  });
});

describe('the home card and the week board size one session alike (W1/W2)', () => {
  it('5 × 1 km: the board row prints and grades the card\'s km and minutes, not the adherence estimate', () => {
    for (const [owner, repSec] of [[ME, 245], [null, 230]] as const) {
      const plan = { week_start_date: WEEK, athlete_id: owner, parsed_workouts: { workouts: [reps(2, repSec)] }, created_at: '2026-10-10' };
      const card = dayCards(input([plan])).cards[TUE];
      // The week-board route's basis for the same week (loadPlanBasis → planPaceBasis).
      const basis = planPaceBasis({ planAthleteId: owner, parsedWorkouts: plan.parsed_workouts, laneRefs: LANES, thresholdSec: 252 });
      const size = sessionSize(reps(2, repSec).steps, basis.referenceSec, basis.drawAtSec);
      // The adherence engine's own estimate counts five jogs.
      const row = {
        date: TUE, completed: false,
        distance: { plannedMin: 11000, plannedMax: 11000, actual: null },
        duration: { planned: card.durationSec! + 120, actual: null, estimated: true },
      };
      const graded = boardRow(row, '2026-10-12', size);
      expect(graded.plannedM).toBe(card.distanceM);
      expect(graded.plannedSec).toBe(card.durationSec);
    }
  });

  it('without steps the board keeps the adherence row\'s size', () => {
    const row = { date: TUE, completed: false, distance: { plannedMin: 8000, plannedMax: 8000, actual: null }, duration: { planned: 2640, actual: null, estimated: true } };
    expect(boardRow(row, '2026-10-12', sessionSize([], 252, 252))).toMatchObject({ plannedM: 8000, plannedSec: 2640 });
  });
});
