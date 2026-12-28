/** One trainee's week, as typed and as a model answers for a photo of it. Made up for the tests. */
export const TYPED = `יום ראשון: 8 ק״מ קל
יום שלישי: 6x800 מנוחה 2 דקות
יום חמישי: 60 דקות קל
יום שישי: 2 ק״מ חימום, 5x1000 קצב 3:50 מנוחה 2 דקות, 2 ק״מ שחרור`;
/** The same days as a coach writes them on a page, in ways that only a model reads. */
export const LOOSE = TYPED.replace('60 דקות', '60-80 דקות').replace('2 ק״מ שחרור', '2 ק״מ 5:00-5:30');

export const reps = (n: number, metres: number, notes: string, rest: number, order: number) => ({
  order, type: 'interval', durationType: 'distance', durationValue: metres, targetType: 'no_target', repeatCount: n,
  repeatSteps: [
    { order: 1, type: 'interval', durationType: 'distance', durationValue: metres, targetType: 'pace', notes },
    { order: 2, type: 'rest', durationType: 'time', durationValue: rest, targetType: 'no_target' },
  ],
});
export const run = (order: number, type: string, metres: number, notes?: string) => ({ order, type, durationType: 'distance', durationValue: metres, targetType: 'no_target', ...(notes ? { notes } : {}) });
export const open = (notes: string) => ({ order: 1, type: 'active', durationType: 'open', targetType: 'no_target', targetZone: 'easy', notes });

/** By the rules of the club's plan: day names, a warm-up and a cool-down nobody wrote, easy runs until the button. */
export const OLD_STYLE = { workouts: [
  { dayOfWeek: 0, name: 'יום ראשון', steps: [open('8 ק״מ קל')] },
  { dayOfWeek: 2, name: 'שלישי', steps: [run(1, 'warmup', 2000), reps(6, 800, '3:40', 120, 2), run(3, 'cooldown', 1500)] },
  { dayOfWeek: 4, name: 'חמישי', steps: [open('60 דקות קל')] },
  { dayOfWeek: 5, name: 'שישי', steps: [run(1, 'warmup', 2000), reps(5, 1000, '3:50', 120, 2), run(3, 'active', 2000, 'שחרור')] },
] };
/** By the rules of `entry_same_result`. */
export const NEW_STYLE = { workouts: [
  { dayOfWeek: 0, name: 'ריצה קלה', steps: [{ ...run(1, 'active', 8000), targetZone: 'easy' }] },
  { dayOfWeek: 2, name: '6 × 800 מ׳', steps: [reps(6, 800, '3:40', 120, 1)] },
  { dayOfWeek: 4, name: 'ריצה קלה', steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 3600, targetType: 'no_target', targetZone: 'easy' }] },
  { dayOfWeek: 5, name: '5 × 1 ק״מ', steps: [run(1, 'warmup', 2000), reps(5, 1000, '3:50', 120, 2), run(3, 'cooldown', 2000, 'שחרור')] },
] };
export const answer = (plan: unknown) => ({ on: () => {}, abort: () => {}, finalMessage: async () => ({ content: [{ type: 'text', text: JSON.stringify(plan) }], stop_reason: 'end_turn' }) });
