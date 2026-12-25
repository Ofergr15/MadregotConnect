// @vitest-environment happy-dom
// The web's weekly queue that did not load says so and can be tried again. It showed "loading" for as long as it failed.
import { expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const mutate = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: () => ({ data: undefined, isLoading: false, error: new Error('500'), mutate }) }));
import { WeeklyQueue } from '@/components/academy/WeeklyQueue';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it('says that it did not load, and tries again on a tap', async () => {
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => { root.render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><WeeklyQueue /></NextIntlClientProvider>); });
  // The two week arrows have a label; the button with words is the retry.
  const retry = [...box.querySelectorAll('button')].find((b) => !b.getAttribute('aria-label') && b.textContent?.trim());
  expect(retry).toBeTruthy();
  await act(async () => { retry!.click(); });
  expect(mutate).toHaveBeenCalledTimes(1);
  await act(async () => { root.unmount(); });
});
