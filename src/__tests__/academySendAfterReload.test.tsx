// @vitest-environment happy-dom
/**
 * The website's week board: a week with a workout from the book, for a trainee with no pace offset, sent, and sent once more after
 * the board read the saved week again (by itself after the send, or a reloaded page). The real board, the real routes and the real
 * watch sender, on a Garmin account and a database in memory. Synthetic people only; nothing leaves here.
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { FakeGarminClient, NOW, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

const h = vi.hoisted(() => ({ said: [] as string[], calls: [] as string[], months: [] as string[] }));
let stuck = false;
let calendar: 'reads' | 'down' = 'reads';
let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient {
    async createWorkout(o: { workoutName: string }) { h.calls.push(`+ ${o.workoutName}`); return super.createWorkout(o); }
    async deleteWorkout(id: string) { h.calls.push('-'); if (stuck) throw new Error('ERROR: (500), x, {}'); return super.deleteWorkout(id); }
    async workoutsInMonthOf(date: string) { h.months.push(date.slice(0, 7)); if (calendar === 'down') throw new Error('ERROR: (500), x, {}'); return super.workoutsInMonthOf(date); }
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: { kind: string }) => { h.said.push(o.kind); return {}; }, notifyAthletes: async () => [] }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }), readAcademySettings: async () => ({ paceAlerts: true }) }));
vi.mock('@/lib/academy/pairing-server', async (o) => ({ ...(await o<object>()), academyTraineesNotYours: async () => [] }));
vi.mock('@/lib/auth-session', async (o) => ({ ...(await o<object>()), requireSession: async () => ({ ok: true, user: { isStaff: true, isSuperUser: true, name: 'coach', athleteId: 'coach' } }) }));
vi.mock('@/lib/plans/cache', async (o) => ({ ...(await o<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/plans/match-at-publish', async (o) => ({ ...(await o<object>()), matchAtPublish: () => {} }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class {} }));
vi.mock('next/server', async (o) => ({ ...(await o<object>()), after: () => {} }));
vi.mock('@/lib/watch/schema', async (o) => ({ ...(await o<object>()), hasWatchSchema: async () => false }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => false, announceReadOnly: () => {} }));

const plans = await import('@/app/api/plans/route');
const watchSend = await import('@/app/api/garmin/push-workouts/route');
const { AcademyPlanComposer } = await import('@/components/AcademyPlanComposer');

const BOOK = {
  id: 'e1', scope: 'mine', ownerId: 'coach', ownerName: null, name: 'Book tempo', kind: 'tempo', notes: null, useCount: 0, lastUsedAt: null, createdAt: '2026-12-01',
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'pace', targetZone: 'threshold', intensity: { fastPct: 100, slowPct: 104 } }],
};
const m = he.academyPlanComposer;
const errors: string[] = [];
let waiting = 0; // requests with no answer yet

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  Object.assign(h, { said: [], calls: [], months: [] }); errors.length = 0; stuck = false; calendar = 'reads';
  w = watchWorld({ schema: { athletes: ['notification_prefs', 'is_test_account', 'academy_track'] } });
  w.runner('a', { name: 'Noa Levi', is_academy: true, academy_coach_id: 'coach' });
  vi.stubGlobal('fetch', async (url: string, init: { method?: string; body?: string } = {}) => {
    const req = () => new Request(`http://x${url}`, { method: init.method ?? 'GET', body: init.body }) as never;
    const real = url === '/api/garmin/push-workouts' ? watchSend.POST : url.startsWith('/api/plans') ? plans[(init.method ?? 'GET') as 'GET' | 'POST' | 'PUT'] : null;
    if (real) {
      waiting += 1;
      const r = await (real as (q: never) => Promise<Response>)(req()).finally(() => { waiting -= 1; });
      if (!r.ok) errors.push(`${init.method} ${url} ${r.status} ${await r.clone().text()}`);
      return r;
    }
    if (url.startsWith('/api/academy/paces-in-force')) return Response.json({ paces: { a: { thresholdSec: 270, adjust: {} } } });
    if (url === '/api/academy/library' && !init.method) return Response.json({ entries: [BOOK], viewer: { athleteId: 'coach', isManager: true } });
    return Response.json({});
  });
});
afterEach(async () => { await idle(); cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await new Promise((r) => setTimeout(r, 0)); });
/** The board has finished: no request is open, twice in a row, and its own send button can be pressed. A closed sheet stays in this page, and could be. */
const idle = async () => { for (let quiet = 0; quiet < 2;) { await settle(); quiet = waiting || document.querySelector('.animate-spin') ? 0 : quiet + 1; } };
const buttons = (text: string, at: ParentNode = document) => [...at.querySelectorAll('button')].filter((b) => b.textContent?.includes(text) && !b.disabled);
const press = async (text: string, n = 0, at?: ParentNode) => { await waitFor(() => expect(buttons(text, at).length).toBeGreaterThan(n)); fireEvent.click(buttons(text, at)[n]); await settle(); };
const open = async () => {
  cleanup();
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyPlanComposer athletes={[{ id: 'a', name: 'Noa Levi', hasGarmin: true, band: null, paceOffsetSec: null }]} initialAthleteId="a" /></NextIntlClientProvider>);
  await settle();
};
const send = async () => {
  await idle();
  h.calls.length = 0; h.said.length = 0; h.months.length = 0;
  const words = [...document.querySelectorAll('button')].map((b) => b.textContent ?? '').filter((x) => /שלח|לשלוח|שליחה/.test(x));
  await press(words[words.length - 1]);
  const dialog = [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].at(-1);
  if (dialog && buttons(words[words.length - 1], dialog).length) await press(words[words.length - 1], 0, dialog);
  await idle();
  return { calls: [...h.calls], said: [...h.said], account: onAccount(), targets: [...garmin.account.values()].map((x) => x.target) };
};
const fromBook = async () => { await open(); await press(m.choose, 4); await press(m.sourceBook); await press(BOOK.name); };

const DAY = `${dateOf(4)} ${BOOK.name}`;
const alarmsOn = () => w.tables.feature_enablements.push(...['native_pace_alerts_pref', 'own_choice:watch_pace_alerts'].map((feature) => ({ feature, scope_type: 'athlete', scope_id: 'a', enabled: true })));
const said = () => document.body.textContent ?? '';

it.each([[false, 'no.target'], [true, 'pace.zone']] as const)('sent again from the week the board read back: nothing goes, nothing is said, and the coach reads that it was sent; pace alarms %s', async (alarms, target) => {
  if (alarms) alarmsOn();
  await fromBook();
  expect(await send()).toEqual({ calls: [`+ ${BOOK.name}`], said: ['plan_pushed'], account: [DAY], targets: [target] });
  expect(said()).not.toContain(m.alreadySent);
  for (const _ of [1, 2]) {
    expect(await send()).toEqual({ calls: [], said: [], account: [DAY], targets: [target] });
    expect(said()).toContain(m.alreadySent);
  }
  expect(w.tables.weekly_plans[0].status).toBe('pushed');
  expect(errors).toEqual([]);
});

it('Garmin would not delete the first copy: there are not two of it on the watch', async () => {
  await fromBook();
  await send();
  stuck = true;
  await send();
  expect(onAccount()).toEqual([DAY]);
});

it('another day is added: only that one goes', async () => {
  await fromBook();
  await send();
  await press(m.choose, 4); await press(m.sourceBook); await press(BOOK.name);
  expect(await send()).toMatchObject({ calls: [`+ ${BOOK.name}`], said: ['plan_pushed'], account: [DAY, expect.stringContaining(BOOK.name)] });
  expect(said()).not.toContain(m.alreadySent);
});

it('gone from the watch meanwhile: it is sent', async () => {
  await fromBook();
  await send();
  garmin.account.clear();
  expect(await send()).toMatchObject({ account: [DAY], said: ['plan_pushed'] });
});

it('taken off the calendar alone, still in the library: it is sent, one copy in the place of the other', async () => {
  await fromBook();
  await send();
  for (const x of garmin.account.values()) x.date = '';
  expect(await send()).toEqual({ calls: ['-', `+ ${BOOK.name}`], said: ['plan_pushed'], account: [DAY], targets: ['no.target'] });
  expect(said()).not.toContain(m.alreadySent);
});

it.each(['reads', 'down'] as const)('the calendar is asked once in a send, however many days; not read = they are sent, as always (%s)', async (state) => {
  await fromBook();
  await press(m.choose, 4); await press(m.sourceBook); await press(BOOK.name);
  await send();
  expect(onAccount()).toHaveLength(2);
  calendar = state;
  const again = await send();
  expect(again.calls.filter((c) => c.startsWith('+'))).toHaveLength(state === 'down' ? 2 : 0);
  expect(h.months).toEqual(['2026-12']);
  expect(onAccount()).toHaveLength(2);
});

it('on purpose: the page is loaded again and it is sent, one copy in the place of the other', async () => {
  await fromBook();
  await send();
  await open();
  expect(await send()).toEqual({ calls: ['-', `+ ${BOOK.name}`], said: ['plan_pushed'], account: [DAY], targets: ['no.target'] });
});
