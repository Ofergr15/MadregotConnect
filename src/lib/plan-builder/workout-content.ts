import type { ParsedWorkout } from '@/lib/ai/types';

// Pure and without node's crypto, so a page in the browser compares workouts exactly as the server does.

/** JSON with keys sorted at every level: jsonb does not keep their order. */
export const canonical = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? 'null';

/** What the server's version of a workout is made of (./week-version.ts), without the coach's mark. importantWorkouts.test holds the two together. */
export const workoutContent = (w: ParsedWorkout) => ({
  name: (w.name ?? '').trim(),
  title: w.workoutName ?? null,
  note: w.description || null,
  steps: w.steps ?? [],
  km: [w.distanceMinKm ?? null, w.distanceMaxKm ?? null],
  optional: w.optional === true,
});
