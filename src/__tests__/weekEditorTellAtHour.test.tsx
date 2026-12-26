// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** Item 153 on the website: with `saturday_plan_push` on, a publish with nothing chosen tells the runners at the round hour, and
 *  the page says when. Off or not read: today's request and page. Synthetic data. */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('week=2026-12-20') }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');
const { resetFeatureCache } = await import('@/lib/features/use-feature');

const w = he.webAdmin.week;
let features: Response | null;
let answer: object;
let published: object | null;
/** The publish requests, without `publishedId`: which week was seen is weekEditorDraftVersion's. */
let sent: unknown[];
let asked: string[];
/** The hour the server says is over, for a scheduled publish. */
let passed: string | null;
beforeEach(() => {
  resetFeatureCache(); sent = []; asked = []; answer = {}; published = null; passed = null;
  features = Response.json({ features: { saturday_plan_push: true } });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T15:20:00Z') }); // 17:20 in Israel
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/features/me') return features ?? new Response('', { status: 500 });
    if (url.includes('/publish')) { const b = JSON.parse(String(init?.body)) as { mode: string; publishedId?: string }; delete b.publishedId; sent.push(b); if (passed && b.mode === 'scheduled') return Response.json({ code: 'schedule_passed', error: 'x', publishAt: passed }, { status: 409 }); return Response.json({ published: true, ...answer }); }
    return Response.json({ week: '2026-12-20', published, draft: { id: 'v', version: 1, state: 'draft', publish_at: null, body: { workouts: [] } }, push: null, audience: { runners: 12, garmin: 7, academy: 3 } });
  }));
  window.confirm = (text?: string) => { asked.push(String(text)); return true; };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const open = async (on = true) => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><WeekEditor /></NextIntlClientProvider>);
  await screen.findByRole('button', { name: w.publishNow });
  if (on) await screen.findByRole('checkbox');
  else { await new Promise((r) => setTimeout(r, 30)); expect(screen.queryByRole('checkbox')).toBeNull(); }
};
const publish = async (name = w.publishNow) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await waitFor(() => expect(sent).toHaveLength(1));
  return (await screen.findByRole('status')).textContent;
};

describe('the switch is on', () => {
  it('nothing chosen: up now, told at the round hour, and the page says when', async () => {
    answer = { announceAt: '2026-12-17T16:00:00.000Z' };
    await open();
    expect(screen.getByText(w.tellHourHint)).toBeTruthy();
    expect(await publish()).toBe('השבוע פורסם. ההודעה תצא ב־18:00.');
    expect(sent).toEqual([{ mode: 'now', announce: 'hour' }]);
    expect(asked[0]).toContain('וההודעה לרצים תצא בשעה העגולה הבאה');
  });
  it('at night: tomorrow, by name', async () => {
    answer = { announceAt: '2026-12-18T05:00:00.000Z' };
    await open();
    expect(await publish()).toBe('השבוע פורסם. ההודעה תצא מחר ב־07:00.');
  });
  it('"right away" chosen: today\'s request; some not told is said', async () => {
    answer = { announceAt: null, notTold: true };
    await open();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.queryByText(w.tellHourHint)).toBeNull();
    expect(await publish()).toBe(w.publishedNotTold);
    expect(sent).toEqual([{ mode: 'now' }]);
    expect(asked[0]).toContain('תישלח התראה ואימונים לשעונים');
  });
  it('a week that is out already: no choice and no promise of an hour before; after it, what the answer says', async () => {
    published = { id: 'p', version: 1, state: 'published', publish_at: null, body: { workouts: [] } };
    answer = { announceAt: null };
    await open(false);
    expect(await publish()).toBe(w.publishedOk);
    expect(sent).toEqual([{ mode: 'now', announce: 'hour' }]); // a first message that still waits keeps its hour
    expect(asked[0]).not.toContain('בשעה העגולה');
  });
  it('a scheduled publish is as today', async () => {
    answer = { scheduled: true, publishAt: '2026-12-19T16:00:00.000Z' };
    await open();
    expect(await publish(w.publishScheduled)).toContain('מתוזמן לפרסום');
    expect(sent).toEqual([{ mode: 'scheduled', now: false }]);
    expect(asked).toEqual([]);
  });
  it.each([true, false])('the usual hour is over: it says so and asks, and only a yes (%s) publishes', async (yes) => {
    passed = '2026-12-16T18:00:00.000Z';
    window.confirm = (text?: string) => { asked.push(String(text)); return yes; };
    await open();
    fireEvent.click(screen.getByRole('button', { name: w.publishScheduled }));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toContain('כבר עבר');
    expect(asked[0]).toContain('לפרסם את השבוע?');
    const said = (await screen.findByRole('status')).textContent;
    expect(sent).toEqual([{ mode: 'scheduled', now: false }, ...(yes ? [{ mode: 'now', announce: 'hour' }] : [])]);
    if (yes) expect(said).toBe(w.publishedOk); else expect(said).toContain('לא פורסם');
  });
});

it.each([['off', () => Response.json({ features: { saturday_plan_push: false } })], ['not read', () => null]])('the switch is %s: today\'s request and page', async (_n, me) => {
  features = me();
  await open(false);
  expect(await publish()).toBe(w.publishedOk);
  expect(sent).toEqual([{ mode: 'now' }]);
  expect(asked[0]).toContain('תישלח התראה ואימונים לשעונים');
});
