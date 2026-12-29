// @vitest-environment happy-dom
// The web week builder prices a book workout by the server's threshold and the pace update of each trainee. Synthetic data only.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import type { ParsedWorkout } from '@/lib/ai/types';
import { ZONE_INTENSITY } from '@/lib/academy/library';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => false, announceReadOnly: () => {} }));
import { AcademyPlanComposer } from '@/components/AcademyPlanComposer';

const m = he.academyPlanComposer;
const ENTRY = { id: 'l1', name: 'Reps book', category: 'interval', notes: null, tags: [], useCount: 0, lastUsedAt: null, steps: [
  { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetZone: 'interval', intensity: ZONE_INTENSITY.interval },
] };
let answer: () => Response;
let saved: Record<string, ParsedWorkout[]> = {};
let writes: string[] = [];
let asked: string[] = [];
beforeEach(() => {
  saved = {}; writes = []; asked = [];
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method && init.method !== 'GET') {
      writes.push(`${init.method} ${url}`);
      if (url === '/api/plans' && init.method === 'POST') {
        const { trainees } = JSON.parse(init.body!) as { trainees: Array<{ athlete_id: string; parsed_workouts: { workouts: ParsedWorkout[] } }> };
        for (const x of trainees) saved[x.athlete_id] = x.parsed_workouts.workouts;
        return Response.json({ plans: trainees.map((x) => ({ athlete_id: x.athlete_id, plan: { id: `p-${x.athlete_id}`, status: 'draft', weekVersion: 'v' } })) }, { status: 201 });
      }
      return Response.json({ results: [{ status: 'success' }] });
    }
    if (url.startsWith('/api/academy/paces-in-force')) { asked.push(url); return answer(); }
    if (url.startsWith('/api/academy/library')) return Response.json({ entries: [ENTRY] });
    if (url.startsWith('/api/academy/tests')) return Response.json({ rows: [{ athleteId: 'a1', lastPaceSec: 268 }] });
    return Response.json({});
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const button = (text: string, at: ParentNode = document) => [...at.querySelectorAll('button')].find((b) => b.textContent?.includes(text) && !b.disabled);
const press = async (text: string, at?: ParentNode) => { await waitFor(() => expect(button(text, at)).toBeTruthy()); fireEvent.click(button(text, at)!); await settle(); };

/** Puts the book's workout on the first day, sends the week, and says yes. */
async function sendBook() {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyPlanComposer athletes={[{ id: 'a1', name: 'Noa Levi', hasGarmin: true, band: null, paceOffsetSec: null }]} initialAthleteId="a1" /></NextIntlClientProvider>);
  await settle();
  await press(m.choose);
  await press(m.sourceBook);
  await press('Reps book');
  await press(m.sendTo.replace('{name}', 'Noa'));
  await press(m.sendTo.replace('{name}', 'Noa'), document.querySelector('[role="alertdialog"], [role="dialog"]')!);
}
const pace = () => saved.a1[0].steps[0].targetPaceMinPerKm!;
const says = (thresholdSec: number | null, adjust: object) => () => Response.json({ paces: { a1: { thresholdSec, adjust } } });

it('the update in force moves the pace that is saved and sent', async () => {
  answer = says(268, {});
  await sendBook();
  const plain = pace();
  cleanup();
  answer = says(268, { reps: -7 });
  await sendBook();
  expect(pace()).toBe(plain - 7);
  expect(saved.a1[0].paceAdjust).toEqual({ reps: -7 });
  expect(asked.at(-1)).toMatch(/athleteIds=a1&weekStart=\d{4}-\d\d-\d\d$/);
});

it('the threshold is the server\'s, also when the list of tests says another', async () => {
  answer = says(268, {});
  await sendBook();
  const plain = pace();
  cleanup();
  answer = says(300, {});
  await sendBook();
  expect(pace()).toBeGreaterThan(plain);
});

it('not their trainee any more: named, and nothing is saved or sent', async () => {
  answer = () => Response.json({ error: 'Not your trainee', code: 'forbidden', notYours: ['a1'] }, { status: 403 });
  await sendBook();
  expect(writes).toEqual([]);
  expect(document.body.textContent).toContain(m.notYours.replace('{names}', 'Noa Levi'));
});

it.each([
  ['an error', () => Response.json({ error: 'x' }, { status: 500 })],
  ['an answer without that trainee', () => Response.json({ paces: {} })],
])('%s: nothing is saved or sent, and the coach reads why', async (_n, a) => {
  answer = a;
  await sendBook();
  expect(writes).toEqual([]);
  expect(document.body.textContent).toContain(m.pacesUnread);
});
