// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../messages/en.json';
import he from '../../messages/he.json';

const server = vi.hoisted(() => ({ on: [] as string[], broken: false, unread: '' }));
/** The switches as the page reads them: the rows that are on, of the switches that were asked for. */
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      let rows = server.on.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true }));
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'order', 'limit', 'range', 'abortSignal']) q[m] = () => q;
      let slow = server.broken;
      const only = (column: string, value: string | string[]) => { if (column === 'feature') { slow ||= [value].flat().includes(server.unread); rows = rows.filter((r) => [value].flat().includes(r.feature)); } return q; };
      q.eq = only; q.in = only;
      q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(slow ? { data: null, error: { code: '57014', message: 'slow' } } : { data: rows, error: null }).then(ok, no);
      return q;
    },
  }),
}));
/** The form as it was, with `web_signup_v3` off. The new screen is in signupFlow.test.tsx. */
vi.mock('@/lib/join/signup-flow-server', () => ({ signupFlowSwitches: async () => ({ on: false, u21: true }) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ Authorization: 'Bearer t' }) }));
import U21Page from '@/app/u21/page';
import { U21RegisterEntry } from '@/app/register/U21RegisterEntry';
import { U21ContactForm } from '@/components/u21/U21ContactForm';
import { U21ContactRequests } from '@/components/u21/U21ContactRequests';

const w = he.u21Contact; const s = he.u21ContactStaff;
const show = (ui: ReactElement, locale: 'he' | 'en' = 'he') => render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
let calls: Array<[string, RequestInit | undefined]>;
let answer: (url: string, init?: RequestInit) => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { calls.push([url, init]); return answer(url, init); }));
  window.scrollTo = () => {};
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const born = (years: number) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - years, d.getUTCMonth() - 1, 10); return d.toISOString().slice(0, 10); };
const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(box(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('the registration page', () => {
  const entry = async (features: object) => { answer = () => json({ features }); show(<U21RegisterEntry />); await waitFor(() => expect(calls).toHaveLength(1)); await new Promise((r) => setTimeout(r, 10)); };
  it('off: nothing is there, and the long form\'s own section is as it was', async () => {
    await entry({ u21_contact_only: false });
    expect(document.body.textContent).toBe('');
    cleanup(); calls = [];
    await entry({ u21_entry: true });
    expect(screen.getByTestId('u21-register-entry')).toBeTruthy();
    expect(screen.queryByTestId('u21-contact-card')).toBeNull();
  });
  it('on: the owner\'s words and one way in, also when the long form\'s switch is on', async () => {
    await entry({ u21_contact_only: true, u21_entry: true });
    expect(screen.queryByTestId('u21-register-entry')).toBeNull();
    for (const line of ['מיועד למתאמנים ומתאמנות בתהליך הכנה לצבא, שנת שירות, מכינה או במהלך השירות הצבאי המחפשים הכוונה וליווי אישי מקצועי', 'בניית תוכנית אימון אישית לפי המטרות שלכם', 'ליווי אישי ע״י מאמן מקצועי', 'מעטפת מקצועית מטעם המדרגות']) expect(screen.getByText(line)).toBeTruthy();
    expect([...document.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/u21']);
  });
});

describe('the form', () => {
  const fill = (age: number) => { type(w.fullName, 'Noga Example'); type(w.birthDate, born(age)); type(w.phone, '0501112222'); };
  it('asks for a parent only under 18, and sends the four details alone', async () => {
    answer = () => json({ ok: true });
    show(<U21ContactForm />);
    expect(screen.queryByLabelText(w.parentPhone)).toBeNull();
    fill(16);
    press(w.send);
    expect(screen.getByText(w.error.parentPhone.required)).toBeTruthy();
    expect(calls).toHaveLength(0);
    type(w.parentPhone, '0529999999');
    press(w.send);
    await screen.findByText(w.sentTitle);
    expect(JSON.parse(String(calls[0][1]!.body))).toEqual({ fullName: 'Noga Example', birthDate: born(16), phone: '0501112222', parentPhone: '0529999999', website: '' });
    expect(document.body.textContent).not.toContain('0501112222');
  });
  it('a parent\'s number typed before the date was corrected to 18 and up is not sent', async () => {
    answer = () => json({ ok: true });
    show(<U21ContactForm />);
    fill(16); type(w.parentPhone, '0529999999'); type(w.birthDate, born(22));
    expect(screen.queryByLabelText(w.parentPhone)).toBeNull();
    press(w.send);
    await screen.findByText(w.sentTitle);
    expect(String(calls[0][1]!.body)).not.toContain('parentPhone');
  });
  it('under 16: said at once, with a way to write to the staff, and it cannot be sent', () => {
    show(<U21ContactForm />);
    fill(15);
    expect(screen.getByText(w.under16, { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: w.writeToStaff }).getAttribute('href')).toBe(`mailto:${he.legalPages.contactEmail}`);
    expect((screen.getByRole('button', { name: w.send }) as HTMLButtonElement).disabled).toBe(true);
  });
  it.each([
    ['no network answer', () => Promise.reject(new TypeError('x')), w.failure.no_answer], ['not saved', () => json({ code: 'not_saved' }, 500), w.failure.not_sent],
    ['not set up', () => json({ code: 'unavailable' }, 503), w.failure.not_sent], ['a gateway page', () => new Response('<html>', { status: 502 }), w.failure.no_answer],
    ['a 200 that is not ours', () => new Response('<html>'), w.failure.no_answer], ['closed', () => json({ code: 'feature_off' }, 404), w.failure.closed], ['too many', () => json({ code: 'too_many' }, 429), w.failure.too_many],
  ])('%s: said, and every word stays', async (_what, reply, words) => {
    answer = reply;
    show(<U21ContactForm />);
    fill(17); type(w.parentPhone, '0529999999');
    press(w.send);
    expect((await screen.findByText(words)).getAttribute('role')).toBe('alert');
    expect([box(w.fullName).value, box(w.birthDate).value, box(w.phone).value, box(w.parentPhone).value]).toEqual(['Noga Example', born(17), '0501112222', '0529999999']);
    expect(screen.queryByText(w.sentTitle)).toBeNull();
    answer = () => json({ ok: true });
    press(w.sendAgain);
    await screen.findByText(w.sentTitle);
  });
  it('two taps are one send; nothing is kept in the browser; all of it is out of recordings', async () => {
    let done = (_r: Response) => {};
    answer = () => new Promise<Response>((r) => { done = r; });
    show(<U21ContactForm />);
    fill(19);
    const form = document.querySelector('form')!;
    fireEvent.submit(form); fireEvent.submit(form);
    expect(calls).toHaveLength(1);
    for (const i of document.querySelectorAll('input')) expect(i.closest('.ph-no-capture')).toBeTruthy();
    expect(localStorage.length + sessionStorage.length).toBe(0);
    done(json({ ok: true }));
    await screen.findByText(w.sentTitle);
    expect(screen.getByText(w.sentTitle).closest('.ph-no-capture')).toBeTruthy();
  });
  it('in English every word is there', () => {
    show(<U21ContactForm />, 'en');
    expect(screen.getByText(en.u21Contact.title)).toBeTruthy();
    expect(document.body.textContent).not.toContain('u21Contact.');
  });
});

describe('the staff\'s list', () => {
  const item = { id: '00000000-0000-4000-8000-000000000001', fullName: 'Noga Example', phone: '0501112222', birthDate: '2010-03-04', age: 16, parentPhone: '0529999999', status: 'open', createdAt: '2026-12-28T10:00:00Z', statusAt: null };
  it('numbers to call, the marks and no approval', async () => {
    answer = () => json({ items: [item], more: false, canMark: true });
    show(<U21ContactRequests />);
    await screen.findByText('Noga Example');
    expect([...document.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['tel:0501112222', 'tel:0529999999']);
    expect(screen.getByText('Noga Example').closest('.ph-no-capture')).toBeTruthy();
    const row = screen.getByText('Noga Example').closest('li')!;
    expect([...row.querySelectorAll('button')].map((b) => b.textContent)).toEqual([s.mark.joined, s.mark.contacted, s.mark.not_relevant, s.erase]);
    answer = () => json({ item: { ...item, status: 'contacted' } });
    fireEvent.click(row.querySelectorAll('button')[1]!);
    await waitFor(() => expect(screen.queryByText('Noga Example')).toBeNull());
    expect(calls[1][0]).toBe(`/api/u21/contact/requests/${item.id}`);
    expect(calls[1][1]).toMatchObject({ method: 'PATCH', body: '{"status":"contacted"}' });
  });
  it('on the screen of everybody who waits: nothing when none waits or the list is closed to them', async () => {
    for (const a of [() => json({ items: [], more: false, canMark: true }), () => json({}, 403)]) {
      calls = []; answer = a;
      show(<U21ContactRequests embedded />);
      await waitFor(() => expect(calls).toHaveLength(1));
      await new Promise((r) => setTimeout(r, 10));
      expect(document.body.textContent).toBe('');
      cleanup();
    }
    answer = () => json({ items: [{ ...item, phone: null, birthDate: null, age: null }], more: false, canMark: true });
    show(<U21ContactRequests embedded />);
    await screen.findByText('UNDER 21 · 1');
    expect(screen.getByText(new RegExp(s.noBirthDate))).toBeTruthy();
  });
  it('erases only after a second yes; a failure keeps the row and says so', async () => {
    answer = () => json({ items: [item], more: false, canMark: true });
    show(<U21ContactRequests />);
    await screen.findByText('Noga Example');
    answer = () => json({ code: 'not_erased' }, 500);
    press(s.erase);
    expect(calls).toHaveLength(1);
    await screen.findByText(s.eraseTitle);
    const yes = screen.getAllByRole('button', { name: s.erase });
    fireEvent.click(yes[yes.length - 1]);
    await screen.findByText(s.eraseFailed);
    expect(calls[1][1]).toMatchObject({ method: 'DELETE' });
    expect(screen.getByText('Noga Example')).toBeTruthy();
  });
  it('a delete that worked: the row leaves the list, and nothing says that it failed', async () => {
    answer = () => json({ items: [item], more: false, canMark: true });
    show(<U21ContactRequests />);
    await screen.findByText('Noga Example');
    answer = () => json({ ok: true });
    press(s.erase);
    await screen.findByText(s.eraseTitle);
    const yes = screen.getAllByRole('button', { name: s.erase });
    fireEvent.click(yes[yes.length - 1]);
    await waitFor(() => expect(screen.queryByText('Noga Example')).toBeNull());
    expect(calls[1][0]).toBe(`/api/u21/contact/requests/${item.id}`);
    expect(calls[1][1]).toMatchObject({ method: 'DELETE' });
    expect(screen.queryByText(s.eraseFailed)).toBeNull();
  });
  it('after the switch is off: read and erase alone, and it says so', async () => {
    answer = () => json({ items: [item], more: false, canMark: false });
    show(<U21ContactRequests />);
    await screen.findByText('Noga Example');
    expect(screen.getByText(s.switchedOff)).toBeTruthy();
    expect([...screen.getByText('Noga Example').closest('li')!.querySelectorAll('button')].map((b) => b.textContent)).toEqual([s.erase]);
  });
  it.each([[403, s.phase.closed], [503, s.phase.not_set_up], [500, s.phase.failed]])('%i is said, never "none"', async (status, words) => {
    answer = () => json({}, status);
    show(<U21ContactRequests />);
    await screen.findByText(words);
    expect(screen.queryByText(s.empty)).toBeNull();
  });
});

describe('no analytics on the form and on the list', () => {
  it.each(['/u21', '/dashboard/u21-contact'])('%s: nothing is loaded, and what runs already sends nothing', async (path) => {
    const init = vi.fn();
    vi.resetModules();
    vi.doMock('posthog-js', () => ({ default: { init } }));
    vi.doMock('@/lib/view-as-person', () => ({ isViewingPerson: () => false }));
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'tok');
    const go = (pathname: string) => vi.stubGlobal('window', { location: { pathname } });
    const { loadPostHog } = await import('@/lib/analytics/posthog');
    go(path);
    expect(await loadPostHog()).toBeNull();
    go('/register');
    await loadPostHog();
    const send = (init.mock.calls[0][1] as { before_send: (e: object) => object | null }).before_send;
    expect(send({ event: 'x' })).not.toBeNull();
    go(path);
    expect(send({ event: 'x' })).toBeNull();
    vi.unstubAllEnvs();
  });
});

describe('/u21', () => {
  const at = async (on: string[]) => {
    server.on = on;
    show(await U21Page());
    await new Promise((r) => setTimeout(r, 10));
    return document.body.textContent ?? '';
  };
  it.each([[[]], [['youth_u21']]])('%j: closed, with no field and no promise of a form', async (on) => {
    const text = await at(on);
    expect(text).toContain(w.notOpen);
    expect(document.querySelectorAll('input, textarea, select, button, form, a')).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
  it('u21_contact_only alone was not read: closed, though u21_entry is on', async () => {
    server.unread = 'u21_contact_only';
    expect(await at(['u21_entry'])).toContain(w.notOpen);
    server.unread = '';
  });
  it('the switches were not read: closed', async () => {
    server.broken = true;
    expect(await at(['u21_contact_only', 'u21_entry'])).toContain(w.notOpen);
    server.broken = false;
  });
  it.each([[['u21_contact_only']], [['u21_contact_only', 'u21_entry']]])('%j: the short form alone, with no email, no health question and no test note', async (on) => {
    const text = await at(on);
    expect(screen.getByTestId('u21-contact')).toBeTruthy();
    expect(screen.queryByTestId('u21-test-preview-notice')).toBeNull();
    expect([...document.querySelectorAll('input')].map((i) => i.id || i.name)).toEqual(['u21-fullName', 'u21-birthDate', 'u21-phone', 'website']);
    for (const word of ['מייל', 'רפואי', 'כאב', 'אפוטרופוס', 'חתימה', 'נוער']) expect(text).not.toContain(word);
  });
  it('u21_entry alone: the long form as it was, with its note', async () => {
    expect(await at(['u21_entry'])).toContain('בחירת מסלול');
    expect(screen.getByTestId('u21-test-preview-notice')).toBeTruthy();
    expect(screen.queryByTestId('u21-contact')).toBeNull();
  });
});
