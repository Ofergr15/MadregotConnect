// What an error quotes (what a member typed, what another service answered) does not go to Sentry with it. Codes and statuses do.
import { expect, it, vi } from 'vitest';

const captureException = vi.fn();
vi.mock('@sentry/nextjs', () => ({ captureException: (...a: unknown[]) => captureException(...a) }));
const { dropConsoleText, scrubEvent } = await import('@/lib/sentry/options');
const { reportRouteError } = await import('@/lib/sentry/report-route-error');
const { withoutQuotes } = await import('@/lib/observability/message-template');

it.each([
  ['invalid input syntax for type uuid: "my private words"', 'invalid input syntax for type uuid: <str>'],
  ['Strava API error: 400 - {"message":"Bad Request","field":"someone"}', 'Strava API error: 400 - {<str>:<str>,<str>:<str>}'],
  ['לא נמצא מתאמן בשם הזה', '<he>'],
  ['GET https://x.test/a/b?q=words&n=1 failed', 'GET https://x.test/a/b failed'],
  ["Cannot read properties of undefined (reading 'steps')", "Cannot read properties of undefined (reading 'steps')"],
  ['500 from plans #a1b2c3d4e5', '500 from plans #a1b2c3d4e5'],
])('%s', (said, leaves) => { expect(withoutQuotes(said)).toBe(leaves); });

it('an error nobody caught, and the lines before it', () => {
  const out = scrubEvent({ exception: { values: [{ type: 'Error', value: 'refused: "my private words"' }] } } as never);
  expect(out.exception?.values?.[0].value).toBe('refused: <str>');
  expect(dropConsoleText({ category: 'console', level: 'error', message: 'not saved 23505 "my private words"' })?.message).toBe('not saved 23505 <str>');
  const ours = '{"level":"error","event":"cron.step_failed"}';
  expect(dropConsoleText({ category: 'console', level: 'error', message: ours })?.message).toBe(ours);
});

it('a failure a route reports by hand: its name, its shape and where it was thrown', () => {
  const err = Object.assign(new TypeError('no such runner "someone" 555'), { config: { data: 'my private words' } });
  reportRouteError('x', err, { code: 'a' });
  const [sent, ctx] = captureException.mock.calls[0] as [Error & { config?: unknown }, object];
  expect([sent.name, sent.message, sent.config]).toEqual(['TypeError', 'no such runner <str> <n>', undefined]);
  expect(sent.stack).toContain('sentryNoQuotes.test');
  expect(sent.stack).not.toContain('someone');
  expect(ctx).toEqual({ tags: { route: 'x', status: '500' }, extra: { code: 'a' } });
});
