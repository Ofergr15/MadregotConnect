// @vitest-environment happy-dom
/** The trainee's four questions while the coach saves the same answers: the coach's are not written over. Invented people only. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import en from '../../messages/en.json';

interface Row { availableDays: number[]; weeklyKm: number | null; limitations: string | null; updatedAt: string | null }
let row: Row | null, clock = 0, loseAnswer = false;
let sent: Array<Row & { clearLimitations: boolean }>;
let data: Record<string, unknown>;
const mutate = vi.fn(async () => undefined);
vi.mock('@/lib/api', () => ({
  useApi: (url: string) => (url.includes('/self') ? { data, mutate } : { data: { goal: {} }, mutate }),
  apiHeaders: async () => ({}),
}));
vi.mock('@/components/academy/completion/GoalSheet', () => ({ GoalSheet: () => null, goalSummary: () => '' }));
vi.mock('@/components/ui', () => ({
  Spinner: () => null,
  Sheet: ({ open, children, footer }: { open: boolean; children: React.ReactNode; footer: React.ReactNode }) => (open ? <section>{children}{footer}</section> : null),
}));
const { QuickQuestionsCard } = await import('@/components/academy/QuickQuestionsCard');

const q = en.academyQuickQuestions, c = en.characterizationForm;
const NONE: Row = { availableDays: [], weeklyKm: null, limitations: null, updatedAt: null };
const save = (p: Partial<Row>) => { row = { ...(row ?? NONE), ...p, updatedAt: `v${++clock}` }; };
const load = () => { const r = row ?? NONE; data = { ...r, answered: r.availableDays.length > 0 && r.weeklyKm != null, suggestedWeeklyKm: 40 }; };
const ui = () => <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem"><QuickQuestionsCard athleteId="t1" /></NextIntlClientProvider>;
const day = (k: 'day0' | 'day1' | 'day2' | 'day3') => screen.getByRole('button', { name: q[k] });
const km = () => screen.getByPlaceholderText('40') as HTMLInputElement;
const limits = () => screen.getByPlaceholderText(q.limitsPlaceholder) as HTMLTextAreaElement;
const press = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); for (let i = 0; i < 20; i += 1) await Promise.resolve(); }); };
const send = () => press(screen.getByRole('button', { name: q.send }));
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const isOpen = () => !!screen.queryByRole('button', { name: q.send });
const open = async () => { const r = render(ui()); await press(screen.getByRole('button', { name: new RegExp(q.title) })); return r; };

beforeEach(() => {
  row = null; clock = 0; sent = []; loseAnswer = false; mutate.mockClear();
  vi.stubGlobal('fetch', async (_u: string, init: { body: string }) => {
    const b = JSON.parse(init.body); sent.push(b);
    if (b.updatedAt !== (row?.updatedAt ?? null)) return new Response(JSON.stringify({ error: 'x', code: 'characterization_changed', characterization: row }), { status: 409 });
    save({ availableDays: b.availableDays, weeklyKm: b.weeklyKm, ...(b.limitations.trim() ? { limitations: b.limitations.trim() } : b.clearLimitations ? { limitations: null } : {}) });
    if (loseAnswer) { loseAnswer = false; throw new TypeError('offline'); }
    return new Response(JSON.stringify({ ...row, answered: true }));
  });
  load();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('nobody else saved: one save, over the answers it was opened on', async () => {
  save({ limitations: 'knee' }); load();
  await open();
  await press(day('day0')); await send();
  expect(sent).toEqual([{ availableDays: [0], weeklyKm: 40, limitations: 'knee', clearLimitations: false, updatedAt: 'v1' }]);
  expect(isOpen()).toBe(false);
});

it('the coach answered the same questions: theirs are shown and kept, what was typed stays readable, and only a second press sends', async () => {
  await open();
  await press(day('day0')); type(km(), '20'); type(limits(), 'ankle');
  save({ availableDays: [1, 3], weeklyKm: 55, limitations: 'knee' });
  await send();
  expect(row).toMatchObject({ availableDays: [1, 3], weeklyKm: 55, limitations: 'knee' });
  expect(isOpen()).toBe(true);
  expect([km().value, limits().value, day('day1').getAttribute('aria-pressed'), day('day0').getAttribute('aria-pressed')]).toEqual(['55', 'knee', 'true', 'false']);
  const said = screen.getByRole('alert').textContent!;
  for (const part of [c.changedElsewhere, q.notSentYet, 'Su', '20', 'ankle']) expect(said).toContain(part);
  expect(sent).toHaveLength(1);
  // A second try that fails does not take away what was typed.
  await press(day('day0'));
  loseAnswer = true; await send();
  expect(screen.getAllByRole('alert').map((a) => a.textContent).join()).toContain('ankle');
  await send();
  expect(row).toMatchObject({ availableDays: [0, 1, 3], weeklyKm: 55, limitations: 'knee' });
  expect(isOpen()).toBe(false);
});

it("the watch's average nobody touched is not an answer: the coach's km stands and is not called a conflict", async () => {
  await open();
  await press(day('day0'));
  save({ weeklyKm: 55 });
  await send();
  expect([km().value, day('day0').getAttribute('aria-pressed')]).toEqual(['55', 'true']);
  expect(screen.getByRole('alert').textContent).toBe(`${c.changedElsewhere} ${q.notSentYet}`);
  await send();
  expect(row).toMatchObject({ availableDays: [0], weeklyKm: 55 });
});

it('the coach changed only their own part: sent again by itself, with no word about it', async () => {
  save({ limitations: 'knee' }); load();
  await open();
  await press(day('day2')); type(limits(), '');
  save({});
  await send();
  expect(sent.map((s) => s.updatedAt)).toEqual(['v1', 'v2']);
  expect(row).toMatchObject({ availableDays: [2], weeklyKm: 40, limitations: null });
  expect(isOpen()).toBe(false);
});

it('its own save, stored although the answer was lost, is not somebody else', async () => {
  await open();
  await press(day('day0'));
  loseAnswer = true;
  await send();
  expect(isOpen()).toBe(true);
  type(km(), '25'); await send();
  expect(row).toMatchObject({ availableDays: [0], weeklyKm: 25 });
  expect(isOpen()).toBe(false);
});
it('the same, pressed again with nothing changed: done', async () => {
  await open();
  await press(day('day0'));
  loseAnswer = true;
  await send(); await send();
  expect(row).toMatchObject({ availableDays: [0], weeklyKm: 40, updatedAt: 'v1' });
  expect(isOpen()).toBe(false);
});

it("the coach's answers arriving on the screen do not take the open form away, or what is typed in it", async () => {
  const r = await open();
  type(limits(), 'ankle');
  save({ availableDays: [1], weeklyKm: 55 }); load();
  r.rerender(ui());
  expect(limits().value).toBe('ankle');
});
