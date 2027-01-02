// @vitest-environment happy-dom
// Three pushes opened a page the website did not have: a coach's answer to a pain report, "how is it now?", and a shared workout.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const api = vi.hoisted(() => ({ boxes: {} as Record<string, unknown>, share: null as string | null }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()), apiHeaders: async () => ({}),
  useApi: (key: string) => ({ data: api.boxes[key], error: undefined, mutate: vi.fn(async () => {}) }),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(api.share ? { share: api.share } : {}), useRouter: () => ({}), usePathname: () => '/' }));
import { OwnPainReport } from '@/components/pain/OwnPainReport';
import SharesPage from '@/app/(app)/dashboard/shares/page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let box: HTMLElement; let root: Root;
const calls: Array<{ url: string; body: unknown }> = [];
const serve = (body: unknown, status = 200) => vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
  if (init?.method === 'POST') calls.push({ url, body: JSON.parse(String(init.body)) });
  return new Response(JSON.stringify(body), { status });
}));
const show = async (el: React.ReactElement) => { await act(async () => { root.render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>); }); };
const button = (text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === text);
beforeEach(() => { calls.length = 0; api.boxes = {}; api.share = null; box = document.body.appendChild(document.createElement('div')); root = createRoot(box); localStorage.setItem('athlete_id', 'me'); });
afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); vi.unstubAllGlobals(); });

const report = { id: 'r1', athleteId: 'me', area: 'knee', areaLabel: 'ברך', severity: 4, note: null, status: 'open', createdAt: '2026-12-30T08:00:00Z', checkins: [], messages: [{ id: 'm', body: 'לנוח יומיים', createdAt: '2026-12-30T10:00:00Z', fromStaff: true, senderName: 'דנה' }] };

it('shows the coach\'s answer, and saves how it is now', async () => {
  serve({ report });
  await show(<OwnPainReport id="r1" askFirst />);
  expect(box.textContent).toContain('לנוח יומיים');
  await act(async () => { button('יותר טוב')!.click(); });
  expect(calls).toEqual([{ url: '/api/pain-reports/r1/checkin', body: { trend: 'better' } }]);
  expect(box.textContent).toContain('נשמר');
});
it('asks nothing of a reader who did not write the report', async () => {
  serve({ report: { ...report, athleteId: 'else' } });
  await show(<OwnPainReport id="r1" askFirst />);
  expect(button('יותר טוב')).toBeUndefined();
});
it('a refused report says so and shows nothing of it', async () => {
  serve({ error: 'forbidden' }, 403);
  await show(<OwnPainReport id="r1" />);
  expect(box.textContent).toContain('הדיווח הזה לא זמין');
});

const share = (x: object) => ({ id: 's1', from: { id: 'a', name: 'נועה', avatarUrl: null }, toAthleteId: 'me', groupId: null, planDay: { weekStart: '2999-01-06', day: 2 }, activityId: null, message: null, status: 'sent', myStatus: null, counts: null, createdAt: '2026-12-30T08:00:00Z', workout: { title: 'אינטרוולים', sub: '12 ק״מ' }, ...x });
it('the opened share counts as seen and can be joined', async () => {
  serve({}); api.share = 's1';
  api.boxes = { '/api/workout-shares?box=incoming': { shares: [share({}), share({ id: 's2' })] }, '/api/workout-shares?box=outgoing': { shares: [] } };
  await show(<SharesPage />);
  expect(calls).toEqual([{ url: '/api/workout-shares/s1/respond', body: { action: 'seen' } }]);
  await act(async () => { button('להצטרף')!.click(); });
  expect(calls[1]).toEqual({ url: '/api/workout-shares/s1/respond', body: { action: 'join' } });
});
it('a passed day cannot be joined, and an answer to my share opens on my side', async () => {
  serve({});
  api.boxes = { '/api/workout-shares?box=incoming': { shares: [share({ planDay: { weekStart: '2020-01-05', day: 2 } })] }, '/api/workout-shares?box=outgoing': { shares: [share({ id: 's9', counts: { seen: 0, joined: 3, declined: 1 } })] } };
  await show(<SharesPage />);
  expect(button('להצטרף')).toBeUndefined();
  api.share = 's9';
  await show(<SharesPage key="again" />);
  expect(box.textContent).toContain('3 מצטרפים');
  expect(calls).toEqual([]);
});
