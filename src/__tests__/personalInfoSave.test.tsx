// @vitest-environment happy-dom
// Personal details: nothing can be saved before they were read, a save carries only what was changed, and a refused value
// is said beside its field. Synthetic people only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({
  read: 200, answer: null as null | { status: number; body: Record<string, unknown> }, puts: [] as Array<Record<string, unknown>>,
  stored: {
    name: 'Synthetic Member', birthDate: '1990-01-02', gender: 'male', shoeSize: '42', shirtSize: 'M', pantsSize: 'M', tightsSize: 'S',
    socksSize: '39-42', phone: '0500000000', discoverable: true, heightCm: 175, weightKg: 70,
  } as Record<string, unknown>,
}));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
import { PersonalInfo } from '@/components/PersonalInfo';

beforeEach(() => {
  h.read = 200; h.puts = []; h.answer = null;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { method?: string; body?: string }) => {
    if (init?.method !== 'PUT') return new Response(JSON.stringify(h.read === 200 ? { athlete: h.stored } : { error: 'x' }), { status: h.read });
    h.puts.push(JSON.parse(init.body!));
    const a = h.answer ?? { status: 200, body: { athlete: h.puts[h.puts.length - 1] } }; // a good save answers with what it kept
    return new Response(JSON.stringify(a.body), { status: a.status });
  }));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

const w = he.settings;
const row = (id: string) => document.getElementById(id);
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
const click = async (find: () => Element | null | undefined) => {
  await vi.waitFor(() => expect(find()).toBeTruthy());
  await act(async () => { fireEvent.click(find()!); });
};
const open = async () => {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><PersonalInfo athleteId="a1" /></NextIntlClientProvider>); });
};
const type = async (id: string, find: () => Element | null, value: string) => {
  await click(() => row(id));
  await vi.waitFor(() => expect(find()).toBeTruthy());
  await act(async () => { fireEvent.change(find()!, { target: { value } }); });
  await click(() => button(w.saveChanges));
};
const phone = () => document.querySelector('input[type="tel"]');
// A closed sheet stays in the page until its closing animation ends, and here no animation ever ends: go by its state.
const phoneSheet = () => phone()?.closest('[role="dialog"]')?.getAttribute('data-state') ?? 'gone';

describe('before the details were read', () => {
  it('a failed read shows no form, and trying again brings it', async () => {
    h.read = 500;
    await open();
    await vi.waitFor(() => expect(document.body.textContent).toContain(w.personalInfoLoadFailed));
    expect(row('pi-phone')).toBeNull();
    expect(document.querySelector('[role="switch"]')).toBeNull();
    h.read = 200;
    await click(() => button(he.loadError.retry));
    await vi.waitFor(() => expect(row('pi-phone')?.textContent).toContain('0500000000'));
    expect(h.puts).toEqual([]);
  });
});

describe('a save carries only what was changed', () => {
  it('the phone alone', async () => {
    await open();
    await type('pi-phone', phone, ' 0511111111 ');
    await vi.waitFor(() => expect(h.puts).toEqual([{ id: 'a1', phone: '0511111111' }]));
  });
  it('the member search switch alone', async () => {
    await open();
    await click(() => document.querySelector('[role="switch"]'));
    await vi.waitFor(() => expect(h.puts).toEqual([{ id: 'a1', discoverable: false }]));
  });
  it('clearing the phone on purpose still clears it', async () => {
    await open();
    await type('pi-phone', phone, '');
    await vi.waitFor(() => expect(h.puts).toEqual([{ id: 'a1', phone: null }]));
  });
  it('nothing changed: nothing is sent', async () => {
    await open();
    await click(() => row('pi-phone'));
    await click(() => button(w.saveChanges));
    expect(h.puts).toEqual([]);
  });
});

describe('a refused value is said beside its field', () => {
  const alerts = () => Array.from(document.querySelectorAll('[role="alert"]')).map((e) => e.textContent);
  const metric = () => document.querySelector('input[inputmode="numeric"], input[inputmode="decimal"]');

  it('a height out of range is not sent, and the sheet stays', async () => {
    await open();
    await type('pi-height', metric, '17');
    expect(alerts()).toEqual([w.heightInvalid]);
    expect(metric()).toBeTruthy();
    expect(h.puts).toEqual([]);
  });
  it('a weight with a comma is a number', async () => {
    await open();
    await type('pi-weight', metric, '72,5');
    await vi.waitFor(() => expect(h.puts).toEqual([{ id: 'a1', weightKg: 72.5 }]));
  });
  it.each([
    ['a refusal', { status: 400, body: {} }, w.valueRefused],
    ['a name rule only the server knows', { status: 400, body: { code: 'not-latin' } }, w.nameEnglishOnly],
    ['a failure', { status: 500, body: {} }, he.manageMembersSheets.saveFailed, 2000], // what is stored is read twice, two seconds apart, first
    ['a 200 that does not show the value', { status: 200, body: { athlete: { name: 'Synthetic Member' } } }, he.manageMembersSheets.saveFailed],
    ['a 200 that kept the old value', { status: 200, body: { athlete: { phone: '0500000000' } } }, he.manageMembersSheets.saveFailed],
  ] as Array<[string, { status: number; body: Record<string, unknown> }, string, number?]>)('%s: the sheet stays with what was typed', async (_name, answer, words, after = 0) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    h.answer = answer;
    await open();
    await type('pi-phone', phone, '0511111111');
    await pass(0);
    if (after) { await pass(after - 1); expect(alerts()).toEqual([]); await pass(1); }
    expect(alerts()).toEqual([words]);
    expect((phone() as HTMLInputElement).value).toBe('0511111111');
    expect(phoneSheet()).toBe('open');
  });
  it('a good save closes the sheet and shows the new value', async () => {
    h.answer = { status: 200, body: { athlete: { phone: '0511111111' } } };
    await open();
    await type('pi-phone', phone, '0511111111');
    await vi.waitFor(() => expect(row('pi-phone')?.textContent).toContain('0511111111'));
    await vi.waitFor(() => expect(['closed', 'gone']).toContain(phoneSheet()));
    expect(alerts()).toEqual([]);
  });
});

describe('a save whose answer was lost', () => {
  const alerts = () => Array.from(document.querySelectorAll('[role="alert"]')).map((e) => e.textContent ?? '');
  const toggle = () => document.querySelector('[role="switch"]');
  const hr = () => document.querySelectorAll('[role="switch"]')[1];
  const on = (s: Element | null | undefined) => s?.getAttribute('aria-checked');
  /** The clock is the test's from here on; `pass` lets that many milliseconds go by. */
  const stopClock = () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); };
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const press = async (find: () => Element | null | undefined) => { await act(async () => { fireEvent.click(find()!); }); await pass(0); };
  const gets = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method !== 'PUT').length;
  const known = h.stored;
  /** The next saves: do they arrive, and what comes back (null = no answer at all). Reads answer with what is stored. */
  let arrives = true, back: null | Response | Promise<Response> = null, reads: boolean | 'never' = true;
  beforeEach(() => {
    h.stored = { ...known, hrTracePublic: true }; arrives = true; back = null; reads = true;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { method?: string; body?: string }) => {
      if (init?.method !== 'PUT') {
        if (reads === 'never') return new Promise<Response>(() => {});
        if (!reads) throw new TypeError('offline');
        return new Response(JSON.stringify({ athlete: h.stored }));
      }
      const { id, ...sent } = JSON.parse(init.body!);
      h.puts.push({ id, ...sent });
      if (arrives) Object.assign(h.stored, sent);
      if (!back) throw new TypeError('lost');
      return back;
    }));
  });
  afterEach(() => { vi.useRealTimers(); h.stored = known; });

  it.each<[string, () => Response | null]>([
    ['no answer', () => null], ['a 502', () => new Response('x', { status: 502 })], ['a 200 nobody can read', () => new Response('<html>')],
  ])('%s, but it was saved: the switch shows what is stored', async (_name, answer) => {
    back = answer();
    await open();
    await click(toggle);
    await vi.waitFor(() => expect(toggle()?.getAttribute('aria-checked')).toBe('false'));
    await vi.waitFor(() => expect((toggle() as HTMLButtonElement).disabled).toBe(false));
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    expect(alerts()).toEqual([]);
    await click(toggle);
    await vi.waitFor(() => expect(h.puts.map((p) => p.discoverable)).toEqual([false, true]));
  });

  it('it was not saved: read twice, two seconds apart, and only then the switch goes back and says so', async () => {
    arrives = false;
    await open();
    stopClock();
    const before = gets();
    await press(toggle);
    await pass(1900);
    expect(alerts()).toEqual([]);
    expect((toggle() as HTMLButtonElement).disabled).toBe(true);
    expect(gets()).toBe(before + 1);
    await pass(200);
    expect(gets()).toBe(before + 2);
    expect(alerts()).toEqual([he.manageMembersSheets.saveFailed]);
    expect(on(toggle())).toBe('true');
  });

  it('the server was still writing it: the second read finds it, and nothing says it failed', async () => {
    arrives = false;
    h.stored.discoverable = false;
    await open();
    stopClock();
    await press(toggle);
    h.stored.discoverable = true;
    await pass(2100);
    expect(on(toggle())).toBe('true');
    expect(alerts()).toEqual([]);
  });

  it('old on the first read and no second one: not known', async () => {
    arrives = false;
    await open();
    stopClock();
    await press(toggle);
    reads = false;
    await pass(2100);
    expect(alerts().join()).toContain(he.profile.connectionUnknown);
    expect(toggle()).toBeNull();
  });

  it('a read that never ends stops after ten seconds; a slow save is not cut', async () => {
    let lose!: (e: Error) => void;
    back = new Promise<Response>((_ok, no) => { lose = no; });
    await open();
    stopClock();
    await press(toggle);
    await pass(60_000);
    expect(on(toggle())).toBe('false');
    expect(alerts()).toEqual([]);
    reads = 'never';
    await act(async () => { lose(new TypeError('lost')); });
    await pass(9_900);
    expect(alerts()).toEqual([]);
    await pass(200);
    expect(alerts().join()).toContain(he.profile.connectionUnknown);
  });

  describe('the heart-rate switch', () => {
    it.each<[string, () => Response | null]>([
      ['no answer', () => null], ['a 503', () => new Response('{}', { status: 503 })], ['a 200 nobody can read', () => new Response('<html>')],
    ])('%s, but it was saved: it shows what is stored', async (_name, answer) => {
      back = answer();
      await open();
      stopClock();
      await press(hr);
      expect(on(hr())).toBe('false');
      expect((hr() as HTMLButtonElement).disabled).toBe(false);
      expect(document.body.textContent).not.toContain(w.hrTracePublicError);
      await press(hr);
      expect(h.puts.map((p) => p.hrTracePublic)).toEqual([false, true]);
    });

    it('it was not saved: back after the second read, and says so', async () => {
      arrives = false;
      await open();
      stopClock();
      await press(hr);
      await pass(1900);
      expect(document.body.textContent).not.toContain(w.hrTracePublicError);
      await pass(200);
      expect(on(hr())).toBe('true');
      expect(document.body.textContent).toContain(w.hrTracePublicError);
    });

    /** The row that stands where the switch was; pressing it reads again. */
    const row = () => [...document.querySelectorAll('[role="button"]')].find((r) => r.textContent?.includes(w.hrTracePublic));

    it('it cannot be read after a save: no switch of it, the rest stays, and trying again brings what is stored', async () => {
      await open();
      reads = false;
      await click(hr);
      await vi.waitFor(() => expect(row()?.textContent).toContain(he.profile.connectionUnknown));
      expect(hr()).toBeUndefined();
      expect(toggle()).toBeTruthy();
      reads = true;
      await click(row);
      await vi.waitFor(() => expect(on(hr())).toBe('false'));
      expect(row()).toBeUndefined();
    });

    it('the server says it was not read: no switch, "couldn\'t check", and the rest can be edited', async () => {
      Object.assign(h.stored, { hrTracePublic: null, hrTraceUnread: true });
      await open();
      expect(row()?.textContent).toContain(he.profile.connectionUnknown);
      expect(row()?.textContent).toContain(he.loadError.retry);
      expect(hr()).toBeUndefined();
      Object.assign(h.stored, { hrTracePublic: false, hrTraceUnread: undefined });
      await click(row);
      await vi.waitFor(() => expect(on(hr())).toBe('false'));
    });

    it('not in the database yet: no row, as before', async () => {
      h.stored.hrTracePublic = null;
      await open();
      expect(hr()).toBeUndefined();
      expect(document.body.textContent).not.toContain(w.hrTracePublic);
    });

    it('a refusal is clear: back at once, with no read', async () => {
      arrives = false;
      back = new Response('{}', { status: 403 });
      await open();
      stopClock();
      const before = gets();
      await press(hr);
      expect(on(hr())).toBe('true');
      expect(document.body.textContent).toContain(w.hrTracePublicError);
      expect(gets()).toBe(before);
    });

    it('a good save', async () => {
      back = new Response(JSON.stringify({ athlete: { hrTracePublic: false, hrTraceSaved: true } }));
      await open();
      await click(hr);
      await vi.waitFor(() => expect(document.body.textContent).toContain(w.saved));
      expect(on(hr())).toBe('false');
    });
  });

  it('it cannot be read either: no switch is shown, and trying again brings what is stored', async () => {
    await open();
    reads = false;
    await click(toggle);
    await vi.waitFor(() => expect(alerts().join()).toContain(he.profile.connectionUnknown));
    expect(toggle()).toBeNull();
    reads = true;
    await click(() => button(he.loadError.retry));
    await vi.waitFor(() => expect(toggle()?.getAttribute('aria-checked')).toBe('false'));
    expect(alerts()).toEqual([]);
  });

  it('a text whose fate is not known stays in its sheet, and the old value is sent when it is chosen again', async () => {
    await open();
    reads = false;
    await type('pi-phone', phone, '0511111111');
    await vi.waitFor(() => expect(alerts()).toEqual([he.profile.connectionUnknown]));
    expect((phone() as HTMLInputElement).value).toBe('0511111111');
    await act(async () => { fireEvent.change(phone()!, { target: { value: '0500000000' } }); });
    back = new Response(JSON.stringify({ athlete: { phone: '0500000000' } }));
    await click(() => button(w.saveChanges));
    await vi.waitFor(() => expect(h.puts.map((p) => p.phone)).toEqual(['0511111111', '0500000000']));
    await vi.waitFor(() => expect(row('pi-phone')?.textContent).toContain('0500000000'));
  });

  it('a refusal is clear: the switch goes back with no second read', async () => {
    arrives = false;
    back = new Response('{}', { status: 403 });
    await open();
    const before = vi.mocked(fetch).mock.calls.length;
    await click(toggle);
    await vi.waitFor(() => expect(alerts()).toEqual([he.manageMembersSheets.saveFailed]));
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    expect(vi.mocked(fetch).mock.calls.length).toBe(before + 1);
  });

  const slow = () => { let done!: (r: Response) => void; back = new Promise<Response>((ok) => { done = ok; }); return done; };
  const height = () => document.querySelector('input[inputmode="numeric"]') as HTMLInputElement;

  it('text typed in another sheet while a slow save runs is not cleared by it', async () => {
    const done = slow();
    await open();
    await type('pi-phone', phone, '0511111111');
    await act(async () => { fireEvent.keyDown(phone()!, { key: 'Escape' }); });
    await click(() => row('pi-height'));
    await vi.waitFor(() => expect(height()).toBeTruthy());
    await act(async () => { fireEvent.change(height(), { target: { value: '181' } }); });
    await act(async () => { done(new Response(JSON.stringify({ athlete: { phone: '0511111111' } }))); });
    await vi.waitFor(() => expect(row('pi-phone')?.textContent).toContain('0511111111'));
    expect(height().value).toBe('181');
  });

  it('text typed in the same sheet meanwhile stays, and so does the sheet', async () => {
    const done = slow();
    await open();
    await type('pi-phone', phone, '0511111111');
    await act(async () => { fireEvent.change(phone()!, { target: { value: '0522222222' } }); });
    await act(async () => { done(new Response(JSON.stringify({ athlete: { phone: '0511111111' } }))); });
    await vi.waitFor(() => expect(document.body.textContent).toContain(w.saved));
    expect((phone() as HTMLInputElement).value).toBe('0522222222');
    expect(phoneSheet()).toBe('open');
  });
});
