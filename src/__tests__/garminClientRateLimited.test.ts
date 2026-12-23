import { expect, it, vi } from 'vitest';

/** The per-run calls answer "nothing" on any error; the client still has to say it was a 429. */
let failure: Error;
vi.mock('garmin-connect', () => ({
  GarminConnect: class {
    client = { get: async () => { throw failure; } };
    loadToken() {}
    exportToken() { return {}; }
  },
}));
const { GarminClient } = await import('@/lib/garmin/client');
const client = () => new GarminClient({ email: 'a@b.c', tokens: {}, lastAuth: '' } as never);

it.each(['getActivityTrace', 'getActivitySplits', 'getActivityWorkout', 'getExerciseSets'] as const)('%s: a swallowed 429 is remembered, another error is not', async (method) => {
  const c = client();
  failure = new Error('ERROR: (500), Internal Server Error, {}');
  await c[method](1);
  expect(c.rateLimited).toBe(false);
  failure = new Error('ERROR: (429), Too Many Requests, {}');
  await c[method](1);
  expect(c.rateLimited).toBe(true);
});
