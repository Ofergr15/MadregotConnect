// @vitest-environment happy-dom
// The coach's list of who comes to the next practice: a list that was not read is said, with a way to try again. It was
// "0 coming" and "nobody registered yet", and one failed refresh emptied a good list. Made-up names only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
import { AttendanceRoster } from '@/components/AttendanceRoster';

let asked: Array<{ day: string | null; answer: (r: Response | Error) => void }>;
const sw = new EventTarget();
const failed = he.loadError.title, none = he.attendance.noRsvp, going = he.attendance.goingCount;
const list = (...names: string[]) => new Response(JSON.stringify({ attendance: names.map((name) => ({ athleteId: name, attending: true, groupLabel: '1', name, avatarUrl: null })) }));
const view = (day: number) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AttendanceRoster weekStart="2026-12-20" day={day} /></NextIntlClientProvider>;
const open = async (day = 2) => { const p = render(view(day)); await act(async () => {}); return p; };
const answer = (i: number, r: Response | Error) => act(async () => { asked[i].answer(r); });
beforeEach(() => {
  asked = [];
  Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
  vi.stubGlobal('fetch', vi.fn((url: string) => new Promise<Response>((ok, no) => {
    asked.push({ day: new URL(url, 'http://x').searchParams.get('day'), answer: (r) => (r instanceof Error ? no(r) : ok(r)) });
  })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each<[string, () => Response | Error]>([
  ['the server failed', () => new Response('{}', { status: 500 })],
  ['no connection', () => new TypeError('Failed to fetch')],
  ['an answer without its list', () => new Response('{}')],
])('%s: said, no count, and trying again shows who comes', async (_, bad) => {
  const p = await open();
  await answer(0, bad());
  expect(p.getByText(failed)).toBeTruthy();
  expect([p.queryByText(none), p.container.textContent?.includes(`0 ${going}`)]).toEqual([null, false]);
  fireEvent.click(p.getByText(he.loadError.retry));
  await act(async () => {});
  await answer(1, list('Noga'));
  expect(p.getByText('Noga')).toBeTruthy();
  expect(p.queryByText(failed)).toBeNull();
});
it('nobody registered, as before', async () => {
  const p = await open();
  await answer(0, list());
  expect(p.getByText(none)).toBeTruthy();
  expect(p.queryByText(failed)).toBeNull();
});
it('a refresh that failed keeps the list and says so', async () => {
  const p = await open();
  await answer(0, list('Noga'));
  await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { source: 'madregot-sw', type: 'rsvp', ok: true, weekStart: '2026-12-20', day: 2 } })); });
  await answer(1, new Response('{}', { status: 500 }));
  expect(p.getByText('Noga')).toBeTruthy();
  expect(p.getByText(he.loadError.partial)).toBeTruthy();
});
it('another practice: its own list only, and a late answer for the one before changes nothing', async () => {
  const p = await open(2);
  p.rerender(view(5));
  await act(async () => {});
  await answer(asked.findIndex((a) => a.day === '5'), list('Shira'));
  await answer(0, list('Noga'));
  expect(p.getByText('Shira')).toBeTruthy();
  expect(p.queryByText('Noga')).toBeNull();
});
