// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: h.data, mutate: async () => undefined }), apiHeaders: async () => ({}) }));
vi.mock('@/components/tour/Hotspot', () => ({ Hotspot: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
import { ZoneRows } from '@/components/academy/ZoneRows';

/** Reps are run 10 seconds faster than suggested: 4:01, not 4:11. */
const put = vi.fn();
beforeEach(() => {
  put.mockReset().mockResolvedValue(new Response('{}')); vi.stubGlobal('fetch', put);
  h.data = { basis: 'test', basisDate: '2026-12-01', thresholdSec: 270, lapsed: null, zones: [{ zone: 'interval', suggested: 251, set: null }, { zone: 'tempo', suggested: 280, set: 275 }], update: { changes: { reps: -10 }, fromWeek: '2026-12-06', zones: { interval: 241 } } };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const page = () => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><ZoneRows athleteId="synthetic-athlete" /></NextIntlClientProvider>);
const open = (c: ReturnType<typeof page>, zone: string) => { fireEvent.click(c.getByLabelText(`עריכת ${zone}`)); return c.container.querySelector('input')!; };
const save = (c: ReturnType<typeof page>) => act(async () => { fireEvent.click(c.getByText('שמירה')); });
const sent = () => JSON.parse((put.mock.calls[0][1] as RequestInit).body as string).zones;

describe('the zones with a pace update in force', () => {
  it('shows the pace that is run now, and what was suggested', () => {
    expect(page().container.textContent).toContain('אינטרוולים · 4:01 · עם עדכון הקצב (מוצע 4:11)');
  });
  it.each([
    ['one in force and one from a later week', { interval: 241 }, { interval: 246 }, 'אינטרוולים · 4:06 · עם עדכון הקצב, מ־6.1 4:01 לפי עדכון הקצב (מוצע 4:11)', '4:06'],
    ['only one from a later week', { interval: 241 }, {}, 'אינטרוולים · 4:11 · מ־6.1 4:01 לפי עדכון הקצב (מוצע 4:11)', '4:11'],
    ['the later one takes the first one back', {}, { interval: 246 }, 'אינטרוולים · 4:06 · עם עדכון הקצב, מ־6.1 4:11 לפי עדכון הקצב (מוצע 4:11)', '4:06'],
  ])('%s: the pace of this week first, the later one after it with its date', (_name, zones, thisWeek, words, opens) => {
    h.data = { ...h.data, update: { changes: {}, fromWeek: '2027-01-06', zones, thisWeek } };
    const c = page();
    expect(c.container.textContent).toContain(words);
    expect(open(c, 'אינטרוולים').value).toBe(opens);
  });
  it('saved at the suggested pace: one line says that the zone follows the update, until a zone is opened', async () => {
    put.mockResolvedValue(new Response(JSON.stringify({ ok: true, zones: { tempo: 275 }, followsUpdate: ['interval'] })));
    const c = page();
    fireEvent.change(open(c, 'אינטרוולים'), { target: { value: '4:11' } });
    await save(c);
    expect(sent()).toEqual({ interval: 251, tempo: 275 });
    expect(c.getByRole('status').textContent).toBe('האזור ממשיך לפי עדכון הקצב. כדי לקבע אותו על 4:11, שומרים קודם קצב אחר ואז את הקצב הזה.');
    open(c, 'טמפו');
    expect(c.queryByRole('status')).toBeNull();
  });
  it.each(['אינטרוולים', 'טמפו'])('%s opened and saved with no edit: nothing is sent, and it closes', async (zone) => {
    const c = page();
    open(c, zone);
    await save(c);
    expect(put).not.toHaveBeenCalled();
    expect(c.container.querySelector('input')).toBeNull();
  });
  it('"5 faster" is faster than today', async () => {
    const c = page();
    expect(open(c, 'אינטרוולים').value).toBe('4:01');
    fireEvent.click(c.getByLabelText('מהיר ב־5 שניות'));
    await save(c);
    expect(sent()).toEqual({ interval: 236, tempo: 275 });
  });
  it('no update: as before, but for a save with no edit', async () => {
    const { update: _none, ...rest } = h.data; h.data = rest;
    const c = page();
    expect(c.container.textContent).toContain('אינטרוולים · קצב מוצע 4:11');
    open(c, 'אינטרוולים');
    await save(c);
    expect(put).not.toHaveBeenCalled();
  });
});
