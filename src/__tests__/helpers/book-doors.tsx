import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { vi } from 'vitest';
import he from '../../../messages/he.json';
import en from '../../../messages/en.json';
import { AcademyPlanComposer } from '@/components/AcademyPlanComposer';
import { WorkoutBook } from '@/components/academy/WorkoutBook';
import { AdjustScreen } from '@/components/academy/book/AdjustScreen';
import { BookFill } from '@/components/academy/book/BookFill';
import { BookImport } from '@/components/academy/book/BookImport';
import { SendScreen } from '@/components/academy/book/SendScreen';
import type { DayPlanData, Draft, SendResult } from '@/components/academy/book/types';
import { fromLibrarySteps } from '@/lib/academy/book-steps';
import type { LibraryEntry } from '@/lib/academy/library';

/** The website's doors into the workout book, each opened and saved as a coach does it. Made-up workouts, no network. */
export const STEPS = [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'pace', targetZone: 'easy', intensity: { fastPct: 120, slowPct: 130 } }] as LibraryEntry['steps'];
export const entry = (id: string, name: string, more: Partial<LibraryEntry> = {}): LibraryEntry =>
  ({ id, scope: 'mine', ownerId: 'me', ownerName: null, name, kind: 'easy', notes: null, steps: STEPS, useCount: 1, lastUsedAt: null, createdAt: '2026-12-01', ...more });
export const MINE = entry('e1', 'שמונה קל');
export const THERE = entry('e2', 'שמונה רגוע', { scope: 'academy', notes: 'בפארק' });
const row = (key: string, name: string) => ({ key, name, kind: 'easy', status: 'new', saveable: true, uses: 2, reasons: [], sources: [], steps: STEPS });
export const WORKOUT = { dayOfWeek: 2, name: 'שמונה חדש', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] };

export interface Sent { method: string; url: string; body: Record<string, unknown> }
export const world = { sent: [] as Sent[], answer: (_: Sent): Response => Response.json({}), shelf: [MINE, THERE], locale: 'he' as 'he' | 'en' };
export function stubNet() {
  Object.assign(world, { sent: [], answer: () => Response.json({}), shelf: [MINE, THERE], locale: 'he' });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method && init.method !== 'GET') {
      const sent = { method: init.method, url, body: JSON.parse(init.body ?? '{}') as Record<string, unknown> };
      world.sent.push(sent);
      return world.answer(sent);
    }
    if (url === '/api/academy/library') return Response.json({ entries: world.shelf, viewer: { athleteId: 'me', isManager: true } });
    if (url === '/api/academy/library/import') return Response.json({ candidates: [row('k1', 'ראשון'), row('k2', 'שני בספר')], plansScanned: 3, summary: { new: 2, existing: 0, review: 0 }, fill: { toAdd: 2, alreadyIn: 1, ready: true, sources: { club: 1, academy: 1, day: 0, template: 0 } } });
    if (url === '/api/academy/workouts') return Response.json({ workouts: [{ id: 'w1', name: 'שמונה שמור', workout: WORKOUT, created_at: '' }] });
    if (url.startsWith('/api/plans?') && url.includes('athlete_id')) return Response.json({ plans: [{ id: 'p', week_start_date: new URLSearchParams(url.split('?')[1]).get('week_start_date'), parsed_workouts: { workouts: [WORKOUT] } }] });
    return Response.json({});
  }));
}

export const settle = () => act(async () => { for (let i = 0; i < 15; i += 1) await new Promise(r => setTimeout(r, 0)); });
export const words = () => document.body.textContent ?? '';
const label = (b: Element) => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? '';
export const button = (text: string) => [...document.querySelectorAll('button')].find(b => label(b) === text || b.textContent?.trim() === text) as HTMLButtonElement | undefined;
export const press = async (text: string) => {
  await waitFor(() => { if (!button(text)) throw new Error(`no button "${text}" in: ${[...document.querySelectorAll('button')].map(label).join(' | ')}`); });
  fireEvent.click(button(text)!);
  await settle();
};
export const field = (name: string) => [...document.querySelectorAll<HTMLInputElement>(`input[aria-label="${name}"]`)].at(-1)!;   // the sheet is over the page
export const type = async (name: string, value: string) => { fireEvent.change(field(name), { target: { value } }); await settle(); };
const show = async (node: React.ReactNode) => {
  cleanup();
  render(<NextIntlClientProvider locale={world.locale} messages={world.locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
  await settle();
};
export const m = () => (world.locale === 'he' ? he : en);

const draft = (): Draft => {
  const model = fromLibrarySteps(STEPS)!;
  return { source: 'book', name: 'שמונה קל', notes: null, entryId: 'e1', kind: 'easy', original: [], model, steps: STEPS };
};
const DAY = {
  date: '2026-12-29', weekStart: '2026-12-27', dayOfWeek: 2, lanesDiffer: false, hasClubWeek: false, senior: null, existing: [], others: [],
  trainee: { id: 't1', name: 'Noa Levi', bandNumber: null, lane: 1, bandLane: null, thresholdSec: 300, hasGarmin: true },
} as unknown as DayPlanData;

export const DOORS = {
  new: async () => {
    await show(<WorkoutBook />);
    await press(m().academyBookList.duplicateAria.replace('{name}', MINE.name));
    await type(m().academyWorkoutEditor.namePlaceholder, 'שם שהוקלד');
    await press(m().academyWorkoutEditor.save);
  },
  edit: async () => {
    await show(<WorkoutBook />);
    fireEvent.click(document.querySelector(`[role="button"][aria-label="${m().academyBookList.editAria.replace('{name}', MINE.name)}"]`)!);
    await settle();
    await type(m().academyWorkoutEditor.namePlaceholder, 'שם שהוקלד');
    await press(m().academyWorkoutEditor.save);
  },
  import: async () => {
    await show(<BookImport open onClose={() => {}} />);
    for (const b of [...document.querySelectorAll('button[aria-pressed]')].filter(x => x.textContent === m().workoutBook.chip.easy)) fireEvent.click(b);
    await settle();
    fireEvent.click([...document.querySelectorAll('button')].find(b => /2/.test(b.textContent ?? '') && !b.hasAttribute('aria-pressed'))!);
    await settle();
  },
  fill: async () => {
    await show(<BookFill onClose={() => {}} />);
    fireEvent.click([...document.querySelectorAll('button')].find(b => /2/.test(b.textContent ?? ''))!);
    await settle();
  },
  adjust: async () => {
    await show(<AdjustScreen draft={draft()} thresholdSec={300} traineeName="Noa" dayLabel="d" sending={false} sendError={null} onCancel={() => {}} onChange={() => {}} onSend={() => {}} />);
    await press(m().academyAdjust.saveAsNew);
    await type(m().academyAdjust.nameLabel, 'שם שהוקלד');
    await press(m().workoutBook.chip.easy);
    await press(m().academyAdjust.saveToBook);
  },
  send: async () => {
    await show(<SendScreen data={DAY} draft={draft()} day="d" primary={{ athleteId: 't1', name: 'Noa Levi', status: 'sent' } as SendResult} onBack={() => {}} onClose={() => {}} />);
    await press(m().workoutBook.saveToBook);
    await press(m().workoutBook.chip.easy);
    await press(m().workoutBook.finish);
  },
  composer: async () => {
    await show(<AcademyPlanComposer athletes={[{ id: 'a1', name: 'Noa Levi', hasGarmin: true, band: null, paceOffsetSec: null }]} initialAthleteId="a1" />);
    const pencil = await waitFor(() => { const b = document.querySelector('svg.lucide-pencil')?.closest('button'); if (!b) throw new Error('no pencil'); return b; });
    fireEvent.click(pencil);
    await settle();
    await press('save-day');
  },
};
export type Door = keyof typeof DOORS;
