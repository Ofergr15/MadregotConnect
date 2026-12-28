// @vitest-environment happy-dom
/** /dashboard/records when its first load fails: the usual error line with a retry, not a skeleton that never ends. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ answer: {} as { data?: unknown; error?: unknown }, mutate: vi.fn(async () => undefined) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard/records', useSearchParams: () => new URLSearchParams('d=5k'),
}));
vi.mock('@/lib/api', () => ({
  useApi: (key: string | null) => ({ data: key ? h.answer.data : undefined, error: key ? h.answer.error : undefined, isLoading: false, isStale: false, mutate: h.mutate }),
  apiHeaders: vi.fn(async () => ({})),
}));
import ClubRecordsPage from '@/app/(app)/dashboard/records/page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
async function render(url = '/dashboard/records?d=5k') {
  window.history.replaceState(null, '', url);
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><ClubRecordsPage /></NextIntlClientProvider>);
  });
  return host;
}
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; h.mutate.mockClear(); });

describe('the records page, first load failed', () => {
  it.each(['/dashboard/records', '/dashboard/records?d=5k'])('%s: shows the error line, and its button asks again', async (url) => {
    h.answer = { error: new Error('503') };
    const host = await render(url);
    expect(host.textContent).toContain(he.loadError.title);
    const retry = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(he.loadError.retry));
    await act(async () => { retry!.click(); });
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });
  it('still loading: no error line; a later failure keeps the board on screen', async () => {
    h.answer = {};
    expect((await render()).textContent).not.toContain(he.loadError.title);
    act(() => root?.unmount());
    h.answer = { data: { buckets: [] }, error: new Error('503') };
    expect((await render()).textContent).not.toContain(he.loadError.title);
  });
});
