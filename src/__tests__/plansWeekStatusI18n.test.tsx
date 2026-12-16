// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ result: {} as object }));
vi.mock('@/lib/api', () => ({ useApi: () => api.result, apiHeaders: async () => ({}) }));

import { PlansWeekStatus, PlansWeekStatusView, ResendButton } from '@/components/academy/PlansWeekStatus';
import type { DispatchRosterEntry } from '@/lib/academy/week-status';

type Locale = 'he' | 'en';
const show = (locale: Locale, ui: ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      {ui}
    </NextIntlClientProvider>,
  ).container;

const entry = (athleteId: string, planWorkouts: number | null): DispatchRosterEntry =>
  ({ athleteId, name: `Runner ${athleteId}`, hasGarmin: true, connection: 'ok', planWorkouts }) as unknown as DispatchRosterEntry;

const view = (locale: Locale, roster: DispatchRosterEntry[]) =>
  show(locale, <PlansWeekStatusView roster={roster} report={null} weekStart="2026-12-13" onBuild={() => {}} />);

const answer = (ok: boolean, body: object) =>
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok, json: async () => body })));

describe('PlansWeekStatus copy', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const out = view('he', [entry('a', 0), entry('b', 3)]).innerHTML;
    expect(out).toContain('>השבוע של האקדמיה</h3>');
    expect(out).toContain('<bdi dir="ltr">2</bdi> מתאמנים</span>');
    for (const s of ['תוכנית נשלחה והגיעה לשעון', 'נשלחה, לא הגיעה לשעון', 'עוד אין תוכנית', 'לבנות', 'לשלוח שוב']) {
      expect(out).toContain(`>${s}</`);
    }
    cleanup();
    expect(view('he', [entry('a', 0)]).innerHTML).toContain('>מתאמן אחד</span>');
  });

  it('reads in English', () => {
    const out = view('en', [entry('a', 0), entry('b', 3)]).innerHTML;
    expect(out).toContain('<bdi dir="ltr">2</bdi> trainees</span>');
    for (const s of ['Plan sent and on the watch', 'Sent, not on the watch', 'No plan yet', 'Build', 'Send again']) {
      expect(out).toContain(`>${s}</`);
    }
    cleanup();
    expect(view('en', [entry('a', 0)]).innerHTML).toContain('>1 trainee</span>');
  });

  it.each([
    ['he', 'לכולם יש תוכנית, והיא הגיעה לשעון.', 'לא הצלחנו לטעון את מצב השבוע'],
    ['en', 'Everyone has a plan, and it reached their watch.', "We couldn't load this week's status"],
  ] as const)('says everyone is set, and that the load failed (%s)', (locale, allSet, failed) => {
    const ui = <PlansWeekStatus weekStart="2026-12-13" onBuild={() => {}} members={[]} />;
    // An unreadable plan count with nothing pushed sits in no tile, so nobody needs anything.
    api.result = { data: { rows: [], roster: [entry('a', null)] } };
    expect(show(locale, ui).textContent).toContain(allSet);
    cleanup();
    api.result = { error: new Error('x') };
    expect(show(locale, ui).textContent).toBe(failed);
  });

  it.each([
    ['he', 'שולח…', 'נשלח', 'Garmin עדיין לא מחובר · שוב'],
    ['en', 'Sending…', 'Sent', 'Garmin is still not connected · Retry'],
  ] as const)('the resend button says each of its states (%s)', async (locale, sending, sent, reconnect) => {
    const ui = <ResendButton athleteId="a" weekStart="2026-12-13" />;
    answer(true, {});
    const ok = show(locale, ui);
    fireEvent.click(ok.querySelector('button')!);
    expect(ok.textContent).toBe(sending);
    await waitFor(() => expect(ok.textContent).toBe(sent));
    cleanup();
    answer(false, { blame: 'reconnect' });
    const bad = show(locale, ui);
    fireEvent.click(bad.querySelector('button')!);
    await waitFor(() => expect(bad.textContent).toBe(reconnect));
  });
});
