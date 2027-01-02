// @vitest-environment happy-dom
// A link opened in the installed site while somebody is signed in there: the person chooses, and never has to find the sign-out first.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import he from '../../messages/he.json';
import { openedByLink } from '@/lib/install/opened-by-link';

const h = vi.hoisted(() => ({ replace: vi.fn(), signOut: vi.fn(async () => {}), link: false, session: { access_token: 'x' } as object | null }));
const router = { push: () => {}, replace: h.replace };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: h.session } }) } }) }));
vi.mock('@/lib/auth/use-strava-login', () => ({ useStravaLogin: () => ({ error: null, loading: false, signIn: () => {} }) }));
vi.mock('@/lib/onboarding/track', () => ({ trackOnb: () => {} }));
vi.mock('@/lib/auth/sign-out', () => ({ signOutEverywhere: h.signOut }));
vi.mock('@/lib/auth/silent-reauth', () => ({ trySilentReauth: async () => null }));
vi.mock('@/lib/install/platform', async (o) => ({ ...(await o<object>()), detectInstallPlatform: () => 'standalone' }));
vi.mock('@/lib/install/opened-by-link', async (o) => ({ ...(await o<object>()), pageOpenedByLink: () => h.link }));
vi.mock('@/components/landing/NewHome', () => ({ NewHome: ({ onSignIn }: { onSignIn: () => void }) => <button onClick={onSignIn}>the club page</button> }));

const { default: Home } = await import('@/app/page');
const { default: Welcome } = await import('@/app/welcome/page');

let who: { status: number; body: object };
const said = () => document.body.textContent ?? '';
const show = async (ui: ReactNode, at: string) => {
  window.history.replaceState({}, '', at);
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};
const press = async (label: string) => {
  await act(async () => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!); await new Promise((r) => setTimeout(r, 20)); });
};

beforeEach(() => {
  h.replace.mockClear(); h.signOut.mockClear(); h.link = false; h.session = { access_token: 'x' };
  localStorage.setItem('athlete_id', 'a1'); localStorage.setItem('athlete_name', 'Dana Test');
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const a = String(url).includes('email-code') ? who : { status: 200, body: {} };
    return { ok: a.status < 400, status: a.status, json: async () => a.body };
  }));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('a personal link', () => {
  it("somebody else's: asks, and changes account only on a tap", async () => {
    who = { status: 200, body: { firstName: 'Noa', maskedEmail: 'n•••@example.com', mine: false } };
    await show(<Welcome />, '/welcome?t=token12345');
    expect(said()).toContain('מחוברים כאן בשם Dana Test');
    expect(h.replace).not.toHaveBeenCalled();
    expect(h.signOut).not.toHaveBeenCalled();
    await press('כניסה בשם Noa');
    expect(h.signOut).toHaveBeenCalledOnce();
  });
  it('staying goes to the app', async () => {
    who = { status: 200, body: { firstName: null, maskedEmail: 'n•••@example.com', mine: false } };
    await show(<Welcome />, '/welcome?t=token12345');
    await press('להמשיך בשם');
    expect(h.replace).toHaveBeenCalledOnce();
    expect(h.signOut).not.toHaveBeenCalled();
  });
  it.each([['their own', 200, { firstName: null, maskedEmail: 'd', mine: true }], ['unknown', 404, {}]])('%s: straight in', async (_n, status, body) => {
    who = { status, body };
    await show(<Welcome />, '/welcome?t=token12345');
    expect(h.replace).toHaveBeenCalledOnce();
  });
});

describe('the site address and the sign-in link', () => {
  it('a sign-in link asks who', async () => {
    await show(<Home />, '/?signin=1');
    expect(said()).toContain('כניסה עם חשבון אחר');
    expect(h.replace).not.toHaveBeenCalled();
    await press('להמשיך בשם');
    expect(h.replace).toHaveBeenCalledWith('/auth/resolve');
  });
  it('the address by a link shows the club page; its sign-in leads a signed-in member in', async () => {
    h.link = true;
    await show(<Home />, '/');
    expect(said()).toContain('the club page');
    expect(h.replace).not.toHaveBeenCalled();
    await press('the club page');
    expect(h.replace).toHaveBeenCalledWith('/auth/resolve');
  });
  it('signed out, its sign-in opens the code page', async () => {
    h.link = true; h.session = null;
    await show(<Home />, '/');
    await press('the club page');
    expect(said()).toContain(he.emailCodeSheet.sendCode);
  });
  it('from the icon or a sign-out: as before', async () => {
    await show(<Home />, '/');
    expect(h.replace).toHaveBeenCalledWith('/auth/resolve');
  });
});

describe('openedByLink', () => {
  const at = { ua: 'Mozilla/5.0 (Linux; Android 15)', standalone: true, entry: 'https://www.madregot.app/', type: 'navigate', referrer: '' };
  it.each([
    ['a link from another app', {}, true],
    ['a link from another site', { referrer: 'https://example.com/' }, true],
    ['the icon', { entry: 'https://www.madregot.app/feed' }, false],
    ['a sign-out', { referrer: 'https://www.madregot.app/feed' }, false],
    ['a sign-in link', { entry: 'https://www.madregot.app/?signin=1' }, false],
    ['a failed Strava sign-in', { entry: 'https://www.madregot.app/?strava=error' }, false],
    ['a reload', { type: 'reload' }, false],
    ['the browser', { standalone: false }, false],
    ['an iPhone', { ua: 'iPhone' }, false],
  ])('%s', (_n, over, want) => expect(openedByLink({ ...at, ...over })).toBe(want));
});
