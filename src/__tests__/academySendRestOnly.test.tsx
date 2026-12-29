// @vitest-environment happy-dom
// A second press after a send that reached only some of them: who has this very week already is left alone. Synthetic data only.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { ParsedWorkout } from '@/lib/ai/types';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { storedWeekVersion } from '@/lib/plans/week-guard';
import { sentContent, stillThere, tookAll } from '@/lib/academy/sent-weeks';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => false, announceReadOnly: () => {} }));
let edits = 0;
vi.mock('@/components/WorkoutEditor', () => ({ WorkoutEditorPanel: ({ workout, onChange, onClose }: { workout: ParsedWorkout; onChange: (w: ParsedWorkout) => void; onClose: () => void }) => <button onClick={() => { edits += 1; onChange({ ...workout, name: `Edit ${edits}` }); onClose(); }}>edit-day</button> }));
import { AcademyPlanComposer } from '@/components/AcademyPlanComposer';

const m = he.academyPlanComposer;
const RUN: ParsedWorkout = { dayOfWeek: 2, name: 'Tempo', steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 310 }] };
type Row = { id: string; status: string; workouts: ParsedWorkout[] };
let rows: Record<string, Row> = {};
let watch: string[] = [];
let saves: string[][] = [];
/** What the watch of each one answers; not there = it took everything. */
let answers: Record<string, object> = {};
let getFails = false;
const view = (r: Row) => ({ id: r.id, status: r.status, weekVersion: storedWeekVersion({ workouts: r.workouts }), parsed_workouts: { workouts: r.workouts } });
beforeEach(() => {
  rows = { a: { id: 'p-a', status: 'draft', workouts: [RUN] } }; watch = []; saves = []; answers = {}; getFails = false; edits = 0;
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (url === '/api/plans' && init?.method === 'POST') {
      saves.push(body.trainees.map((x: { athlete_id: string }) => x.athlete_id));
      for (const x of body.trainees) rows[x.athlete_id] = { id: `p-${x.athlete_id}`, status: rows[x.athlete_id]?.status ?? 'draft', workouts: normalizeParsedWorkouts(x.parsed_workouts)!.workouts };
      return Response.json({ plans: body.trainees.map((x: { athlete_id: string }) => ({ athlete_id: x.athlete_id, plan: view(rows[x.athlete_id]) })) }, { status: 201 });
    }
    if (url === '/api/plans' && init?.method === 'PUT') { const r = Object.values(rows).find((x) => x.id === body.plan_id); if (r) r.status = body.status; return Response.json({}); }
    if (url === '/api/garmin/push-workouts') { const id = body.athleteIds[0]; watch.push(id); return Response.json({ results: [{ status: 'success', ...answers[id] }] }); }
    const q = new URLSearchParams(url.split('?')[1]), id = q.get('athlete_id');
    if (url.startsWith('/api/plans?') && id && rows[id]) return getFails ? Response.json({}, { status: 500 }) : Response.json({ plans: [{ ...view(rows[id]), week_start_date: q.get('week_start_date') }] });
    return Response.json({});
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** As AcademyShell: it draws again when the board says it is in use, and gives new objects each time. */
function Shell() {
  const [, setHold] = useState<unknown>(null);
  const who = [['a', 'Noa Levi'], ['b', 'Dan Mor']].map(([id, name]) => ({ id, name, hasGarmin: true, band: null, paceOffsetSec: null }));
  return <AcademyPlanComposer athletes={who} initialAthleteId="a" onHold={setHold} />;
}
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const buttons = (text: string, at: ParentNode = document) => [...at.querySelectorAll('button')].filter((b) => b.textContent?.includes(text) && !b.disabled);
const press = async (text: string, at?: ParentNode) => { await waitFor(() => expect(buttons(text, at).length).toBeGreaterThan(0)); fireEvent.click(buttons(text, at)[0]); await settle(); };
const edit = async () => { fireEvent.click(document.querySelector('svg.lucide-pencil')!.closest('button')!); await settle(); await press('edit-day'); };
const SEND = m.sendToCount.replace('{count}', '2');
async function send() {
  await press(SEND);
  await press(SEND, [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].find((d) => buttons(SEND, d).length)!);
  await settle();
}
/** The board on Noa's week, an edited day, Dan picked too, and the first send. */
async function first() {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Shell /></NextIntlClientProvider>);
  await settle();
  await edit();
  await press('Noa Levi');
  await press('Dan Mor');
  await send();
  expect(watch).toEqual(['a', 'b']);
  watch = []; saves = [];
}
const down = { status: 'failed', error: 'WATCH-DOWN' };

describe('the second press', () => {
  it('goes only to the one whose watch did not take it, and says that the other has it', async () => {
    answers.b = down;
    await first();
    expect(document.body.textContent).toContain('WATCH-DOWN');
    answers = {};
    await send();
    expect([watch, saves]).toEqual([['b'], [['b']]]);
    expect(document.body.textContent).toContain(m.alreadySent);
    await send();
    expect([watch, saves]).toEqual([['b'], [['b']]]);
  });
  it('an edit goes to both', async () => {
    answers.b = down;
    await first();
    await edit();
    await send();
    expect(watch).toEqual(['a', 'b']);
    expect(document.body.textContent).not.toContain(m.alreadySent);
  });
  it.each<[string, () => void]>([
    ['somebody else changed the stored week', () => { rows.a.workouts = [{ ...RUN, name: 'Other' }]; }],
    ['the week was taken back', () => { rows.a.status = 'draft'; }],
    ['it was not read', () => { getFails = true; }],
  ])('%s: sent to them as before', async (_n, change) => {
    answers.b = down;
    await first();
    change();
    await send();
    expect(saves.flat()).toContain('a');
    expect(watch).toContain('a');
  });
  it('a watch that took only a part is tried again', async () => {
    answers.a = { oldStays: ['2026-12-29'] };
    await first();
    await send();
    expect(watch).toEqual(['a']);
  });
  it('sent again on purpose: the answer says to reload the page, and after a reload it goes to both', async () => {
    await first();
    await send();
    expect(watch).toEqual([]);
    expect(document.body.textContent).toContain('יש לרענן את הדף ולשלוח');
    expect(en.academyPlanComposer.alreadySent).toContain('reload the page and send');
    cleanup();
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Shell /></NextIntlClientProvider>);
    await settle();
    await press('Noa Levi');
    await press('Dan Mor');
    await send();
    expect(watch).toEqual(['a', 'b']);
  });
});

describe('what is compared', () => {
  it('the content after pricing, not what the save adds', () => {
    const stored = normalizeParsedWorkouts({ workouts: [RUN] })!.workouts;
    expect(sentContent(stored, true)).toBe(sentContent([RUN], true));
    expect(sentContent([RUN], false)).not.toBe(sentContent([RUN], true));
    for (const over of [{ name: 'x' }, { description: 'x' }, { dayOfWeek: 3 }, { important: true }, { steps: [{ ...RUN.steps[0], targetPaceMinPerKm: 299 }] }]) {
      expect(sentContent([{ ...RUN, ...over }], true)).not.toBe(sentContent([RUN], true));
    }
  });
  it('only a full success, and only the same stored week', () => {
    expect(tookAll([{ status: 'success', oldStays: [], sentDates: ['x'] }])).toBe(true);
    for (const r of [[], [{ status: 'failed' }], [{ status: 'success', nothingSent: true }], [{ status: 'success', messageLost: true }], [{ status: 'success', ranUnclear: ['x'] }]]) expect(tookAll(r)).toBe(false);
    const sent = { content: '', planId: 'p', weekVersion: 'v' };
    expect(stillThere(sent, { plans: [{ id: 'p', status: 'pushed', weekVersion: 'v' }] })).toBe(true);
    for (const row of [{ id: 'q', status: 'pushed', weekVersion: 'v' }, { id: 'p', status: 'partial', weekVersion: 'v' }, { id: 'p', status: 'pushed', weekVersion: 'w' }]) expect(stillThere(sent, { plans: [row] })).toBe(false);
    expect(stillThere(sent, null)).toBe(false);
  });
});
