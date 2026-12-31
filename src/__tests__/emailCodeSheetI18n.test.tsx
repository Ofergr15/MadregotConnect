// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { setSession: async () => {} } }) }));
vi.mock('@/lib/auth/use-strava-login', () => ({ useStravaLogin: () => ({ error: null, loading: false, signIn: () => {} }) }));

const { EmailCodeSheet } = await import('@/components/auth/EmailCodeSheet');

async function show(locale: 'he' | 'en') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en}>
        <EmailCodeSheet open onOpenChange={() => {}} />
      </NextIntlClientProvider>,
    );
  });
  return document.body;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('EmailCodeSheet copy', () => {
  it('keeps the Hebrew email step and rtl direction', async () => {
    const body = await show('he');
    for (const s of ['התחברות', 'שליחת קוד', 'כניסה עם Strava', 'או']) expect(body.textContent).toContain(s);
    expect(body.querySelector('main')!.getAttribute('dir')).toBe('rtl');
  });

  it('renders English with ltr direction and no Hebrew', async () => {
    const body = await show('en');
    for (const s of ['Sign in', 'Send code', 'Sign in with Strava']) expect(body.textContent).toContain(s);
    expect(body.querySelector('main')!.getAttribute('dir')).toBe('ltr');
    expect(body.textContent).not.toMatch(/[\u0590-\u05FF]/);
  });

  it('shows the localized error and then the code step', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    const body = await show('en');
    const input = body.querySelector('input[type=email]') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'a@example.com' } });
    await act(async () => { fireEvent.submit(input.closest('form')!); });
    expect(body.textContent).toContain('Try again in 15 minutes');
    await act(async () => { fireEvent.submit(input.closest('form')!); });
    expect(body.textContent).toContain('a@example.com');
    expect(body.textContent).toContain('is registered with us');
  });

  it('says why a sign-in that left the page came back, and back closes it', async () => {
    const close = vi.fn();
    await act(async () => {
      render(
        <NextIntlClientProvider locale="he" messages={he}>
          <EmailCodeSheet open onOpenChange={close} notice={{ text: 'לא הצלחנו', debug: 'ab12' }} />
        </NextIntlClientProvider>,
      );
    });
    expect(document.querySelector('[role=alert]')!.textContent).toBe('לא הצלחנוקוד לדיווח: ab12');
    fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent === 'חזרה')!);
    expect(close).toHaveBeenCalledWith(false);
  });

  it('an empty address or a short code is said on the screen and never sent', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    vi.stubGlobal('fetch', fetchMock);
    const body = await show('he');
    const submit = async () => { await act(async () => { fireEvent.submit(body.querySelector('form')!); }); };
    await submit();
    expect(body.textContent).toContain('חסר אימייל');
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(body.querySelector('input')!, { target: { value: 'a@example.com' } });
    await submit();
    fireEvent.change(body.querySelector('input')!, { target: { value: '123' } });
    await submit();
    expect(body.textContent).toContain('צריך את כל 6 הספרות');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
