// @vitest-environment happy-dom
// The week composer on the web: when what was said on the intake call could not be read, the coach is told so by name and
// can ask again. It said nothing, which reads as "no limitation". It never blocks the week.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => false, announceReadOnly: () => {} }));
import { AcademyPlanComposer } from '@/components/AcademyPlanComposer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const UNKNOWN = 'לא ידוע אם יש מגבלה: Noa Levi. הנתונים משיחת האפיון לא נטענו.';
const said = { goalType: null, availableDays: [], daysPerWeek: null, weeklyKm: null, limitation: 'ברך', targetRaceDate: null, weeksToRace: null, prPaceSec: null, ready: true, missing: [] };
let answer: () => Response;
let root: Root | null = null;
let host: HTMLElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
        <AcademyPlanComposer athletes={[{ id: 'a1', name: 'Noa Levi', hasGarmin: true, band: null, paceOffsetSec: null }]} initialAthleteId="a1" />
      </NextIntlClientProvider>,
    );
  });
  await settle();
};
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/api/academy/plan-inputs') ? answer() : Response.json({}))));
});
afterEach(async () => { await act(async () => { root?.unmount(); }); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

it('not read: says for whom, and asking again brings the limitation', async () => {
  answer = () => Response.json({ error: 'failed' }, { status: 500 });
  await render();
  expect(host.textContent).toContain(UNKNOWN);
  answer = () => Response.json({ inputs: { a1: said } });
  await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'לנסות שוב')!.click(); });
  await settle();
  expect(host.textContent).not.toContain('לא ידוע אם יש מגבלה');
  expect(host.textContent).toContain('מגבלה: ברך');
});
it('read, and there is nothing on record: says nothing, as before', async () => {
  answer = () => Response.json({ inputs: {} });
  await render();
  expect(host.textContent).not.toContain('לא ידוע אם יש מגבלה');
});
