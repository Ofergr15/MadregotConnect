// @vitest-environment happy-dom
// A new perk goes to every phone. When its save got no answer the second press made a second one, with a second message.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ perks: [] as Array<Record<string, unknown>>, readable: true, posts: 0, lands: true, answers: false }));
vi.mock('@/lib/auth/authed-fetch', () => ({
  authedFetch: async (_url: string, init: RequestInit = {}) => {
    if (init.method !== 'POST') {
      if (!h.readable) throw new TypeError('offline');
      return new Response(JSON.stringify({ perks: h.perks }));
    }
    h.posts += 1;
    const b = JSON.parse(init.body as string);
    if (h.lands) h.perks = [...h.perks, { id: `p${h.posts}`, descriptionHe: null, descriptionEn: null, discountCode: null, redeemUrl: null, imageUrl: null, active: true, ...b }];
    if (!h.answers) throw new TypeError('offline');
    return new Response(JSON.stringify({ perk: {} }));
  },
}));
import { PerksManager } from '@/components/PerksManager';

const t = he.perksManager as unknown as Record<string, string>;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const text = () => document.body.textContent ?? '';
const button = (name: string) => Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.trim() === name).at(-1)!;
const fields = () => Array.from(document.querySelectorAll<HTMLInputElement>('input:not([type="file"])'));
const save = async () => { fireEvent.click(button(t.createPerk)); await flush(); };
const open = async () => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><PerksManager /></NextIntlClientProvider>);
  await vi.waitFor(() => expect(button(t.newPerk)).toBeTruthy());
  fireEvent.click(button(t.newPerk));
  await vi.waitFor(() => expect(fields().length).toBeGreaterThan(2)); // the sheet's own code loads on its first opening
  ['Shoes', 'Discount', 'Discount en'].forEach((value, i) => fireEvent.change(fields()[i], { target: { value } }));
};

beforeEach(() => { Object.assign(h, { perks: [], readable: true, posts: 0, lands: true, answers: false }); });
afterEach(cleanup);

describe('a new perk whose save got no answer', () => {
  it('it is there: saved, and sent once', async () => {
    await open(); await save();
    expect(h.posts).toBe(1);
    expect(text()).not.toContain(he.publish.noAnswer);
    expect(text()).toContain('Shoes');
  });
  it('cannot be looked for: it says so, and the next press finds it and sends nothing', async () => {
    await open(); h.readable = false; await save();
    expect(text()).toContain(he.publish.noAnswer);
    h.readable = true; await save();
    expect(h.posts).toBe(1);
    expect(text()).not.toContain(he.publish.noAnswer);
  });
  it('an older one just like it does not count', async () => {
    h.perks = [{ id: 'old', sponsorName: 'Shoes', titleHe: 'Discount', titleEn: 'Discount en', descriptionHe: null, descriptionEn: null, discountCode: null, redeemUrl: null, imageUrl: null, active: true, tier: 'all' }];
    h.lands = false; await open(); await save();
    expect(text()).toContain(he.publish.noAnswer);
  });
  it('it never arrived: the next press sends it', async () => {
    h.lands = false; await open(); await save();
    expect(text()).toContain(he.publish.noAnswer);
    h.lands = h.answers = true; await save();
    expect([h.posts, h.perks.length]).toEqual([2, 1]);
  });
});
