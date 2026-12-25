// @vitest-environment happy-dom
// Personal details: nothing can be saved before they were read, a save carries only what was changed, and a refused value
// is said beside its field. Synthetic people only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    ['a failure', { status: 500, body: {} }, he.manageMembersSheets.saveFailed],
    ['a 200 that does not show the value', { status: 200, body: { athlete: { name: 'Synthetic Member' } } }, he.manageMembersSheets.saveFailed],
    ['a 200 that kept the old value', { status: 200, body: { athlete: { phone: '0500000000' } } }, he.manageMembersSheets.saveFailed],
  ])('%s: the sheet stays with what was typed', async (_name, answer, words) => {
    h.answer = answer;
    await open();
    await type('pi-phone', phone, '0511111111');
    await vi.waitFor(() => expect(alerts()).toEqual([words]));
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
