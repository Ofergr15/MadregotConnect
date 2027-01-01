// @vitest-environment happy-dom
// The website's two code pages: the same words whatever the address, a way to the join form, "one try left", and no "sign-up failed" for too many tries.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }) }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { setSession: async () => {}, getSession: async () => ({ data: { session: null } }) } }) }));
vi.mock('@/lib/auth/use-strava-login', () => ({ useStravaLogin: () => ({ error: null, loading: false, signIn: () => {} }) }));
vi.mock('@/lib/onboarding/track', () => ({ trackOnb: () => {} }));

const { EmailCodeSheet } = await import('@/components/auth/EmailCodeSheet');
const { default: Welcome } = await import('@/app/welcome/page');
const { JoinFlow } = await import('@/components/join/JoinFlow');

const JOIN = ['עוד לא הצטרפתם? לבקשת הצטרפות', 'עוד לא חברים? הצטרפות'];
const WAITING = 'קוד נשלח רק אחרי הרשמה ואישור. עוד אין אישור? יגיע מייל שמסביר מה עושים.';
const RETRY = 'הקוד לא נכון או שפג תוקפו. אפשר לנסות שוב, או לבקש קוד חדש. כדאי לבדוק שהמייל נכון.';

let answers: Record<string, { status: number; body: object }> = {};
const said = () => document.body.textContent ?? '';
const show = async (ui: ReactNode, locale: 'he' | 'en' = 'he') => {
  await act(async () => { render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>); });
};
const fill = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const press = async (label: string) => { await act(async () => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!); }); };
const submit = async () => { await act(async () => { fireEvent.submit(document.querySelector('form')!); }); };
const toCode = async () => { await fill(document.querySelector('input[type=email]')!, 'dana@example.test'); await submit(); };
const joinLinks = () => [...document.querySelectorAll('a')].filter((a) => JOIN.includes(a.textContent ?? '')).map((a) => a.getAttribute('href'));

beforeEach(() => {
  answers = { send: { status: 200, body: { ok: true } } };
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
    const u = String(url);
    const a = u.includes('/api/public/signup') ? answers.signup
      : u.includes('/api/public/groups') ? { status: 200, body: { groups: [{ id: 'g1', name: 'Sub 2:50', index: 0 }] } }
        : u.includes('email-code') ? answers[JSON.parse(init!.body!).action] : { status: 200, body: { features: {} } };
    return { ok: a.status < 400, status: a.status, json: async () => a.body };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each([['the sheet', () => <EmailCodeSheet open onOpenChange={() => {}} />], ['/welcome', () => <Welcome />]] as const)('%s', (name, ui) => {
  it('offers the join form, and says when a code is not sent yet', async () => {
    await show(ui());
    if (name === 'the sheet') expect(joinLinks()).toEqual(['/register']);
    await toCode();
    expect(joinLinks()).toEqual(['/register']);
    expect(said()).toContain(WAITING);
  });

  it('one sentence for every address when the server says so, and the usual words when it does not', async () => {
    const one = 'רשומה אצלנו, קוד בדרך. אם לא מגיע כלום, אפשר לכתוב לצוות.';
    await show(ui()); await toCode();
    expect(said()).not.toContain(one);
    cleanup();
    answers.send = { status: 200, body: { ok: true, neutral: true } };
    await show(ui()); await toCode();
    expect(said()).toContain(`אם הכתובת dana@example.test ${one}`);
    expect(said()).not.toMatch(/שלחנו קוד|כתובת אחרת/);
    expect(joinLinks()).toEqual(['/register']);
  });

  it.each([
    [{ error: 'wrong-code', left: 4 }, 'הקוד לא נכון. נשארו עוד 4 ניסיונות.'],
    [{ error: 'wrong-code', left: 1 }, 'הקוד לא נכון. נשאר ניסיון אחד.'],
    [{ error: 'wrong-code', left: 0 }, RETRY],
    [{ error: 'expired' }, RETRY],
  ])('%j', async (body, words) => {
    answers.verify = { status: 400, body };
    await show(ui());
    await toCode();
    await fill(document.querySelector('input')!, '123456');
    await submit();
    expect(said()).toContain(words);
  });
});

it('the sheet in English: one attempt, no Hebrew', async () => {
  answers.verify = { status: 400, body: { error: 'wrong-code', left: 1 } };
  await show(<EmailCodeSheet open onOpenChange={() => {}} />, 'en');
  await toCode();
  await fill(document.querySelector('input')!, '123456');
  await submit();
  expect(said()).toContain('1 attempt left.');
  expect(said()).not.toMatch(/[֐-׿]/);
});

describe('the join form', () => {
  // Each test is a visit of its own: the form keeps its step and what was typed for the tab.
  beforeEach(() => { sessionStorage.clear(); window.history.replaceState(null, ''); });
  const sendForm = async () => {
    await show(<JoinFlow initialPath="club" />);
    const inputs = document.querySelectorAll('input');
    await fill(inputs[0], 'Dana'); await fill(inputs[1], 'Levi'); await fill(inputs[2], 'dana@example.test');
    await press('המשך');
    await fill(document.querySelector('input')!, '2:41:20');
    await press('המשך');
    await press(he.join.flow.send);
  };

  it('too many tries: says to wait, not that it failed', async () => {
    answers.signup = { status: 429, body: { error: 'Too many attempts' } };
    await sendForm();
    expect(said()).toContain('היו יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות.');
    expect(said()).not.toContain('ההרשמה נכשלה');
  });

  it.each([
    ['new', 'ההמשך יגיע במייל'], ['pending', 'כבר קיבלנו את הבקשה'], ['member', 'כבר יש לכם חשבון'],
  ])('%s: its own last screen', async (state, words) => {
    answers.signup = { status: 200, body: { ok: true, state } };
    await sendForm();
    expect(said()).toContain(words);
  });
});
