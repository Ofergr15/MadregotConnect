// @vitest-environment happy-dom
// A trainee with a pace offset: their stored week, opened and sent again from the web week builder. Synthetic data only.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import type { ParsedWorkout } from '@/lib/ai/types';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => false, announceReadOnly: () => {} }));
vi.mock('@/components/WorkoutEditor', () => ({ WorkoutEditorPanel: ({ workout, onChange }: { workout: ParsedWorkout; onChange: (w: ParsedWorkout) => void }) => <button onClick={() => onChange({ ...workout, name: 'Edited' })}>edit-day</button> }));
import { AcademyPlanComposer } from '@/components/AcademyPlanComposer';
import { materialiseWeek, type PlanSlot } from '@/lib/academy/plan-slot';

const m = he.academyPlanComposer;
const run = (pace: number): ParsedWorkout => ({ dayOfWeek: 2, name: 'Tempo', steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace + 10 }] });
/** What the server holds: a save is what the next load gives. */
let stored: Record<string, ParsedWorkout[]> = {};
let watch: Array<[string, number]> = [];
let list: string[] = [];
let refuse: ((body: { trainees: Array<{ athlete_id: string }> }) => Response | null) | null = null;
let watchOk = true;
beforeEach(() => {
  stored = {}; watch = []; list = []; refuse = null; watchOk = true; loads = 0;
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (url === '/api/plans' && init?.method === 'POST') {
      const no = refuse?.(body);
      if (no) return no;
      for (const x of body.trainees) stored[x.athlete_id] = x.parsed_workouts.workouts;
      return Response.json({ plans: body.trainees.map((x: { athlete_id: string }) => ({ athlete_id: x.athlete_id, plan: { id: `p-${x.athlete_id}`, status: 'draft', weekVersion: 'v' } })) }, { status: 201 });
    }
    if (url === '/api/academy/workouts' && init?.method === 'POST') { list.push(body.name); return Response.json({ workout: {} }, { status: 201 }); }
    if (url === '/api/garmin/push-workouts') { watch.push([body.athleteIds[0], body.workouts[0].steps[0].targetPaceMinPerKm]); return Response.json({ results: [watchOk ? { status: 'success' } : { status: 'failed', error: 'WATCH-DOWN' }] }); }
    const q = new URLSearchParams(url.split('?')[1]), id = q.get('athlete_id');
    if (url.startsWith('/api/plans?') && id === 'a') loads += 1;
    if (url.startsWith('/api/plans?') && id && stored[id]) return Response.json({ plans: [{ id: `p-${id}`, week_start_date: q.get('week_start_date'), parsed_workouts: { workouts: stored[id] } }] });
    return Response.json({});
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

let loads = 0;
/** As AcademyShell: it draws again when the board says it is in use, and gives new objects each time. */
function Shell({ who }: { who: Array<ReturnType<typeof noa>> }) {
  const [, setHold] = useState<unknown>(null);
  return <AcademyPlanComposer athletes={who.map((w) => ({ ...w }))} initialAthleteId={who[0].id} onHold={setHold} />;
}
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const buttons = (text: string, at: ParentNode = document) => [...at.querySelectorAll('button')].filter((b) => b.textContent?.includes(text) && !b.disabled);
const press = async (text: string, at?: ParentNode) => { await waitFor(() => expect(buttons(text, at).length).toBeGreaterThan(0)); fireEvent.click(buttons(text, at)[0]); await settle(); };
const noa = (paceOffsetSec: number | null) => ({ id: 'a', name: 'Noa Levi', hasGarmin: true, band: null, paceOffsetSec });
const dan = (paceOffsetSec: number | null) => ({ id: 'b', name: 'Dan Mor', hasGarmin: true, band: null, paceOffsetSec });

/** Opens the screen on the first one's week, picks the rest too, and sends with a yes. */
async function openAndSend(...who: Array<ReturnType<typeof noa>>) { return sendFrom(who, false); }
/** `edit`: a day of the loaded week is changed before the others are picked. */
async function sendFrom(who: Array<ReturnType<typeof noa>>, edit: boolean, only = who) {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Shell who={who} /></NextIntlClientProvider>);
  await settle();
  if (edit) { fireEvent.click(document.querySelector('svg.lucide-pencil')!.closest('button')!); await press('edit-day'); }
  if (who.length > 1) { await press(who[0].name); for (const w of who.slice(1)) await press(w.name); }
  if (only.length < who.length) for (const w of who) if (!only.includes(w)) { const all = buttons(w.name); fireEvent.click(all[all.length - 1]); await settle(); }
  const send = only.length > 1 ? m.sendToCount.replace('{count}', String(only.length)) : m.sendTo.replace('{name}', only[0].name.split(' ')[0]);
  await press(send);
  const ask = [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].find((d) => buttons(send, d).length)!;
  await press(send, ask);
  await settle();
  const text = document.body.textContent ?? '';
  if (!edit) cleanup();
  return text;
}

it.each([-10, 15])('offset %s: opened and sent again, any number of times, the paces stay', async (offset) => {
  stored.a = [run(300)];
  for (let i = 0; i < 3; i += 1) await openAndSend(noa(offset));
  expect(watch.map(([, p]) => p)).toEqual([300, 300, 300]);
  expect(stored.a[0].steps).toEqual(run(300).steps);
});

it('a day that was typed on the board gets the offset once, and it stays that after a load', async () => {
  const typed: PlanSlot = { source: 'written', workout: run(300) };
  const who = { athleteId: 'a', name: 'Noa Levi', offsetSec: -10, thresholdPaceSec: null };
  stored.a = materialiseWeek({ 2: typed }, who).workouts;
  expect(stored.a[0].steps[0].targetPaceMinPerKm).toBe(290);
  await openAndSend(noa(-10));
  await openAndSend(noa(-10));
  expect(watch.map(([, p]) => p)).toEqual([290, 290]);
});

const sendBoth = async (first: number | null, second: number | null) => { stored.a = [run(300)]; const text = await openAndSend(noa(first), dan(second)); return { watch: Object.fromEntries(watch), text }; };
it("somebody with the same offset gets the same paces as the one whose week it is", async () => {
  expect((await sendBoth(-10, -10)).watch).toEqual({ a: 300, b: 300 });
});
it('a week of somebody with no offset is moved for the other, as before', async () => {
  expect((await sendBoth(0, 15)).watch).toEqual({ a: 300, b: 315 });
});
it.each([15, 0, null])('another offset (%s): it is not known what the saved paces hold, so they get nothing and the coach reads why', async (second) => {
  const r = await sendBoth(-10, second);
  expect(r.watch).toEqual({ a: 300 });
  expect(stored.b).toBeUndefined();
  expect(r.text).toContain(m.pacesUnclear.replace('{name}', 'Noa Levi'));
});

it.each([[-10, []], [0, ['Edited']], [null, ['Edited']]])('an edited day of a loaded week, offset %s: kept in the shared list only when no offset can be in it', async (offset, kept) => {
  stored.a = [run(300)];
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyPlanComposer athletes={[noa(offset)]} initialAthleteId="a" /></NextIntlClientProvider>);
  await settle();
  fireEvent.click(document.querySelector('svg.lucide-pencil')!.closest('button')!);
  await press('edit-day');
  expect(list).toEqual(kept);
  expect(document.body.textContent).toContain('Edited');
});

describe('an edited board', () => {
  const unclear = m.pacesUnclear.replace('{name}', 'Noa Levi');
  it('one of two is refused: the other gets the week, the sentence stays, and so do the edits', async () => {
    stored.a = [run(300)];
    const text = await sendFrom([noa(-10), dan(15)], true);
    expect(Object.fromEntries(watch)).toEqual({ a: 300 });
    expect(text).toContain(unclear);
    expect(text).toContain('Edited');
  });
  it('only the one who is refused is picked: nothing is saved, and the edits are not lost', async () => {
    stored.a = [run(300)];
    const both = [noa(-10), dan(15)];
    const text = await sendFrom(both, true, [both[1]]);
    expect(watch).toEqual([]);
    expect(text).toContain(unclear);
    expect(text).toContain('Edited');
  });
  it('saved for everybody, and the watch did not take it: that is said too', async () => {
    stored.a = [run(300)];
    watchOk = false;
    expect(await sendFrom([noa(-10)], true)).toContain('WATCH-DOWN');
  });
  it('somebody is not their trainee any more: named, nothing is saved, the edits stay', async () => {
    stored.a = [run(300)];
    refuse = () => Response.json({ error: 'Not your trainee', code: 'forbidden', notYours: ['b'] }, { status: 403 });
    const text = await sendFrom([noa(null), dan(null)], true);
    expect(watch).toEqual([]);
    expect(text).toContain(m.notYours.replace('{names}', 'Dan Mor'));
    expect(text).toContain('Edited');
  });
});

it('the screen around the board draws again: the answer stays, and the week is not read again', async () => {
  stored.a = [run(300)];
  watchOk = false;
  expect(await sendFrom([noa(-10)], false)).toContain('WATCH-DOWN');
  expect(loads).toBe(1);
});
