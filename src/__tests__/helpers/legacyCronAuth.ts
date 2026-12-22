/**
 * For tests that exercise what a cron job does, not who may call it. The real rule is
 * pinned in cronGuard.test.ts; this stand-in lets a test that sets no CRON_SECRET reach
 * the job, and still checks the header in a test that sets one.
 *
 *   vi.mock('@/lib/cron/auth', async () => (await import('./helpers/legacyCronAuth')).legacyCronAuth);
 */
export const legacyCronAuth = {
  isAuthorizedCron: (request: Request) => {
    const secret = process.env.CRON_SECRET;
    return !secret || request.headers.get('authorization') === `Bearer ${secret}`;
  },
};
