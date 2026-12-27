// @vitest-environment happy-dom
// A save that fails late must not undo a newer change (review of the silent saves). Synthetic data only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
import { ReminderConfig } from '@/components/ReminderConfig';
import { putBack } from '@/lib/feedback/put-back';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('putBack', () => {
  const stored = { priority: 'low', notes: 'old', status: 'new' };
  it('puts back the refused field and keeps a newer change to another one', () => {
    expect(putBack({ ...stored, priority: 'high', notes: 'newer' }, { priority: 'high' }, stored)).toEqual({ ...stored, notes: 'newer' });
  });
  it('keeps a newer value of the same field', () => {
    expect(putBack({ ...stored, priority: 'medium' }, { priority: 'high' }, stored).priority).toBe('medium');
  });
});

it('the reminders take one save at a time, and a refusal goes back to the stored config', async () => {
  let refuse = () => {};
  const writes: string[] = [];
  vi.stubGlobal('fetch', vi.fn((_url: string, init?: { method?: string; body?: string }) => {
    if (init?.method !== 'PUT') {
      return Promise.resolve(new Response(JSON.stringify({ config: { teamDays: [2], dayBefore: { enabled: true, hour: 20 }, eveningBefore: { enabled: true, hour: 21 } } })));
    }
    writes.push(init.body ?? '');
    return new Promise<Response>((resolve) => { refuse = () => resolve(new Response('{}', { status: 503 })); });
  }));
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><ReminderConfig /></NextIntlClientProvider>); });
  const switches = () => Array.from(document.querySelectorAll('[role="switch"]'));
  await vi.waitFor(() => expect(switches()).toHaveLength(2));
  await act(async () => { fireEvent.click(switches()[0]); });
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  await act(async () => { fireEvent.click(switches()[1]); });
  expect(writes).toHaveLength(1);
  await act(async () => { refuse(); });
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe(he.manageMembersSheets.saveFailed));
  expect(switches().map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'true']);
  await act(async () => { fireEvent.click(switches()[1]); });
  await vi.waitFor(() => expect(writes).toHaveLength(2));
});
