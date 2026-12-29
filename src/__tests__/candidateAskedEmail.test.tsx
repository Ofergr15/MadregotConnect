// @vitest-environment happy-dom
// The candidate card shows the address asked for in the form, beside the one it has. Synthetic data only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

vi.mock('@/lib/api', () => ({ AUTH_TIMEOUT_MS: 10_000, REQUEST_TIMEOUT_MS: 20_000, apiHeaders: async () => ({}), useApi: () => ({ data: undefined }) }));
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<object>()),
  Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <section>{children}</section> : null),
}));
import { CandidateFunnel } from '@/components/academy/CandidateFunnel';

const NAME = 'Test Candidate';
const flush = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
const open = async (over: object) => {
  vi.stubGlobal('fetch', (url: string) => Promise.resolve(url === '/api/academy/candidates'
    ? new Response(JSON.stringify({ candidates: [{ id: 'c1', name: NAME, source: 'form', createdAt: '2030-01-09T08:00:00Z', email: 'old@example.com', ...over }], events: [] }))
    : new Response('{}', { status: 404 })));
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><CandidateFunnel showRegistrations={false} /></NextIntlClientProvider>);
  await flush();
  fireEvent.click(Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.includes(NAME)).at(-1)!);
  await flush();
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('with one: the address and the day', async () => {
  await open({ askedEmail: { email: 'new@example.com', at: '2030-01-08T10:00:00Z' } });
  expect(screen.getByTestId('asked-email').textContent).toMatch(/08\.01.*new@example\.com/);
});

it('without one: nothing', async () => {
  await open({});
  expect(document.querySelector('a[href="mailto:old@example.com"]')).toBeTruthy();
  expect(screen.queryByTestId('asked-email')).toBeNull();
});
