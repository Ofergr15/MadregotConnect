// @vitest-environment happy-dom
// The week composer on the web: a workout whose name still asks for its day stops the whole send, for every trainee, before
// anything is saved or goes to a watch. The status is written after the send and nobody reads its answer. Synthetic data only.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { ASK_DAY } from '@/lib/plans/bad-day';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => false, announceReadOnly: () => {} }));
import { AcademyPlanComposer } from '@/components/AcademyPlanComposer';

const WATCH = { id: 'a1', name: 'Noa Levi', hasGarmin: true, band: null, paceOffsetSec: null };
const NO_WATCH = { id: 'a2', name: 'Dan Mor', hasGarmin: false, band: null, paceOffsetSec: null };
let name = '';
let writes: string[] = [];
beforeEach(() => {
  writes = [];
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method && init.method !== 'GET') {
      writes.push(`${init.method} ${url}`);
      if (url === '/api/plans' && init.method === 'POST') {
        const { trainees } = JSON.parse(init.body!) as { trainees: Array<{ athlete_id: string }> };
        return Response.json({ plans: trainees.map((x) => ({ athlete_id: x.athlete_id, plan: { id: `plan-${x.athlete_id}`, status: 'draft', weekVersion: 'v' } })) }, { status: 201 });
      }
      return Response.json({ results: [{ status: 'success' }] });
    }
    const q = new URLSearchParams(url.split('?')[1]);
    if (url.startsWith('/api/plans?') && q.get('athlete_id')) {
      return Response.json({ plans: [{ id: 'p', week_start_date: q.get('week_start_date'), parsed_workouts: { workouts: [{ dayOfWeek: 2, name, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'no_target' }] }] } }] });
    }
    return Response.json({});
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const buttons = (re: RegExp) => Array.from(document.querySelectorAll('button')).filter((b) => re.test(b.textContent?.trim() ?? '') && !b.disabled);
async function send(who: typeof WATCH) {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyPlanComposer athletes={[who]} initialAthleteId={who.id} /></NextIntlClientProvider>);
  const label = new RegExp(`^${he.academyPlanComposer.sendTo.replace('{name}', who.name.split(' ')[0])}$`);
  await waitFor(() => expect(buttons(label).length).toBe(1), { timeout: 10_000 });
  fireEvent.click(buttons(label)[0]);
  await waitFor(() => expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeTruthy(), { timeout: 10_000 });
  const sheet = document.querySelector('[role="alertdialog"], [role="dialog"]')!;
  fireEvent.click(Array.from(sheet.querySelectorAll('button')).find((b) => b.textContent?.trim() !== he.academyPlanComposer.askCancel && b.textContent?.trim())!);
  await settle();
}

it.each([['with a watch', WATCH], ['with no watch', NO_WATCH]])('a trainee %s: nothing is saved or sent, and the coach reads why', async (_n, who) => {
  name = `tempo · ${ASK_DAY}`;
  await send(who);
  expect(writes).toEqual([]);
  expect(document.body.textContent).toContain('השבוע לא פורסם: לא ידוע באיזה יום ״tempo״.');
});
it('with its day known it goes as before', async () => {
  name = 'tempo';
  await send(WATCH);
  expect(writes).toEqual(['POST /api/plans', 'POST /api/garmin/push-workouts', 'PUT /api/plans']);
  expect(document.body.textContent).not.toContain('השבוע לא פורסם');
});
