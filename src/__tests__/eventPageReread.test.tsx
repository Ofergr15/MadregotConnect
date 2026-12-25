// @vitest-environment happy-dom
// R128-01 follow-up: the event page itself, with its real reads. A read that fails after a save must not take the page, and
// the text in the form over it, away. Synthetic data.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ calls: [] as string[], answer: (_m: string, _u: string): Response | null => null }));
const ask = async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? 'GET';
  h.calls.push(`${method} ${url}`);
  const res = h.answer(method, url);
  if (!res) throw new TypeError('offline');
  return res;
};
vi.mock('@/lib/auth/authed-fetch', () => ({ authedFetch: (u: string, i?: RequestInit) => ask(u, i) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({ Authorization: 'Bearer t' }), invalidateBearerToken: () => {} }));
vi.mock('@/lib/sentry/report-client-fetch', () => ({ reportClientFetchError: () => {} }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'e1' }), useRouter: () => ({ back: () => {}, replace: () => {} }), usePathname: () => '/' }));
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<object>()),
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) => (open ? <div><h2>{title}</h2>{children}</div> : null),
}));
import EventDetailPage from '@/app/(app)/dashboard/calendar/[id]/page';

const p = he.calendar.publishEvent, d = he.eventDetail;
const live = { id: 'e1', kind: 'lecture', name: 'Talk', date: '2027-01-10', location: 'Club', description: null, capacity: 20, distances: [], status: 'published', has_pending: true };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const text = () => document.body.textContent ?? '';
const press = async (what: string) => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.trim() === what || x.getAttribute('aria-label') === what);
  fireEvent.click(b!); await flush();
};
const name = () => document.querySelector<HTMLInputElement>(`input[aria-label="${he.calendar.addEvent.namePlaceholder}"]`);
const count = (call: string) => h.calls.filter((c) => c === call).length;

let page: () => Response | null, form: () => Response | null, save: () => Response | null, publish: () => Response | null;
const show = async () => {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><EventDetailPage /></NextIntlClientProvider>
    </SWRConfig>,
  );
  await flush();
};
beforeEach(() => {
  h.calls = [];
  localStorage.setItem('coach_email', 'staff@example.test');
  vi.stubGlobal('fetch', ask);
  page = () => json({ event: live }); form = () => json({ event: { ...live, date: '2027-01-17' } });
  save = () => json({ event: {}, pending: true }); publish = () => json({ event: {} });
  h.answer = (m, u) => {
    if (u.endsWith('/registrations')) return json({ participants: [], registeredCount: 0, waitlistCount: 0, capacity: 20 });
    if (u.includes('/race-live/')) return json({ button: null });
    return m === 'PATCH' ? save() : m === 'POST' ? publish() : u.includes('pending=1') ? form() : page();
  };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe('a read that fails while the event is on screen', () => {
  it('after a save with no answer: the form stays, with what was typed', async () => {
    await show(); await press(d.edit);
    fireEvent.change(name()!, { target: { value: 'Talk 2' } });
    save = () => null; page = () => json({ error: 'x' }, 500);
    await press(he.calendar.editEvent.save);
    expect(count('GET /api/events/e1')).toBe(2);
    expect(name()?.value).toBe('Talk 2');
    expect(text()).toContain(p.saveUnknown);
    expect(text()).not.toContain(d.notFound);
  });
  it('after a publish with no answer: the step stays and says so', async () => {
    await show(); await press(d.pendingUpdate);
    publish = () => null; page = () => null;
    await press(p.now);
    expect(text()).toContain(p.unknown);
    expect(text()).not.toContain(d.notFound);
  });
  it('an event that is gone by then is not found', async () => {
    await show(); await press(d.pendingUpdate);
    page = () => json({ error: 'Event not found' }, 404);
    await press(p.now);
    expect(text()).toContain(d.notFound);
  });
});

describe('no event yet', () => {
  it('404: not found', async () => {
    page = () => json({ error: 'Event not found' }, 404);
    await show();
    expect(text()).toContain(d.notFound);
  });
  it('any other failure says that it did not load, and reads again on a press', async () => {
    page = () => json({ error: 'x' }, 500);
    await show();
    expect(text()).toContain(d.loadFailed);
    expect(text()).not.toContain(d.notFound);
    page = () => json({ event: live });
    await press(d.retry);
    expect(text()).toContain('Talk');
  });
});

it('publishing reads the registrations again: places may have been filled', async () => {
  await show(); await press(d.pendingUpdate);
  const before = count('GET /api/events/e1/registrations');
  await press(p.now);
  expect(count('GET /api/events/e1/registrations')).toBe(before + 1);
});

it('a change waits and the form is answered without it: not read, no form; published meanwhile: the next try opens', async () => {
  await show();
  form = () => json({ event: { ...live, has_pending: undefined } }); page = form;
  await press(d.edit);
  expect(text()).toContain(p.loadFailed);
  expect(name()).toBeNull();
  await press(p.retry);
  expect(name()?.value).toBe('Talk');
});
