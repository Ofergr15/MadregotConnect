// A code mailed to an address the club does not know (lib/join-flow): email_log keeps that it
// went out, never to whom. No mail leaves: there is no key here. Synthetic only.
import { expect, it, vi } from 'vitest';

const logged: Array<Record<string, unknown>> = [];
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: () => ({ insert: (r: Record<string, unknown>) => { logged.push(r); return { select: () => ({ single: async () => ({ data: { id: 'l' }, error: null }) }) }; } }) }),
}));
const { notifyLoginCode } = await import('@/lib/email');

it('an unknown address is not in the log; a member\'s is, as before', async () => {
  vi.stubEnv('RESEND_API_KEY', '');
  await notifyLoginCode({ email: 'noa@example.test', code: '123456', unknownAddress: true });
  await notifyLoginCode({ email: 'dana@example.test', code: '123456' });
  expect(logged.map((r) => [r.template, r.recipients])).toEqual([['login_code', []], ['login_code', ['dana@example.test']]]);
  expect(JSON.stringify(logged[0])).not.toContain('noa@');
});
