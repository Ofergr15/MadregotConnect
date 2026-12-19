// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { BandMeaning } from '@/components/academy/BandPaces';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));

const band = { id: 'b1', name: 'Band', goal: null, paceProfile: null } as never;

function view(locale: 'he' | 'en', canEdit = true) {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <BandMeaning band={band} canEdit={canEdit} onChanged={() => {}} />
    </NextIntlClientProvider>,
  );
}

describe('BandMeaning copy', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('reads the empty line and edit label in each locale', () => {
    const h = view('he');
    expect(h.container.textContent).toContain('מה זה אומר — עוד לא נכתב');
    expect(h.getByLabelText('עריכת מה זה אומר')).toBeTruthy();
    cleanup();
    const e = view('en');
    expect(e.container.textContent).toContain('What it means — not written yet');
    expect(e.getByLabelText('Edit what it means')).toBeTruthy();
  });

  it('shows save / cancel in the editor and the failure line when the save is refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    const { getByLabelText, getByText, findByText } = view('en');
    fireEvent.click(getByLabelText('Edit what it means'));
    expect(getByText('Cancel')).toBeTruthy();
    fireEvent.click(getByText('Save'));
    expect(await findByText('Not saved — try again')).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it('hides the edit button from a non-manager', () => {
    const { queryByLabelText } = view('en', false);
    expect(queryByLabelText('Edit what it means')).toBeNull();
  });
});
