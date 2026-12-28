// @vitest-environment happy-dom
// A club update can go to every phone. When publishing got no answer the second press published it again.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({ REQUEST_TIMEOUT_MS: 1000, useApi: () => h.value, apiHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }), usePathname: () => '/updates' }));
vi.mock('@/components/club-updates/UpdateComposer', () => ({
  UpdateComposer: ({ onSubmit }: { onSubmit: (v: object) => Promise<void> }) => {
    const press = async () => { try { await onSubmit({ body: 'Track moved', imageUrl: null, breaking: true, pinned: false }); ends.push('ok'); } catch (e) { ends.push((e as Error).message); } };
    return <button type="button" onClick={press}>send it</button>;
  },
}));
vi.mock('@/components/club-updates/UpdatePost', () => ({
  UpdatePost: ({ update: u, onReact }: { update: { id: string; reactions: object[] }; onReact: (e: string) => void }) => (
    <button type="button" data-react={u.id} onClick={() => onReact('👏')}>{JSON.stringify(u.reactions)}</button>
  ),
}));
const ends: string[] = [];
import UpdatesPage from '@/app/(app)/updates/page';

const update = (id: string, body = 'Track moved') => ({
  id, author: { id: 'a', name: 'Writer', avatarUrl: null, role: 'admin' }, body, imageUrl: null, breaking: true, pinned: false, topicId: null,
  createdAt: new Date().toISOString(), editedAt: null, reactions: [],
});
// An older update with the very same words is not the new one.
let there: object[], posts: number, reads: boolean;
const press = () => act(async () => { fireEvent.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'send it')!); await new Promise((r) => setTimeout(r, 20)); });
beforeEach(() => {
  ends.length = 0; there = [update('old')]; posts = 0; reads = true;
  h.value = { data: { enabled: true, admin: true, canWrite: true, me: 'a', updates: [update('old')] }, mutate: async (f?: (d: unknown) => unknown) => { if (f) h.value.data = f(h.value.data); } };
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { posts += 1; throw new TypeError('offline'); }
    if (!reads) throw new TypeError('offline');
    return new Response(JSON.stringify({ updates: there }));
  }));
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><UpdatesPage /></NextIntlClientProvider>);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('an update whose publish got no answer', () => {
  it('it is in the stream: published, once', async () => {
    there = [update('new'), update('old')];
    await press();
    expect([ends, posts]).toEqual([['ok'], 1]);
  });
  it('the stream was not read: not known, and the next press finds it and sends nothing', async () => {
    reads = false; await press();
    reads = true; there = [update('new'), update('old')]; await press();
    expect([ends, posts]).toEqual([[he.publish.noAnswer, 'ok'], 1]);
  });
  it('only the older one with these words is there: not known, and the next press sends', async () => {
    await press(); await press();
    expect(posts).toBe(2);
  });
});

describe('a reaction whose answer was lost', () => {
  const mine = [{ emoji: '👏', count: 1, mine: true }];
  const shown = () => (h.value.data as { updates: Array<{ reactions: object[] }> }).updates[0].reactions;
  const tap = () => act(async () => { fireEvent.click(document.querySelector('[data-react="old"]')!); await new Promise((r) => setTimeout(r, 20)); });
  it('it arrived: shown as it is on the server', async () => {
    there = [{ ...update('old'), reactions: mine }];
    await tap();
    expect([shown(), posts]).toEqual([mine, 1]);
  });
  it('it did not: taken back', async () => {
    await tap();
    expect([shown(), posts]).toEqual([[], 1]);
  });
  it('not read: the next tap reads first, and does not take off the one that arrived', async () => {
    reads = false; await tap();
    expect(shown()).toEqual([]);
    await tap();
    expect(posts).toBe(1);
    reads = true; there = [{ ...update('old'), reactions: mine }]; await tap();
    expect([shown(), posts]).toEqual([mine, 1]);
  });
});
