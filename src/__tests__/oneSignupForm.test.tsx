// @vitest-environment happy-dom
// One sign-up form on the site (1.1.2027): every older address opens it or leads to it, a personal academy link stays on its card, and
// with `web_signup_v3` off each page is as it was. Synthetic people only.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ q: '', replace: vi.fn(), signOut: vi.fn(async () => {}), on: true }));
const router = { push: () => {}, replace: h.replace };
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(h.q), useRouter: () => router, redirect: (to: string) => { throw new Error(`to ${to}`); },
}));
vi.mock('@/lib/join/signup-flow-server', () => ({ signupFlowSwitches: async () => ({ on: h.on, u21: true }) }));
vi.mock('@/lib/academy/registration', () => ({ isRegistrationOpen: async () => true }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) }));
vi.mock('@/lib/auth/sign-out', () => ({ signOutEverywhere: h.signOut }));
vi.mock('@/lib/onboarding/track', () => ({ trackOnb: () => {} }));

import { AcademySwitch } from '@/components/join/AcademySwitch';
import { SignupSwitch } from '@/components/join/SignupSwitch';
import { SIGNED_IN_AS_KEY } from '@/lib/join/signup-flow';
import Academy from '@/app/academy/page';
import OnboardLayout from '@/app/join/onboard/layout';
import AcademyJoinLayout from '@/app/join/academy/[token]/layout';
import Welcome from '@/app/welcome/page';

const TOKEN = 'a'.repeat(32);
let prefill: object | null;
let answer: object;
const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
const asked: string[] = [];
const show = async (ui: ReactNode) => { await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>); }); };
const academy = (on = true) => show(<AcademySwitch on={on} u21><p>the academy&apos;s own form</p></AcademySwitch>);
const input = (name: string) => document.querySelector<HTMLInputElement>(`[name=${name}]`)!;
const press = async (words: string) => { await act(async () => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes(words))!); }); };

beforeEach(() => {
  h.q = ''; h.on = true; h.replace.mockClear(); h.signOut.mockClear(); prefill = null; answer = { success: true }; sent.length = 0; asked.length = 0;
  sessionStorage.clear(); window.history.replaceState(null, '', '/');
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    asked.push(String(url));
    if (init?.method === 'POST') { sent.push({ url: String(url), body: JSON.parse(init.body!) }); return { ok: !String(url).includes('email-code'), status: 200, json: async () => answer }; }
    return { ok: true, status: 200, json: async () => (String(url).includes('/api/academy/register?') ? { prefill } : String(url).includes('registration') ? { canRegister: true } : { groups: [] }) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const CLUB = 'MADREGOT CLUB', TEAMS = 'ACADEMY TEAMS', ONLINE = 'ONLINE PERSONAL COACHING', U21 = 'UNDER 21';
const tracks = () => [...document.querySelectorAll('button bdi')].map((b) => b.textContent);

describe('/academy-register', () => {
  it('opens the one form, with every track', async () => {
    await academy();
    expect(tracks()).toEqual([CLUB, TEAMS, ONLINE, U21]);
  });
  it('is as it was while the form is off', async () => {
    h.q = `i=${TOKEN}`;
    await academy(false);
    expect(screen.getByText(/own form/)).toBeTruthy();
    expect(asked).toEqual([]);
  });
  it.each([[{ existing: true }], [{ existing: true, imported: true }]])('a trainee who only goes over their details gets the page for that: %j', async (more) => {
    h.q = `i=${TOKEN}`; prefill = { name: 'Dana Cohen', email: 'dana@example.test', phone: '', ...more };
    await academy();
    await waitFor(() => screen.getByText(/own form/));
  });
  it('a personal link: the academy tracks alone, filled in, sent on the same card, and told when they are in', async () => {
    h.q = `i=${TOKEN}`; prefill = { name: 'דנה כהן', email: 'dana@example.test', phone: '0501112222', existing: false };
    await academy();
    await waitFor(() => expect(tracks()).toEqual([TEAMS, ONLINE]));
    expect(asked).toContain(`/api/academy/registration?invite=${TOKEN}`);
    await press(TEAMS);
    expect([input('first').value, input('last').value, input('email').value, input('phone').value]).toEqual(['דנה', 'כהן', 'dana@example.test', '0501112222']);
    const type = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
    const [day, month, year] = document.querySelectorAll('select');
    await type(day, '14'); await type(month, '3'); await type(year, '1994');
    await press('אישה');
    await type(input('weight'), '60'); await type(input('height'), '170'); await type(input('city'), 'חיפה');
    await press('המשך');
    await type(document.querySelector('#su-time')!, '14500'); await type(document.querySelector('#su-history')!, 'רצה');
    await press('המשך');
    await press('בריאים לחלוטין');
    answer = { success: true, alreadyIn: true };
    await press('שליחה');
    await waitFor(() => screen.getByText('כבר אישרנו אתכם'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: '/api/academy/register', body: { inviteToken: TOKEN, name: 'דנה כהן', email: 'dana@example.test', intake: { gender: 'אישה', birthDate: '1994-03-14' } } });
  });
});

describe('the other addresses', () => {
  it('/academy leads to the form and says that it came from Instagram', async () => {
    await expect(Academy({ searchParams: Promise.resolve({}) })).rejects.toThrow('to /register?path=academy&src=ig');
    await expect(Academy({ searchParams: Promise.resolve({ src: 'form' }) })).rejects.toThrow('src=form');
    h.on = false;
    await expect(Academy({ searchParams: Promise.resolve({}) })).resolves.toBeTruthy();
  });
  it('/join/onboard leads to the form', async () => {
    await expect(OnboardLayout({ children: null })).rejects.toThrow('to /register?from=login');
    h.on = false;
    await expect(OnboardLayout({ children: 'x' })).resolves.toBe('x');
  });
  it('an old academy approval link leads to the personal page, and never asks for a watch on the way in', async () => {
    const at = { children: 'x', params: Promise.resolve({ token: TOKEN }) };
    await expect(AcademyJoinLayout(at)).rejects.toThrow(`to /join/${TOKEN}`);
    h.on = false;
    await expect(AcademyJoinLayout(at)).resolves.toBe('x');
  });
  it('a sign-in with no account: says so under the tracks, fills in what it knew, and is not left open', async () => {
    h.q = 'from=login'; sessionStorage.setItem(SIGNED_IN_AS_KEY, JSON.stringify({ email: 'dana@example.test', first: 'Dana', last: 'Cohen' }));
    await show(<SignupSwitch on u21 before={null}>old</SignupSwitch>);
    expect(screen.getByText(/לא מצאנו חשבון/)).toBeTruthy();
    expect(h.signOut).toHaveBeenCalledTimes(1);
    await press(CLUB);
    expect([input('first').value, input('email').value]).toEqual(['Dana', 'dana@example.test']);
  });
  it('the same link, opened by somebody who is signed in, signs nobody out', async () => {
    h.q = 'from=login';
    await show(<SignupSwitch on u21 before={null}>old</SignupSwitch>);
    expect(h.signOut).not.toHaveBeenCalled();
  });
  it.each(['/welcome', '/welcome?t=nobody'])('%s leads to the site\'s own sign-in', async (at) => {
    window.history.replaceState(null, '', at);
    await show(<Welcome />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/?signin=1'));
  });
});
