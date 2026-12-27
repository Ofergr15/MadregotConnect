// @vitest-environment happy-dom
// The Podium cart saves itself, whole. Two saves at once could land in the wrong order and take out the item just added
// while the screen said "saved". They go one after another. The page itself; the server is a stub.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { saveQueue } from '@/lib/podium/save-queue';

const PRODUCT = { id: 'p1', sku: 1, barcode: '1', name: 'Gel', dept: 'nutrition', url: null, imageUrl: null, price: 10, regularPrice: null, deal: null, hidden: false, unavailable: false, checkedAt: null, sort: 1 };
const ROUND = { id: 'r1', title: 'Nov', audience: 'all', audienceIds: [], opensAt: '2026-11-01T00:00:00Z', locksAt: '2099-01-01T00:00:00Z', budget: 600, state: 'open' };
const BASE = { staff: false, round: ROUND, products: [PRODUCT], order: null, forOthers: true, people: [{ id: 'a2', name: 'Runner B', submitted: false, total: 0, budget: 600 }], groups: [] };
const DATA = { ...BASE, target: { kind: 'me', id: 'a1', name: null } };
const DATA_B = { ...BASE, target: { kind: 'person', id: 'a2', name: 'Runner B' } };
vi.mock('@/lib/api', () => ({ REQUEST_TIMEOUT_MS: 20_000, apiHeaders: async () => ({}), useApi: (url: string) => ({ data: url.includes('for=a2') && !loadingB ? DATA_B : DATA, mutate: async () => undefined, isLoading: false }) }));
import PodiumOrderPage from '@/app/(app)/dashboard/store/podium/page';

/** The other person's cart did not come yet: the page still has the first one's. */
let loadingB = false;
type Put = { items: Record<string, number>; submit: boolean; basedOn?: string | null; answer: (status?: number, body?: object) => Promise<void> };
let puts: Put[];
const flush = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
const plus = async () => { fireEvent.click(document.querySelector(`button[aria-label="${he.podiumParts.oneMore}"]`)!); await flush(); };
const button = (t: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(t))!;
const text = () => document.body.textContent ?? '';

beforeEach(async () => {
  vi.useFakeTimers(); puts = []; loadingB = false;
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; });
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('fetch', (_u: string, init: { body: string; signal: AbortSignal }) => new Promise<Response>((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('no answer', 'TimeoutError')));
    const { items, submit, basedOn } = JSON.parse(init.body);
    puts.push({ items, submit, basedOn, answer: async (status = 200, body?: object) => {
      resolve(new Response(JSON.stringify(body ?? (status === 200 ? { order: { id: 'o1', items, submittedAt: submit ? '2026-11-02T00:00:00Z' : null, approval: 'none', updatedAt: 'x', editedByClub: false } } : { error: 'x' })), { status }));
      await flush();
    } });
  }));
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><PodiumOrderPage /></NextIntlClientProvider>);
  await flush();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('the cart on the page', () => {
  it('the next save waits for the slow one, and only the newest waiting one goes', async () => {
    await plus(); await wait(700);
    await plus(); await wait(700);
    await plus(); await wait(700);
    expect(puts.map((p) => p.items)).toEqual([{ p1: 1 }]);
    await puts[0].answer();
    expect(puts.map((p) => p.items)).toEqual([{ p1: 1 }, { p1: 3 }]);
    await puts[1].answer();
    expect(puts).toHaveLength(2);
  });
  it('a failed save, or one with no answer, does not hold up the next', async () => {
    await plus(); await wait(700);
    await plus(); await wait(700);
    await puts[0].answer(500);
    expect(puts[1].items).toEqual({ p1: 2 });
    await plus(); await wait(700);
    await wait(20_000);
    expect(puts[2].items).toEqual({ p1: 3 });
  });
  it('sending waits its turn too, and goes with the whole cart', async () => {
    await plus(); await wait(700);
    await plus();
    fireEvent.click(button('העגלה שלי')); await flush();
    fireEvent.click(button('שליחת ההזמנה')); await flush();
    expect(puts).toHaveLength(1);
    await puts[0].answer();
    expect(puts[1]).toMatchObject({ items: { p1: 2 }, submit: true });
    await puts[1].answer();
    expect(text()).toContain('ההזמנה בוצעה');
  });
});

describe('switching to another person before the answer', () => {
  const pick = async (name: string) => { fireEvent.click(button('מזמין עבור')); await flush(); await wait(50); fireEvent.click(Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.includes(name)).at(-1)!); await flush(); await wait(50); };
  it('a save that failed meanwhile: coming back shows that cart, and says it was not saved', async () => {
    await plus(); await plus(); await wait(700);
    await pick('Runner B');
    await puts[0].answer(500);
    expect(text()).not.toContain('לא נשמר');
    await pick('אני');
    expect(text()).toContain('לא נשמר. נסו שוב.');
    fireEvent.click(button('שליחת ההזמנה')); await flush();
    expect(puts[1]).toMatchObject({ items: { p1: 2 }, submit: true });
    await puts[1].answer();
    expect(text()).toContain('ההזמנה בוצעה');
  });
  it('back before the other cart came: the failed save is still said', async () => {
    await plus(); await wait(700);
    loadingB = true;
    await pick('Runner B');
    await puts[0].answer(500);
    await pick('אני');
    expect(text()).toContain('לא נשמר. נסו שוב.');
  });
  it('a send that ends meanwhile does not close the other person\'s cart', async () => {
    await plus();
    fireEvent.click(button('העגלה שלי')); await flush();
    fireEvent.click(button('שליחת ההזמנה')); await flush();
    await pick('Runner B');
    await puts[0].answer();
    expect(text()).not.toContain('ההזמנה בוצעה');
    expect(document.querySelector(`button[aria-label="${he.podiumParts.oneMore}"]`)).not.toBeNull(); // the products are still there
  });
  it('a save that went through leaves nothing to say', async () => {
    await plus(); await wait(700);
    await pick('Runner B');
    await puts[0].answer();
    await pick('אני');
    expect(text()).not.toContain('לא נשמר');
  });
});

describe('an emptied cart that was not saved', () => {
  it('says so, in the shop and in the cart, and can be saved again', async () => {
    await plus(); await wait(700); await puts[0].answer();
    fireEvent.click(document.querySelector(`button[aria-label="${he.podiumParts.fewer}"]`)!); await flush(); await wait(700);
    await puts[1].answer(500);
    expect(text()).toContain('לא נשמר');
    fireEvent.click(button('לעגלה')); await flush();
    expect(text()).toContain('העגלה ריקה');
    expect(text()).toContain('לא נשמר. נסו שוב.');
    fireEvent.click(button('לשמור שוב')); await flush();
    expect(puts[2].items).toEqual({});
    await puts[2].answer();
    expect(text()).not.toContain('לא נשמר');
  });
});

describe('the order was changed elsewhere', () => {
  const NOTE = 'ההזמנה השתנתה בינתיים ממקום אחר';
  const saved = (items: object, updatedAt = 't2') => ({ error: 'changed', order: { id: 'o1', items, submittedAt: null, approval: 'none', updatedAt, editedByClub: true } });
  it('the saved cart shows with a note, and the one from here can be saved over it', async () => {
    await plus(); await wait(700);
    expect(puts[0].basedOn).toBeNull();
    await puts[0].answer(); // now `x`
    await plus(); await wait(700);
    expect(puts[1].basedOn).toBe('x');
    await puts[1].answer(409, saved({ p1: 7 }));
    expect(text()).toContain(NOTE);
    expect(button('העגלה שלי').textContent).toContain('7');
    expect(puts).toHaveLength(2);
    fireEvent.click(button('לשמור את העגלה מכאן')); await flush();
    expect(puts[2]).toMatchObject({ items: { p1: 2 }, basedOn: 't2', submit: false });
    await puts[2].answer();
    expect(text()).not.toContain(NOTE);
  });
  it('the saved one can be kept: nothing is sent', async () => {
    await plus(); await wait(700);
    await puts[0].answer(409, saved({ p1: 7 }));
    fireEvent.click(button('להשאיר את השמורה')); await flush(); await wait(700);
    expect(text()).not.toContain(NOTE);
    expect(puts).toHaveLength(1);
  });
  it('a tap still waiting is in the cart that can be taken back, and is not sent by itself', async () => {
    await plus(); await wait(700);
    await plus();
    await puts[0].answer(409, saved({ p1: 7 }));
    await wait(700);
    expect(puts).toHaveLength(1);
    fireEvent.click(button('לשמור את העגלה מכאן')); await flush();
    expect(puts[1].items).toEqual({ p1: 2 });
  });
  it('found while in the shop: the cart opens with the note, and a tap changes and saves nothing until one is chosen', async () => {
    await plus(); await wait(700);
    await puts[0].answer(409, saved({ p1: 7 }));
    expect(button('שליחת ההזמנה')).toBeUndefined();
    const stepper = () => document.querySelector<HTMLButtonElement>(`button[aria-label="${he.podiumParts.fewer}"]`)!;
    expect(text()).toContain('סה״כ משוער'); // the cart view
    expect(stepper().disabled).toBe(true);
    fireEvent.click(button('מוצרים')); await flush(); // back in the shop: still said, above the products
    expect(text().indexOf(NOTE)).toBeGreaterThan(-1);
    expect(text().indexOf(NOTE)).toBeLessThan(text().indexOf('Gel'));
    expect(button('לעגלה').textContent).toContain('לא נשמר');
    fireEvent.click(stepper()); await flush(); await wait(700);
    expect(document.querySelector(`button[aria-label="${he.podiumParts.oneMore}"]`)).toBeNull();
    expect(puts).toHaveLength(1);
    fireEvent.click(button('להשאיר את השמורה')); await flush();
    expect(button('לעגלה').textContent).not.toContain('לא נשמר');
    await plus(); await wait(700);
    expect(puts[1]).toMatchObject({ items: { p1: 8 }, basedOn: 't2' });
  });
  it('going to another person before choosing does not lose the cart from here', async () => {
    const pick = async (name: string) => { fireEvent.click(button('מזמין עבור')); await flush(); await wait(50); fireEvent.click(Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.includes(name)).at(-1)!); await flush(); await wait(50); };
    await plus(); await wait(700);
    await puts[0].answer(409, saved({ p1: 7 }));
    await pick('Runner B');
    expect(text()).not.toContain(NOTE);
    await pick('אני');
    expect(text()).toContain(NOTE);
    fireEvent.click(button('לשמור את העגלה מכאן')); await flush();
    expect(puts[1].items).toEqual({ p1: 1 });
  });
  it('our own save whose answer was lost is no change made elsewhere', async () => {
    await plus(); await wait(700);
    await puts[0].answer(500);
    await plus(); await wait(700);
    await puts[1].answer(409, saved({ p1: 1 }));
    expect(puts[2]).toMatchObject({ items: { p1: 2 }, basedOn: 't2' });
    await puts[2].answer();
    expect(text()).not.toContain(NOTE);
  });
  it('a cart kept after a failed save does not go over a newer one unseen', async () => {
    fireEvent.click(document.querySelector(`button[aria-label="${he.podiumParts.oneMore}"]`)!); await flush(); await wait(700);
    fireEvent.click(button('מזמין עבור')); await flush(); await wait(50); fireEvent.click(button('Runner B')); await flush(); await wait(50);
    await puts[0].answer(409, saved({ p1: 7 }));
    fireEvent.click(button('מזמין עבור')); await flush(); await wait(50); fireEvent.click(button('אני')); await flush(); await wait(50);
    expect(text()).toContain('לא נשמר. נסו שוב.');
    fireEvent.click(button('שליחת ההזמנה')); await flush();
    expect(puts[1].basedOn).toBeNull();
    await puts[1].answer(409, saved({ p1: 7 }));
    expect(text()).toContain(NOTE);
    expect(text()).not.toContain('ההזמנה בוצעה');
  });
});

describe('the queue', () => {
  it('a send never gives way, and one cart does not replace another', async () => {
    const add = saveQueue(); const ran: string[] = [];
    const go = (name: string) => async () => { ran.push(name); return true; };
    const all = [add('a', false, go('a1')), add('a', true, go('a-send')), add('b', false, go('b1')), add('a', false, go('a2'))];
    expect(await Promise.all(all)).toEqual(['replaced', true, true, true]);
    expect(ran).toEqual(['a-send', 'b1', 'a2']);
  });
});
