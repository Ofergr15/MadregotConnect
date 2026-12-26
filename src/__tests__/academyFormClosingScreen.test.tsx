// @vitest-environment happy-dom
/** /academy-register, the closing screen: a mail is spoken of only when the answer says that it went. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import Page from '@/app/academy-register/page';

let prefill: Record<string, unknown> | null = null;
let reply: Record<string, unknown> = {};
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  window.history.replaceState(null, '', `/academy-register?i=${'a'.repeat(32)}`);
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith('/api/academy/registration')) return Promise.resolve(json({ open: true, canRegister: true }));
    if (url.startsWith('/api/academy/register?i=')) return Promise.resolve(json({ prefill }));
    if (url === '/api/academy/register' && init?.method === 'POST') return Promise.resolve(json(reply));
    return Promise.reject(new Error(`unexpected fetch ${url}`));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });

/** Every empty question on this page gets an answer: the first choice, a real date, a few letters. */
function fillPage() {
  for (const g of screen.queryAllByRole('radiogroup')) fireEvent.click(g.querySelector('[role="radio"]')!);
  for (const el of Array.from(document.querySelectorAll<HTMLSelectElement>('form select'))) {
    if (!el.value) fireEvent.change(el, { target: { value: Array.from(el.options).find((o) => o.value)!.value } });
  }
  for (const el of Array.from(document.querySelectorAll<HTMLInputElement>('form textarea, form input'))) {
    if (el.id !== 'ar-website' && !el.value) fireEvent.change(el, { target: { value: 'Haifa' } });
  }
}

type Who = 'imported' | 'existing' | 'new';
async function closing(answer: Record<string, unknown>, who: Who): Promise<string> {
  reply = answer;
  prefill = {
    name: 'Dana Levi', email: 'dana@example.com', phone: '0501234567', existing: who !== 'new',
    ...(who === 'imported' ? { imported: true, fields: { city: 'Haifa' } } : {}),
  };
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  await flush();
  for (let page = 0; page < 4 && !screen.queryByTestId('academy-received'); page++) {
    fillPage();
    fireEvent.click(screen.getByRole('button', { name: /^(המשך|לשלוח)$/ }));
    await flush();
  }
  return screen.getByTestId('academy-received').textContent || '';
}

describe('the holder of a card from the file, let in', () => {
  it('the mail went: the screen says so', async () => {
    const text = await closing({ success: true, letIn: true, mailed: true }, 'imported');
    expect(text).toContain('שלחנו עכשיו מייל');
    expect(text).toContain('dana@example.com');
    expect(text).toContain('בספאם');
  });
  it.each([['did not go', { mailed: false }], ['not said', {}]])('the mail %s: no mail is promised, and there is a way on', async (_n, more) => {
    const text = await closing({ success: true, letIn: true, ...more }, 'imported');
    expect(text).not.toMatch(/שלחנו|מייל|ספאם/);
    expect(text).toContain('אפשר לפנות לצוות האקדמיה');
  });
});

describe('everybody else', () => {
  it('an applicant: the address as it was registered, and no word of a mail that went', async () => {
    const text = await closing({ success: true }, 'new');
    expect(text).toContain('כתובת המייל שנרשמה: dana@example.com');
    expect(text).not.toContain('שלחנו');
  });
  it('an existing trainee, and a card that was not let in: nothing was sent, by the screen', async () => {
    expect(await closing({ success: true }, 'existing')).not.toContain('שלחנו');
    cleanup();
    expect(await closing({ success: true, letIn: false }, 'imported')).not.toContain('שלחנו');
  });
});
