// @vitest-environment happy-dom
/**
 * Sentry WEB-7 (/academy-register): a sign-up that crashed the page.
 *
 * The form picks its steps from the invite's prefill: four pages for a new applicant, ONE for
 * an existing trainee or an imported card. The prefill arrives asynchronously (a cold
 * serverless start on a phone is seconds), and the applicant on a personal link can type the
 * first page and press המשך before it lands. When it lands the step list shrinks to one page
 * while `step` still says 1, `STEPS[step]` is undefined, and the render throws on `.keys` —
 * the whole page goes to the crash screen and the applicant cannot finish. Reproduced from the
 * code (no Sentry access here): minified, the thrown TypeError names the bundle's mangled step
 * array, which is the likeliest source of the two-letter "Na" in the report.
 *
 * Also pinned: a reply that is not JSON (a gateway page) is said in the form's words and the
 * button is usable again, instead of the browser's raw parser message.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import Page from '@/app/academy-register/page';

// The page reads its phone copy through next-intl (Q-174).
const AcademyRegisterPage = () => (
  <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>
);

const TOKEN = 'a'.repeat(32);
let resolvePrefill: ((body: unknown) => void) | null = null;
let postReply: () => Response;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  resolvePrefill = null;
  postReply = () => json({ success: true });
  window.history.replaceState(null, '', `/academy-register?i=${TOKEN}`);
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith('/api/academy/registration')) return Promise.resolve(json({ open: true, canRegister: true }));
    if (url.startsWith('/api/academy/register?i=')) {
      return new Promise<Response>((res) => { resolvePrefill = (b) => res(json(b)); });
    }
    if (url === '/api/academy/register' && init?.method === 'POST') return Promise.resolve(postReply());
    return Promise.reject(new Error(`unexpected fetch ${url}`));
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value } });
}

async function fillFirstPageAndContinue() {
  await flush();
  type('שם פרטי', 'Dana');
  type('שם משפחה', 'Levi');
  type('אימייל', 'dana@example.com');
  type('מספר נייד', '0501234567');
  fireEvent.click(screen.getAllByRole('radio')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'המשך' }));
  await flush();
  expect(screen.getByText('קצת עליך')).toBeTruthy();
}

describe('/academy-register — the prefill lands after the first page', () => {
  it('does not crash when an existing trainee\'s one-page form replaces the four pages', async () => {
    render(<AcademyRegisterPage />);
    await fillFirstPageAndContinue();
    await act(async () => { resolvePrefill!({ prefill: { name: 'Dana Levi', email: 'dana@example.com', phone: '0501234567', existing: true } }); });
    await flush();
    // The one page, on its send button — not the crash screen.
    expect(screen.getByText('כמה פרטים, ואתה באפליקציה')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'לשלוח' })).toBeTruthy();
  });

  it('does not crash when an imported card\'s confirm page replaces the four pages', async () => {
    render(<AcademyRegisterPage />);
    await fillFirstPageAndContinue();
    await act(async () => {
      resolvePrefill!({ prefill: { name: 'Dana Levi', email: 'dana@example.com', phone: '0501234567', existing: true, imported: true, fields: { city: 'Haifa' } } });
    });
    await flush();
    expect(screen.getByRole('button', { name: 'לשלוח' })).toBeTruthy();
  });
});

describe('/academy-register — a reply that is not JSON', () => {
  it('says it in the form\'s words and lets the applicant send again', async () => {
    postReply = () => new Response('<html>An error occurred</html>', { status: 502, headers: { 'Content-Type': 'text/html' } });
    render(<AcademyRegisterPage />);
    await flush();
    await act(async () => { resolvePrefill!({ prefill: { name: 'Dana Levi', email: 'dana@example.com', phone: '0501234567', existing: true } }); });
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: 'בריא לחלוטין' }));
    fireEvent.click(screen.getByRole('button', { name: 'לשלוח' }));
    await flush();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('ההרשמה נכשלה, אפשר לנסות שוב');
    expect((screen.getByRole('button', { name: 'לשלוח' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
