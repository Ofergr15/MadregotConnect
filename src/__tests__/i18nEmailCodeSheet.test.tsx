// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { setSession: vi.fn() } }) }));
vi.mock('@/lib/auth/use-strava-login', () => ({
  useStravaLogin: () => ({ signIn: vi.fn(), loading: false, error: null }),
}));
vi.mock('@/lib/help-whatsapp', () => ({ helpWhatsAppHref: (msg: string) => `https://wa.me/1?text=${encodeURIComponent(msg)}` }));

import { EmailCodeSheet } from '@/components/auth/EmailCodeSheet';

/**
 * The email-code sign-in sheet reads its copy from messages/{he,en}.json under
 * `emailCodeSheet`. Hebrew renders as it did before the move; English has no Hebrew left.
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).emailCodeSheet;
const EN = (en as unknown as Record<string, Ns>).emailCodeSheet;

async function mount(locale: 'he' | 'en') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <EmailCodeSheet open onOpenChange={() => {}} />
      </NextIntlClientProvider>,
    );
  });
}
const text = () => document.body.textContent ?? '';

async function toCodeStep(address: string, status = 200) {
  const fetchMock = vi.fn(async () => new Response('{}', { status }));
  vi.stubGlobal('fetch', fetchMock);
  const input = document.querySelector('input[type="email"]') as HTMLInputElement;
  await act(async () => { fireEvent.change(input, { target: { value: address } }); });
  await act(async () => { fireEvent.submit(input.form!); });
}

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => cleanup());

describe('emailCodeSheet copy', () => {
  it('keeps he and en keys in step, sorted', () => {
    expect(Object.keys(EN)).toEqual(Object.keys(HE));
    expect(Object.keys(HE)).toEqual([...Object.keys(HE)].sort());
  });

  it('renders the Hebrew email step exactly as before', async () => {
    await mount('he');
    const s = text();
    for (const w of ['כניסה עם המייל', 'כותבים את המייל שאיתו נרשמתם למדרגות, ונשלח אליו קוד של 6 ספרות.', 'שליחת קוד',
      'או', 'כניסה עם Strava', 'נרשמתם דרך Strava ולא זוכרים את המייל? השתמשו בכפתור הכתום.']) {
      expect(s).toContain(w);
    }
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('כניסה עם המייל');
    expect(document.querySelector('button[aria-label="סגירה"]')).not.toBeNull();
  });

  it('renders the Hebrew code step with the address in an LTR bdi', async () => {
    await mount('he');
    await toCodeStep('a@b.co');
    const s = text();
    expect(s).toContain('אם הכתובת a@b.co רשומה אצלנו, קוד בדרך. כדאי לבדוק גם בספאם.');
    expect(document.querySelector('bdi[dir="ltr"]')?.textContent).toBe('a@b.co');
    for (const w of ['לא מגיע תוך דקה? אולי נרשמתם עם כתובת אחרת — אפשר לנסות אותה.', 'כתבו לנו בווטסאפ', 'כניסה', '→ מייל אחר', 'שליחת קוד חדש']) {
      expect(s).toContain(w);
    }
    const href = document.querySelector('a[href^="https://wa.me"]')?.getAttribute('href') ?? '';
    expect(decodeURIComponent(href)).toContain('היי, ניסיתי להיכנס לאפליקציה של מדרגות עם קוד במייל והוא לא מגיע');
  });

  it('shows the Hebrew rate-limit error', async () => {
    await mount('he');
    await toCodeStep('a@b.co', 429);
    expect(text()).toContain('נשלחו כבר כמה קודים. נסו שוב בעוד רבע שעה.');
  });

  it('renders English with no Hebrew, both steps', async () => {
    await mount('en');
    expect(text()).toContain('Sign in with email');
    expect(text()).toContain('Sign in with Strava');
    expect(text()).not.toMatch(HEBREW);
    await toCodeStep('a@b.co');
    expect(text()).toContain('If a@b.co is registered with us, a code is on its way.');
    expect(text()).not.toMatch(HEBREW);
  });
});
