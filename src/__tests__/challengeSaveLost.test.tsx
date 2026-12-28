// @vitest-environment happy-dom
// A new item whose save got no answer: the second press made a second one.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ rows: [] as object[], readable: true, posts: 0, lands: true, answers: false }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: () => ({ data: undefined }) }));
vi.mock('@/lib/auth/authed-fetch', () => ({
  authedFetch: async (url: string, init: RequestInit = {}) => {
    if (url !== '/api/admin/challenges') return new Response('{}');
    if (init.method !== 'POST') {
      if (!h.readable) throw new TypeError('offline');
      return new Response(JSON.stringify({ challenges: h.rows }));
    }
    h.posts += 1;
    if (h.lands) h.rows = [...h.rows, { descriptionHe: null, descriptionEn: null, active: true, ...JSON.parse(init.body as string), id: `n${h.posts}` }];
    if (!h.answers) throw new TypeError('offline');
    return new Response('{"ok":true}');
  },
}));
import { ChallengeManager } from '@/components/ChallengeManager';

const t = he.challengeManager as unknown as Record<string, string>;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const text = () => document.body.textContent ?? '';
const button = (name: string) => Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.trim() === name).at(-1)!;
const fields = (type: string) => Array.from(document.querySelectorAll<HTMLInputElement>(`input[type="${type}"]`));
const set = (el: HTMLInputElement, value: string) => fireEvent.change(el, { target: { value } });
const save = async () => { fireEvent.click(button(t.createChallenge)); await flush(); };
const open = async () => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><ChallengeManager /></NextIntlClientProvider>);
  await vi.waitFor(() => expect(button(t.newChallenge)).toBeTruthy());
  await flush();
  fireEvent.click(button(t.newChallenge));
  await vi.waitFor(() => expect(document.querySelectorAll('input:not([type="file"])').length).toBeGreaterThan(2));
  const plain = Array.from(document.querySelectorAll<HTMLInputElement>('input:not([type="file"]):not([type="number"]):not([type="date"])'));
  set(plain[0], 'New one'); set(plain[1], 'New one en');
  set(fields('number')[0], '50'); set(fields('date')[0], '2027-01-01'); set(fields('date')[1], '2027-01-31');
};
beforeEach(() => { Object.assign(h, { rows: [], readable: true, posts: 0, lands: true, answers: false }); });
afterEach(cleanup);

describe('a new one whose save got no answer', () => {
  it('it is there: saved, once', async () => {
    await open(); await save();
    expect(h.posts).toBe(1);
    expect(text()).not.toContain(he.publish.noAnswer);
  });
  it('not read: not known; the next press finds it and sends nothing', async () => {
    await open(); h.readable = false; await save();
    expect(text()).toContain(he.publish.noAnswer);
    h.readable = true; await save();
    expect(h.posts).toBe(1);
    expect(text()).not.toContain(he.publish.noAnswer);
  });
  it('only an older one like it is there: the next press sends', async () => {
    h.rows = [{ id: 'old', nameHe: 'New one', nameEn: 'New one en', descriptionHe: null, descriptionEn: null, metric: 'distance_km', targetValue: 50, scope: 'individual', startDate: '2027-01-01', endDate: '2027-01-31', active: true, icon: 'x', iconUrl: null }];
    h.lands = false; await open(); await save();
    expect(text()).toContain(he.publish.noAnswer);
    h.lands = h.answers = true; await save();
    expect([h.posts, h.rows.length]).toEqual([2, 2]);
  });
});
