// @vitest-environment happy-dom
// /academy-register: a send that failed is said in the form's own language, and what was typed stays in the form.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import Page from '@/app/academy-register/page';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let reply: () => Promise<Response>;

beforeEach(() => {
  window.history.replaceState(null, '', '/academy-register?i=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return reply();
    if (url.startsWith('/api/academy/registration')) return Promise.resolve(json({ open: true, canRegister: true }));
    return Promise.resolve(json({ prefill: { name: 'Dana Levi', email: 'dana@example.com', phone: '0501234567', existing: true } }));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

const send = async (locale: 'he' | 'en') => {
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  await flush();
  fireEvent.click(screen.getByRole('radio', { name: 'בריא לחלוטין' }));
  fireEvent.click(screen.getByRole('button', { name: 'לשלוח' }));
  await flush();
  return screen.getByRole('alert').textContent;
};

it.each([['he', he], ['en', en]] as const)('%s: too many tries, a server error and no network, each in its words', async (locale, words) => {
  const w = words.academyRegister;
  for (const [answer, said] of [
    [() => Promise.resolve(json({ error: 'Too many attempts, try again in a minute' }, 429)), w.tooMany],
    [() => Promise.resolve(json({ error: 'Registration failed' }, 500)), w.sendFailed],
    [() => Promise.resolve(new Response('<html></html>', { status: 502 })), w.sendFailed],
    [() => Promise.reject(new TypeError('Failed to fetch')), w.sendFailed],
  ] as Array<[() => Promise<Response>, string]>) {
    reply = answer;
    expect(await send(locale)).toBe(said);
    // Still the form, with the answer chosen, and it can be sent again.
    expect((screen.getByRole('radio', { name: 'בריא לחלוטין' }) as HTMLInputElement).getAttribute('aria-checked') ?? String((screen.getByRole('radio', { name: 'בריא לחלוטין' }) as HTMLInputElement).checked)).toBe('true');
    expect((screen.getByRole('button', { name: 'לשלוח' }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();
  }
  expect(/[֐-׿]/.test(w.tooMany + w.sendFailed)).toBe(locale === 'he');
});

it('words the server wrote for the applicant are shown as they are', async () => {
  reply = () => Promise.resolve(json({ error: 'Academy registration is currently closed.', message: 'ההרשמה לאקדמיה סגורה כרגע.' }, 403));
  expect(await send('he')).toBe('ההרשמה לאקדמיה סגורה כרגע.');
});
