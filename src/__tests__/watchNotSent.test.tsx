// @vitest-environment happy-dom
// A runner let in after the club's send: nothing was sent to them, so nobody "refused" it. The runner
// reads "not sent yet", and the coach's "who received" lists them. Synthetic people, in memory.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { FakeGarminClient, NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const h = vi.hoisted(() => ({ answer: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: () => ({ data: h.answer }) }));

const { missingForAthletes } = await import('@/lib/watch/missing');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { WeekWatchCard } = await import('@/components/feed/WeekWatchCard');
const { PlanWatchTrack } = await import('@/components/plans/PlanWatchTrack');

const missing = async (id: string) => (await missingForAthletes([w.tables.athletes.find((a) => a.id === id)! as never], WEEK, dateOf(3), w.client as never)).get(id)!;
const show = (locale: 'he' | 'en', node: React.ReactNode) => render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
/** The club's week, which only "old" has. */
const sent = () => { const id = w.plan(null, [4], 'מועדון'); w.runner('old'); w.delivery('old', id, 4); return id; };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); });
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('the runner', () => {
  it('nothing was sent: "not sent", which they cannot fix by themselves', async () => {
    sent(); w.runner('new');
    expect(await missing('new')).toMatchObject({ missing: [dateOf(4)], reason: 'not_sent', fixable: false });
  });

  it('a send that failed, or did not finish, is still a failure', async () => {
    const id = sent();
    w.runner('f'); w.delivery('f', id, 0, { status: 'failed', garmin_workout_id: null, error_message: '429' });
    w.runner('p'); w.delivery('p', id, 4, { status: 'pending' });
    for (const who of ['f', 'p']) expect(await missing(who)).toMatchObject({ reason: 'failed', fixable: false });
  });

  it('no Garmin is still "not connected"', async () => {
    sent(); w.runner('n', { garmin_auth: null });
    expect(await missing('n')).toMatchObject({ reason: 'disconnected', fixable: true });
  });

  it.each([['he', 'עוד לא נשלח לשעון', 'גרמין לא קיבל'], ['en', 'Not sent to your watch yet', 'Garmin did not receive']] as const)('the card says so (%s)', (locale, yes, no) => {
    h.answer = { garminConnected: true, weekStartDate: WEEK, onWatch: [], missing: { expected: [dateOf(4)], missing: [dateOf(4)], reason: 'not_sent', fixable: false } };
    const text = show(locale, <WeekWatchCard />).container.textContent ?? '';
    expect(text).toContain(yes);
    expect(text).not.toContain(no);
  });
});

describe('the coach', () => {
  it('"not sent yet": connected, in a pack, let in, and with no row of this week', async () => {
    const id = sent();
    w.runner('new');
    w.runner('tried'); w.delivery('tried', id, 0, { status: 'failed', garmin_workout_id: null });
    w.runner('waits', { approved: false });
    w.runner('academy', { is_academy: true, group_id: null });
    w.runner('youth', { is_youth: true });
    w.runner('unplaced', { group_id: null });
    w.runner('nowatch', { garmin_auth: null });
    const s = await planWatchStatus(id, WEEK);
    expect(s.notSent).toEqual([{ athleteId: 'new', name: 'new', pack: 0 }]);
    expect(s.runners.map((r) => r.athleteId).sort()).toEqual(['old', 'tried']);
  });

  it("one runner's own week has nobody waiting for it", async () => {
    sent(); w.runner('new');
    expect((await planWatchStatus(w.plan('old', [4], 'אישי'), WEEK)).notSent).toEqual([]);
  });

  it.each(['weekly_plans', 'workout_deliveries', 'athletes', 'groups'])('a failed read of %s is an error, not "nobody" and not "everybody"', async (table) => {
    const id = sent(); w.runner('new');
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => from(t === table ? 'not_readable' : t)) as never;
    await expect(planWatchStatus(id, WEEK)).rejects.toBeTruthy();
  });

  it('they are in the total and named, and the one button sends to them too', () => {
    const onRetry = vi.fn();
    const runner = { name: 'Old', pack: 0 as const, days: Array(7).fill('ok'), error: null, ok: 7, total: 7, at: null };
    const data = {
      planDays: [4], delivered: true, given: true, noWatch: [], notSent: [{ athleteId: 'new', name: 'New', pack: 0 as const }],
      runners: [{ ...runner, athleteId: 'old', state: 'ok' as const }, { ...runner, athleteId: 'bad', state: 'failed' as const }],
    };
    const { container } = show('en', <PlanWatchTrack data={data} pushing={false} busy={false} onRetry={onRetry} />);
    expect(container.textContent).toContain('Full week for 1 of 3');
    expect(container.textContent).toContain('Not sent to them yet: New');
    expect(onRetry).not.toHaveBeenCalled();
    fireEvent.click([...container.querySelectorAll('button')].at(-1)!);
    expect(onRetry).toHaveBeenCalledWith(['bad', 'new']);
  });
});
