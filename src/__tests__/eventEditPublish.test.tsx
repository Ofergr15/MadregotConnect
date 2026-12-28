// @vitest-environment happy-dom
// R128-01, R128-02: an edit of a published event waits. The website form closed as if it was out, and opened on the old
// details. Now it opens on the waiting version, says that the change waits, and publishes on a press only. Synthetic data.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

type Call = { url: string; method: string; body: Record<string, unknown> | null };
const h = vi.hoisted(() => ({ calls: [] as unknown[], answer: null as null | ((c: unknown) => Response | null) }));
vi.mock('@/lib/auth/authed-fetch', () => ({
  authedFetch: async (url: string, init: RequestInit = {}) => {
    const call = { url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body as string) : null };
    h.calls.push(call);
    const res = h.answer!(call);
    if (!res) throw new TypeError('offline');
    return res;
  },
}));
vi.mock('@/components/ui', () => ({
  Sheet: ({ open, onOpenChange, title, children }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; children: React.ReactNode }) =>
    open ? <div><h2>{title}</h2><button type="button" onClick={() => onOpenChange(false)}>x</button>{children}</div> : null,
  Button: ({ children, onClick, disabled }: { children: React.ReactNode; onClick?: () => void; disabled?: boolean }) =>
    <button type="button" onClick={onClick} disabled={disabled}>{children}</button>,
  InsetSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  InsetRow: ({ label, trailing }: { label: string; trailing?: React.ReactNode }) => <div>{label}{trailing}</div>,
  Spinner: () => <i>spinner</i>,
}));
import { EventSheet } from '@/components/events/EventSheet';

const p = he.calendar.publishEvent, e = he.calendar.editEvent;
const live = { id: 'e1', kind: 'lecture' as const, name: 'Talk', date: '2027-01-10', location: 'Club', description: null, capacity: 20 };
const waiting = { ...live, date: '2027-01-17', has_pending: true };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const calls = () => h.calls as Call[];
const sent = (method: string) => calls().filter((c) => c.method === method);
const flush = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
const press = async (text: string) => { fireEvent.click(button(text)!); await flush(); };
const text = () => document.body.textContent ?? '';
const date = () => document.querySelector<HTMLInputElement>('input[type="date"]');
const setName = (value: string) => fireEvent.change(document.querySelector(`input[aria-label="${he.calendar.addEvent.namePlaceholder}"]`)!, { target: { value } });

let onClose: ReturnType<typeof vi.fn<() => void>>, onSaved: ReturnType<typeof vi.fn<() => void>>;
let read: () => Response | null, save: () => Response | null, publish: () => Response | null;
const screen = (start: 'form' | 'publish') => (
  <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
    <EventSheet open start={start} onClose={onClose} onSaved={onSaved} event={{ ...live }} />
  </NextIntlClientProvider>
);
const show = async (start: 'form' | 'publish' = 'form') => { const ui = render(screen(start)); await flush(); return ui; };

beforeEach(() => {
  h.calls = []; onClose = vi.fn<() => void>(); onSaved = vi.fn<() => void>();
  read = () => json({ event: waiting }); save = () => json({ event: {}, pending: true }); publish = () => json({ event: {}, kind: 'update', notified: 0 });
  h.answer = (c) => { const { url, method } = c as Call; return method === 'GET' ? read() : url.endsWith('/publish') ? publish() : save(); };
});
afterEach(cleanup);

describe('opening the form', () => {
  it('opens on the waiting version, and a save leaves the waiting date alone', async () => {
    await show();
    expect(calls()[0].url).toBe('/api/events/e1?pending=1');
    expect(date()!.value).toBe('2027-01-17');
    setName('Talk 2');
    await press(e.save);
    expect(sent('PATCH').map((c) => c.body)).toEqual([{ name: 'Talk 2' }]);
  });
  it('not read: it says so, with no form to save, and reads again on a press', async () => {
    read = () => json({ error: 'x' }, 500);
    await show();
    expect(text()).toContain(p.loadFailed);
    expect(button(e.save)).toBeUndefined();
    read = () => json({ event: waiting });
    await press(p.retry);
    expect(date()!.value).toBe('2027-01-17');
  });
  it('a re-read of the page behind keeps what is being typed', async () => {
    const ui = await show();
    setName('Talk 2');
    ui.rerender(screen('form'));
    await flush();
    expect(sent('GET')).toHaveLength(1);
    await press(e.save);
    expect(sent('PATCH')[0].body).toEqual({ name: 'Talk 2' });
  });
});

describe('after a save', () => {
  it('that waits: it stays open, says so, and publishes nothing by itself', async () => {
    await show(); setName('Talk 2'); await press(e.save);
    expect(text()).toContain(p.waits);
    expect(text()).toContain(p.waitlist);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(sent('POST')).toEqual([]);
    await press(p.later);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sent('POST')).toEqual([]);
  });
  it('of a draft: it closes as before', async () => {
    save = () => json({ event: {}, pending: false });
    await show(); setName('Talk 2'); await press(e.save);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('with no answer: it says so, keeps the form, and sends the field again even when typed back', async () => {
    save = () => null;
    await show(); setName('Talk 2'); await press(e.save);
    expect(text()).toContain(p.saveUnknown);
    expect(sent('PATCH')).toHaveLength(1);
    save = () => json({ event: {}, pending: true });
    setName('Talk'); await press(e.save);
    expect(sent('PATCH')[1].body).toEqual({ name: 'Talk' });
  });
  it('with nothing changed: no save, and the change that waits can be published', async () => {
    await show(); await press(e.save);
    expect(sent('PATCH')).toEqual([]);
    expect(text()).toContain(p.waits);
  });
});

describe('publishing', () => {
  it('from the label: no form, one request with no notification, then it closes', async () => {
    await show('publish');
    expect(calls()).toEqual([]);
    await press(p.now);
    expect(calls()).toEqual([{ url: '/api/events/e1/publish', method: 'POST', body: { mode: 'now', notify: false } }]);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['no answer', () => null, p.unknown],
    ['a server error', () => json({ error: 'x' }, 500), p.unknown],
    ['refused', () => json({ error: 'x' }, 403), p.failed],
  ] as Array<[string, () => Response | null, string]>)('%s: it says so and does not send again', async (_n, answer, words) => {
    publish = answer;
    await show('publish'); await press(p.now);
    expect(text()).toContain(words);
    expect(sent('POST')).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(button(p.now)!.disabled).toBe(false);
  });
  it('nothing waits any more: it says so, and there is nothing to press', async () => {
    publish = () => json({ error: 'Nothing pending to publish' }, 400);
    await show('publish'); await press(p.now);
    expect(text()).toContain(p.nothing);
    expect(text()).not.toContain(p.waits);
    expect(button(p.now)).toBeUndefined();
  });
  it('the label of staff opens this step', () => {
    const page = readFileSync('src/app/(app)/dashboard/calendar/[id]/page.tsx', 'utf8');
    expect(page).toContain("event.has_pending && (isStaff ? (");
    expect(page).toContain("onClick={() => setEditing('publish')}");
    expect(page).toContain('start={editing}');
  });
});

describe('deleting: the question says what goes', () => {
  const ask = async (kind: 'race' | 'lecture', waits: 'race' | 'lecture' = kind) => {
    read = () => json({ event: { ...waiting, kind: waits } });
    const confirm = vi.fn((_text?: string) => false); vi.stubGlobal('confirm', confirm); window.confirm = confirm;
    render(
      <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
        <EventSheet open onClose={onClose} onSaved={onSaved} onDeleted={() => {}} event={{ ...live, kind }} />
      </NextIntlClientProvider>,
    );
    await flush();
    await press(e.delete);
    expect(sent('DELETE')).toEqual([]);
    return String(confirm.mock.calls[0][0]);
  };
  afterEach(() => { vi.unstubAllGlobals(); });
  const always = ['Talk', 'ההרשמות', 'רשימת ההמתנה', 'התשובות לשאלון', 'קבוצות הקצב', 'תוכן העמוד', 'הספונסרים', 'לצמיתות', 'אי אפשר לבטל'];
  const ofRace = ['כל תוצאות המרוץ', 'זמנים שהצוות הזין', 'מספרי חזה ויעדים', 'נתוני המעקב החי'];
  const ifAny = 'אם נשמרו לאירוע תוצאות מרוץ או נתוני מעקב חי, גם הם יימחקו לצמיתות.';

  it('of a race: the results and the live data too', async () => {
    const words = await ask('race');
    for (const w of [...always, ...ofRace]) expect(words).toContain(w);
    expect(words).not.toContain(ifAny);
  });
  it('of an event that becomes a race once published: the same', async () => {
    expect(await ask('lecture', 'race')).toContain(ofRace[0]);
  });
  it('of a race whose kind was changed to another and saved: its results may still be there, and it says so', async () => {
    const words = await ask('lecture');
    expect(words).toContain(ifAny);
    for (const w of always) expect(words).toContain(w);
  });
  it('of a race that becomes another kind once published: still a race', async () => {
    expect(await ask('race', 'lecture')).toContain(ofRace[0]);
  });
  it('of another event: nothing said as if it were a race', async () => {
    const words = await ask('lecture');
    for (const w of always) expect(words).toContain(w);
    for (const w of ofRace) expect(words).not.toContain(w);
  });
});

describe('a new event whose save got no answer', () => {
  const add = he.calendar.addEvent;
  const own = { kind: 'race', name: 'Race', location: 'Park', description: null, capacity: null };
  let there: Array<Record<string, unknown>> | null;
  const open = async () => {
    render(
      <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><EventSheet open onClose={onClose} onSaved={onSaved} /></NextIntlClientProvider>,
    );
    setName('Race');
    fireEvent.change(document.querySelector(`input[aria-label="${add.locationPlaceholder}"]`)!, { target: { value: 'Park' } });
    await press(add.create);
  };
  beforeEach(() => { there = []; read = () => (there ? json({ events: there }) : null); save = () => null; });
  it('it is there: the form closes, and nothing more is sent', async () => {
    save = () => { there = [{ ...own, date: date()!.value }]; return null; };
    await open();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sent('POST')).toHaveLength(1);
  });
  it('not seen yet: it says that it is not known, and the next press looks before it sends', async () => {
    await open();
    expect(text()).toContain(he.publish.noAnswer);
    expect(onClose).not.toHaveBeenCalled();
    there = [{ ...own, date: date()!.value }];
    await press(add.create);
    expect(sent('POST')).toHaveLength(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('really not there: the next press sends it', async () => {
    await open();
    save = () => json({ event: {} });
    await press(add.create);
    expect(sent('POST')).toHaveLength(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('one just like it from before does not count', async () => {
    save = () => { there = [{ ...own, date: date()!.value, created_at: new Date(Date.now() - 3_600_000).toISOString() }]; return null; };
    await open();
    expect(text()).toContain(he.publish.noAnswer);
    expect(onClose).not.toHaveBeenCalled();
  });
  it('cannot be looked for: nothing more is sent', async () => {
    there = null;
    await open(); await press(add.create);
    expect(sent('POST')).toHaveLength(1);
  });
  it('changed after the lost answer, and the first one is there: it stops once', async () => {
    await open();
    there = [{ ...own, date: date()!.value }];
    setName('Race 2');
    await press(add.create);
    expect(sent('POST')).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    save = () => json({ event: {} });
    await press(add.create);
    expect(sent('POST')[1].body).toMatchObject({ name: 'Race 2' });
  });
  it('refused: the reason, as before', async () => {
    save = () => json({ error: 'no' }, 500);
    await open();
    expect(text()).toContain('no');
    expect(sent('GET')).toHaveLength(0);
  });
});
