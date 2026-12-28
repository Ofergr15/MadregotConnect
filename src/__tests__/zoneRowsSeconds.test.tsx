// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({
  useApi: () => ({
    data: { basis: 'test', basisDate: '2026-12-01', thresholdSec: 270, zones: [{ zone: 'tempo', suggested: 252, set: null }], lapsed: null },
    mutate: async () => undefined,
  }),
  apiHeaders: async () => ({}),
}));
vi.mock('@/components/tour/Hotspot', () => ({ Hotspot: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { ZoneRows } from '@/components/academy/ZoneRows';

/** A pace typed with 60 seconds or more is refused with a reason, never saved as another pace. */

const put = vi.fn();
beforeEach(() => { put.mockReset().mockResolvedValue(new Response('{}')); vi.stubGlobal('fetch', put); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function open(locale: 'he' | 'en') {
  const c = render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <ZoneRows athleteId="synthetic-athlete" />
    </NextIntlClientProvider>,
  );
  fireEvent.click(c.container.querySelector('button svg')!.closest('button')!);
  return { c, input: c.container.querySelector('input')!, save: c.getByText(locale === 'he' ? 'שמירה' : 'Save') as HTMLButtonElement };
}

describe('ZoneRows: seconds of 60 or more', () => {
  it.each([['he', 'השניות צריכות להיות בין 00 ל־59'], ['en', 'Seconds must be between 00 and 59']] as const)('%s: says why, and Save stays closed', async (locale, words) => {
    const { c, input, save } = open(locale);
    expect(c.queryByRole('alert')).toBeNull();
    fireEvent.change(input, { target: { value: '4:75' } });
    expect(c.getByRole('alert').textContent).toBe(words);
    expect(save.disabled).toBe(true);
    await act(async () => { fireEvent.click(save); });
    expect(put).not.toHaveBeenCalled();
  });

  it('a corrected pace clears the message and is what gets saved', async () => {
    const { c, input, save } = open('en');
    fireEvent.change(input, { target: { value: '4:75' } });
    fireEvent.change(input, { target: { value: '4:15' } });
    expect(c.queryByRole('alert')).toBeNull();
    expect(save.disabled).toBe(false);
    await act(async () => { fireEvent.click(save); });
    expect(JSON.parse((put.mock.calls[0][1] as RequestInit).body as string).zones).toEqual({ tempo: 255 });
  });
});
