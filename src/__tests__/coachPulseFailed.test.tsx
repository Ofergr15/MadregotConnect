// @vitest-environment happy-dom
// The coach's pulse on the web: a failed read says so and offers to try again. It was a skeleton that never ended.
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const mutate = vi.fn(async () => undefined);
let answer: { data?: unknown; error?: unknown } = {};
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: answer.data, error: answer.error, isLoading: false, isStale: false, mutate }), apiHeaders: async () => ({}) }));
import { CoachPulse } from '@/components/CoachPulse';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const render = async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><CoachPulse /></NextIntlClientProvider>); });
  return host;
};
afterEach(async () => { await act(async () => { root?.unmount(); }); document.body.innerHTML = ''; });

it('a failed read is said, with a way to try again', async () => {
  answer = { error: new Error('500') };
  const host = await render();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => { host.querySelector('button')!.click(); });
  expect(mutate).toHaveBeenCalled();
});
it('read, and nothing to show: no card, as before', async () => {
  answer = { data: { attention: [], celebrate: [] } };
  expect((await render()).textContent).toBe('');
});
