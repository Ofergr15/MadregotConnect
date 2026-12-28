// @vitest-environment happy-dom
/**
 * R125-09, the form: every return to the screen reads the date again, and that answer refilled the
 * whole form, so what was typed was gone. Now only another date, or an untouched form, is refilled;
 * the save says which session it was opened on, and a refusal keeps the text. Synthetic data only.
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const DATE = '2030-01-15', OTHER = '2030-01-16';
const h = vi.hoisted(() => ({ byKey: {} as Record<string, unknown>, draw: () => {}, sent: [] as Array<Record<string, unknown>>, answer: null as null | (() => { status: number; body: unknown }) }));
vi.mock('@/lib/api', async () => {
  const { useState } = await import('react');
  return {
    useApi: (k: string | null) => { const [, set] = useState(0); if (k?.startsWith('/api/day-session?date=')) h.draw = () => set((n) => n + 1); return { data: k ? h.byKey[k] : undefined, mutate: async () => { h.draw(); } }; },
    apiHeaders: async () => ({}),
  };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }) }));
const { default: Page } = await import('@/app/(app)/dashboard/day-session/page');
const t = he.daySession;

const session = (place: string, updatedAt: string, date = DATE) => ({ setup: true, session: {
  id: 's1', date, startTime: '19:00', place, title: '', quickText: '6x1000', description: null, quality: false, nutrition: [], publishedAt: null, notify: true, notifiedAt: null, updatedAt, late: null, byName: null,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }],
} });
const key = (d: string) => `/api/day-session?date=${d}`;
/** A return to the screen: SWR hands the page a fresh answer. */
const answers = (data: unknown, d = DATE) => act(async () => { h.byKey[key(d)] = data; h.draw(); });
const ui = () => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
const box = (r: ReturnType<typeof ui>) => r.getByPlaceholderText(t.placePlaceholder) as HTMLInputElement;
const save = async (r: ReturnType<typeof ui>) => {
  if (r.queryByText(t.toNutrition)) fireEvent.click(r.getByText(t.toNutrition));
  const n = h.sent.length;
  fireEvent.click(r.getByText(t.saveHidden));
  await waitFor(() => expect(h.sent).toHaveLength(n + 1));
  await act(async () => {});
};

beforeEach(() => {
  h.sent = []; h.answer = null;
  h.byKey = { [key(DATE)]: session('Park', 'T1'), '/api/reminder-config': { config: { workoutHour: 18 } } };
  window.history.replaceState(null, '', `/dashboard/day-session?date=${DATE}`);
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => { h.sent.push(JSON.parse(init.body)); const a = h.answer!(); return { ok: a.status < 400, status: a.status, json: async () => a.body }; }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('what was typed for a date stays', () => {
  it('a return to the screen does not refill it', async () => {
    const r = ui();
    fireEvent.change(box(r), { target: { value: 'Mine' } });
    await answers(session('Theirs', 'T2'));
    expect(box(r).value).toBe('Mine');
  });

  it('a form nobody touched shows the other coach\'s save', async () => {
    const r = ui();
    await answers(session('Theirs', 'T2'));
    expect(box(r).value).toBe('Theirs');
  });

  it('an empty date with the club\'s hour filled in by itself counts as untouched', async () => {
    h.byKey[key(DATE)] = { setup: true, session: null };
    const r = ui();
    await answers(session('Theirs', 'T2'));
    expect(box(r).value).toBe('Theirs');
  });

  it('another date fills the form with that date', async () => {
    const r = ui();
    fireEvent.change(box(r), { target: { value: 'Mine' } });
    h.byKey[key(OTHER)] = session('Beach', 'T9', OTHER);
    fireEvent.change(r.getByLabelText(t.otherDate), { target: { value: OTHER } });
    await waitFor(() => expect(box(r).value).toBe('Beach'));
  });
});

describe('the save says what was seen', () => {
  it('the session the form was filled from, not one that came in behind the typing', async () => {
    const r = ui();
    fireEvent.change(box(r), { target: { value: 'Mine' } });
    await answers(session('Theirs', 'T2'));
    h.answer = () => ({ status: 409, body: { code: 'session_changed', session: session('Theirs', 'T2').session } });
    await save(r);
    expect(h.sent[0]).toMatchObject({ updatedAt: 'T1', place: 'Mine' });
    expect(r.getByRole('alert').textContent).toContain(t.changedMeanwhile);
    // Still there, and theirs comes only when asked for.
    fireEvent.click(r.getByRole('button', { name: t.back }));
    expect(box(r).value).toBe('Mine');
    fireEvent.click(r.getByText(t.loadChanged));
    expect(box(r).value).toBe('Theirs');
    expect(r.queryByText(t.changedMeanwhile)).toBeNull();
    h.answer = () => ({ status: 200, body: { session: session('Theirs', 'T3').session } });
    await save(r);
    expect(h.sent[1].updatedAt).toBe('T2');
  });

  it('two saves in a row: the second sends what the first one answered; and an empty date sends null', async () => {
    h.byKey[key(DATE)] = { setup: true, session: null };
    const r = ui();
    fireEvent.change(r.getByLabelText(t.workout), { target: { value: '8x400' } });
    fireEvent.click(r.getByText(t.toNutrition));
    fireEvent.click(r.getByRole('switch', { name: t.showInFeed }));
    h.answer = () => ({ status: 200, body: { session: session('Mine', 'T5').session } });
    await save(r);
    await save(r);
    expect(h.sent.map((b) => b.updatedAt)).toEqual([null, 'T5']);
  });

  it.each([['changed', session('Theirs', 'T2').session, t.saveMineOver, 'T2'], ['deleted', null, t.saveMineAgain, null]])('told it was %s, the coach may still save what was typed', async (_n, now, button, seen) => {
    const r = ui();
    fireEvent.change(box(r), { target: { value: 'Mine' } });
    h.answer = () => ({ status: 409, body: { code: 'session_changed', session: now } });
    await save(r);
    h.answer = () => ({ status: 200, body: { session: session('Mine', 'T3').session } });
    fireEvent.click(r.getByText(button));
    await waitFor(() => expect(h.sent).toHaveLength(2));
    await act(async () => {});
    expect(h.sent[1]).toMatchObject({ place: 'Mine', updatedAt: seen });
    expect(r.queryByRole('alert')).toBeNull();
  });
});

describe('published, and the notification may not have gone out', () => {
  it.each([['the form', false], ['the watch step', true]])('is said on %s, with no word about publishing again', async (_n, watch) => {
    h.byKey[key(DATE)] = { setup: true, session: null };
    const r = ui();
    fireEvent.change(r.getByLabelText(t.workout), { target: { value: '8x400' } });
    fireEvent.click(r.getByText(t.toNutrition));
    if (watch) fireEvent.click(r.getByRole('switch', { name: t.toWatches }));
    h.answer = () => ({ status: 200, body: { session: session('Park', 'T5').session, notified: false, notifyUnsure: 'push_failed' } });
    fireEvent.click(r.getByText(`${t.publish} ·`, { exact: false }));
    await waitFor(() => expect(h.sent).toHaveLength(1));
    await waitFor(() => expect(r.getByText(t.notifyUnsure)).toBeTruthy());
    expect(r.queryByText(t.notMarked)).toBeNull();
    expect(r.queryAllByText(`${t.publish} ·`, { exact: false })).toHaveLength(watch ? 0 : 1);
  });
});

describe('a sentence in doubt is not published', () => {
  const typed = async (text: string) => {
    h.byKey[key(DATE)] = { setup: true, session: null };
    const r = ui();
    await act(async () => {});
    fireEvent.change(r.getByPlaceholderText(t.workoutPlaceholder.split('\n')[0], { exact: false }), { target: { value: text } });
    return r;
  };
  it('it says so, and a clear one does not', async () => {
    expect((await typed('40 דקות ריצה קלה קצב 5:00 בננה')).queryByText(t.doubtStops)).not.toBeNull();
    cleanup();
    expect((await typed('40 דקות ריצה קלה קצב 5:00')).queryByText(t.doubtStops)).toBeNull();
  });
  it.each([
    ['40 דקות ריצה קלה קצב 5:00 בננה', t.unknownWords.replace('{text}', 'בננה')],
    ['10 ק״מ מ-5:00 ל-4:30', t.checkWords.replace('{text}', '5:00-4:30')],
    ['6x1000 ב-3:15 (1:30)', t.whyPacks.replace('{text}', '(1:30)')],
    ['6x1000, 90 דקות קל', t.whyNumber.replace('{step}', '2')],
    ['60x400', t.whyForm.replace('{text}', '60x400')],
  ])('it says why: %s', async (text, why) => {
    expect((await typed(text)).queryByText(why)).not.toBeNull();
  });
  it('the button is closed', async () => {
    for (const [text, shut] of [['40 דקות ריצה קלה קצב 5:00 בננה', true], ['40 דקות ריצה קלה קצב 5:00', false]] as const) {
      const r = await typed(text);
      fireEvent.click(r.getByText(t.toNutrition));
      expect((r.getByText((s) => s.startsWith(`${t.publish} · `)).closest('button') as HTMLButtonElement).disabled).toBe(shut);
      cleanup();
    }
  });
});
