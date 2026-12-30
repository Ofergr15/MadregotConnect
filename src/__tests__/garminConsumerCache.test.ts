import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
const post = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), create: () => ({ get, post }) } }));
vi.mock('@/lib/sentry/report-route-error', () => ({ reportRouteError: vi.fn(), failureAccountedFor: vi.fn() }));
vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));

const { exchangeTicketForTokens, resetOauthConsumerCache } = await import('@/lib/garmin/auth-mfa');

const CONSUMER = 'thegarth.s3.amazonaws.com/oauth_consumer.json';
const wire = (consumer: () => unknown) => {
  get.mockReset().mockImplementation(async (url: string) => {
    if (url.includes(CONSUMER)) return consumer();
    return { data: 'oauth_token=t&oauth_token_secret=s' };
  });
  post.mockReset().mockResolvedValue({ data: { access_token: 'a' } });
};
const consumerCalls = () => get.mock.calls.filter(([u]) => String(u).includes(CONSUMER)).length;

describe('the OAuth consumer file', () => {
  beforeEach(() => { resetOauthConsumerCache(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('is read once for several connects', async () => {
    wire(() => ({ data: { consumer_key: 'k', consumer_secret: 's' } }));
    await exchangeTicketForTokens('ST-1', undefined, { quiet: true });
    await exchangeTicketForTokens('ST-2', undefined, { quiet: true });
    expect(consumerCalls()).toBe(1);
  });

  it('a bad answer is not kept: the next connect asks again', async () => {
    wire(() => ({ data: '<html>' }));
    await exchangeTicketForTokens('ST-1', undefined, { quiet: true }).catch(() => {});
    await exchangeTicketForTokens('ST-2', undefined, { quiet: true }).catch(() => {});
    expect(consumerCalls()).toBe(2);
  });

  it('a held copy is used when the file cannot be read later', async () => {
    wire(() => ({ data: { consumer_key: 'k', consumer_secret: 's' } }));
    await exchangeTicketForTokens('ST-1', undefined, { quiet: true });
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 7 * 60 * 60_000);
    try {
      wire(() => { throw Object.assign(new Error('x'), { response: { status: 503 } }); });
      await expect(exchangeTicketForTokens('ST-2', undefined, { quiet: true })).resolves.toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
});
