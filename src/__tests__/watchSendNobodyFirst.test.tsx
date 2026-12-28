// @vitest-environment happy-dom
/**
 * The one-day send to watches opened on "everyone" with a live button, so one tap reached the whole club. Now it
 * opens by name with nobody picked, and everyone or a whole pack is asked about first, with the number of people.
 * A session saved without publishing has the watch row too. Synthetic data only.
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const DATE = '2030-01-15';
const h = vi.hoisted(() => ({ byKey: {} as Record<string, unknown>, sent: [] as Array<{ url: string; body: Record<string, unknown> }>, status: 200 }));
vi.mock('@/lib/api', () => ({ useApi: (k: string | null) => ({ data: k ? h.byKey[k] : undefined, mutate: async () => {} }), apiHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }) }));
const { WatchChoose } = await import('@/components/day-session/WatchSend');
const { default: Page } = await import('@/app/(app)/dashboard/day-session/page');
const w = he.watchSend, t = he.daySession;

const ROSTER = [
  { id: 'r1', name: 'Dana Cohen', pack: 0 as const, hasWatch: true },
  { id: 'r2', name: 'Noa Levi', pack: 1 as const, hasWatch: true },
  { id: 'r3', name: 'Tal Bar', pack: 1 as const, hasWatch: true },
  { id: 'r4', name: 'Gil Or', pack: 2 as const, hasWatch: false },
];
const wrap = (ui: React.ReactElement) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
type R = ReturnType<typeof wrap>;
const btn = (r: R, s: string) => r.getAllByRole('button').find((b) => b.textContent?.includes(s)) as HTMLButtonElement;
const tab = (r: R, s: string) => fireEvent.click([...r.container.querySelectorAll('button')].find((b) => b.textContent?.includes(s))!);
const choose = () => { const onSend = vi.fn(); return { onSend, r: wrap(<WatchChoose roster={ROSTER} paces={[null, null, null]} session={null} busy={false} onSend={onSend} />) }; };

beforeEach(() => { h.sent = []; h.status = 200; h.byKey = {}; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('who a one-day send goes to', () => {
  it('opens by name with nobody picked: the button is off', () => {
    const { r, onSend } = choose();
    const send = btn(r, 'לשלוח ל־0');
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('one person picked by name goes straight out, to that person only', () => {
    const { r, onSend } = choose();
    fireEvent.click(btn(r, 'Noa Levi'));
    fireEvent.click(btn(r, 'לשלוח ל־1'));
    expect(onSend.mock.calls).toEqual([[['r2']]]);
    expect(r.queryByRole('alertdialog')).toBeNull();
  });

  it('everyone is asked about with the number, and goes only after the yes', () => {
    const { r, onSend } = choose();
    tab(r, w.mode_all);
    fireEvent.click(btn(r, 'לשלוח לכולם · 3'));
    expect(onSend).not.toHaveBeenCalled();
    const ask = r.getByRole('alertdialog');
    expect(ask.textContent).toContain('3 אנשים יקבלו');
    fireEvent.click(ask.querySelectorAll('button')[0]);
    expect(onSend.mock.calls).toEqual([[['r1', 'r2', 'r3']]]);
  });

  it('a pack is asked about too; "cancel" and another choice both send nothing and drop the question', () => {
    const { r, onSend } = choose();
    tab(r, w.mode_pack);
    fireEvent.click(btn(r, 'דבוקה 2'));
    fireEvent.click(btn(r, 'לשלוח לדבוקה 2 · 2'));
    expect(r.getByRole('alertdialog').textContent).toContain('לשלוח לדבוקה 2? 2 אנשים יקבלו');
    fireEvent.click(r.getByText(he.common.cancel));
    expect(r.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(btn(r, 'לשלוח לדבוקה 2 · 2'));
    fireEvent.click(btn(r, 'דבוקה 1'));
    expect(r.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(btn(r, 'לשלוח ל־3'));
    expect(r.getByRole('alertdialog').textContent).toContain('לשלוח לדבוקות 1, 2? 3 אנשים יקבלו');
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('a session saved without publishing', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', `/dashboard/day-session?date=${DATE}`);
    h.byKey = {
      [`/api/day-session?date=${DATE}`]: { setup: true, session: {
        id: 's1', date: DATE, startTime: '19:00', place: '', title: '', quickText: '30', description: null, quality: false, nutrition: [], publishedAt: null, notify: false, notifiedAt: null, updatedAt: 'T1', late: null, byName: null,
        steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 1800, targetType: 'no_target' }],
      } },
      '/api/reminder-config': { config: { workoutHour: 18 } },
    };
    for (const [k, v] of [['athletes', ROSTER.map((p) => ({ id: p.id, name: p.name, status: 'active', hasGarmin: p.hasWatch }))], ['groups', []]] as const) {
      h.byKey[k] = v;
    }
    const at = h.byKey;
    h.byKey = new Proxy(at, { get: (o, k: string) => k.startsWith('/api/athletes?') ? { athletes: o.athletes } : k.startsWith('/api/groups?') ? { groups: o.groups } : o[k] });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
      h.sent.push({ url, body: JSON.parse(init.body) });
      return { ok: h.status < 400, status: h.status, json: async () => (h.status < 400 ? { sent: 1, failed: [] } : { reason: 'other' }) };
    }));
  });

  it('has the watch row, and it leads to the picker with nobody picked', async () => {
    const r = wrap(<Page />);
    fireEvent.click(btn(r, t.watchSendRow));
    expect(btn(r, 'לשלוח ל־0').disabled).toBe(true);
    fireEvent.click(btn(r, 'Noa Levi'));
    await act(async () => { fireEvent.click(btn(r, 'לשלוח ל־1')); });
    await waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0].url).toContain('/api/day-session/watch');
    expect(JSON.stringify(h.sent[0].body)).toContain('r2');
    expect(JSON.stringify(h.sent[0].body)).not.toContain('r1');
  });

  it('a refused send says so on the same screen', async () => {
    h.status = 400;
    const r = wrap(<Page />);
    fireEvent.click(btn(r, t.watchSendRow));
    fireEvent.click(btn(r, 'Noa Levi'));
    await act(async () => { fireEvent.click(btn(r, 'לשלוח ל־1')); });
    await waitFor(() => expect(r.getByRole('alert').textContent).toContain(t.failed));
  });
});
