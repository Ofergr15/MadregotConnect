// @vitest-environment happy-dom
/**
 * @mentions on the web (task 249): the autocomplete's pure rules, the combobox (keyboard picks
 * without sending), the chat's room-only list, and tags rendered as @Name instead of the token.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { detectMentionQuery, filterCandidates, insertMention, moveHighlight } from '@/lib/feed/mention-input';
import { parseMentions } from '@/lib/feed/mentions';
import { roomCandidates } from '@/lib/group-chat/web';
import { FEATURES } from '@/lib/features/flags';

let discoverAsked = false;
vi.mock('@/lib/api', () => ({
  useApi: (key: string | null) => { if (key) discoverAsked = true; return { data: undefined, error: undefined, isLoading: false, isStale: false, mutate: vi.fn() }; },
}));
import { MentionTextarea } from '@/components/MentionTextarea';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; discoverAsked = false; });

const DANA = { id: '11111111-1111-1111-1111-111111111111', name: 'Dana Levi', avatarUrl: null };
const DANI = { id: '22222222-2222-2222-2222-222222222222', name: 'Dani Cohen', avatarUrl: null };
const ME = { id: '33333333-3333-3333-3333-333333333333', name: 'Dan Me', avatarUrl: null };

describe('autocomplete rules', () => {
  it('opens on "@" at a word start only (an email never opens it)', () => {
    expect(detectMentionQuery('hi @da', 6)).toEqual({ query: 'da', start: 3 });
    expect(detectMentionQuery('@', 1)).toEqual({ query: '', start: 0 });
    expect(detectMentionQuery('mail a@b.com', 12)).toBeNull();
    expect(detectMentionQuery('hi @dana levi', 13)).toBeNull(); // a space closed it
    expect(detectMentionQuery('@[Dana](x) ', 11)).toBeNull();
  });
  it('inserts the id token the server parses, cursor after it', () => {
    const r = insertMention('hi @da!', 3, 2, DANA);
    expect(r.value).toBe(`hi @[Dana Levi](${DANA.id}) !`);
    expect(parseMentions(r.value)).toEqual([{ athleteId: DANA.id, name: 'Dana Levi', raw: `@[Dana Levi](${DANA.id})` }]);
    expect(r.cursor).toBe(3 + `@[Dana Levi](${DANA.id})`.length + 1);
    // A bracket in a name can't break the token.
    expect(parseMentions(insertMention('@', 0, 0, { id: DANA.id, name: 'Da[n]a' }).value)[0].name).toBe('Dana');
  });
  it('never offers the person typing; no duplicates; max 5', () => {
    expect(filterCandidates([DANA, DANI, ME, DANA], 'dan', ME.id).map((c) => c.id)).toEqual([DANA.id, DANI.id]);
    expect(filterCandidates(Array.from({ length: 9 }, (_, i) => ({ id: `id${i}`, name: `N${i}`, avatarUrl: null })), '', null)).toHaveLength(5);
  });
  it('arrow keys wrap', () => {
    expect(moveHighlight(0, 'ArrowUp', 3)).toBe(2);
    expect(moveHighlight(2, 'ArrowDown', 3)).toBe(0);
    expect(moveHighlight(4, 'x', 2)).toBe(1);
  });
  it('the room list: names without the role suffix, no AI coach, no nameless users', () => {
    expect(roomCandidates({
      a: { user: { id: DANA.id, name: 'Dana Levi · מאמן', image: 'https://x/a.png' } },
      b: { user: { id: 'aicoach', name: 'AI' } },
      c: { user: { id: 'z', name: '' } },
    })).toEqual([{ id: DANA.id, name: 'Dana Levi', avatarUrl: 'https://x/a.png' }]);
    expect(roomCandidates(null)).toEqual([]);
  });
  it('the chat autocomplete flag exists and is off by default', () => {
    expect(FEATURES.chat_mentions.defaultEnabled).toBe(false);
  });
});

function Harness({ onSend, candidates }: { onSend: () => void; candidates?: typeof DANA[] }) {
  const [v, setV] = useState('');
  return (
    <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
      <MentionTextarea value={v} onChange={setV} viewerId={ME.id} candidates={candidates}
        onKeyDown={(e) => { if (e.key === 'Enter') onSend(); }} />
      <output data-testid="v">{v}</output>
    </NextIntlClientProvider>
  );
}

async function type(el: HTMLTextAreaElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, text);
    el.setSelectionRange(text.length, text.length);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const key = async (el: HTMLElement, k: string) => { await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }); };

describe('the combobox', () => {
  it('room candidates only (no roster read); ↓ + Enter picks the second and does NOT send', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const onSend = vi.fn();
    await act(async () => { root!.render(<Harness onSend={onSend} candidates={[DANA, DANI, ME]} />); });
    const ta = host.querySelector('textarea')!;
    await type(ta, 'hey @da');
    expect(discoverAsked).toBe(false);
    const opts = host.querySelectorAll('[role="option"]');
    expect([...opts].map((o) => o.querySelector('span[dir]')?.textContent)).toEqual(['Dana Levi', 'Dani Cohen']);
    expect(ta.getAttribute('aria-expanded')).toBe('true');
    await key(ta, 'ArrowDown');
    expect(host.querySelectorAll('[role="option"]')[1].getAttribute('aria-selected')).toBe('true');
    await key(ta, 'Enter');
    expect(onSend).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="v"]')?.textContent).toBe(`hey @[Dani Cohen](${DANI.id}) `);
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    await key(ta, 'Enter');
    expect(onSend).toHaveBeenCalledTimes(1); // closed list: Enter is the parent's again
  });

  it('Escape closes the list; without candidates it reads the club roster (feed comments)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(<Harness onSend={vi.fn()} />); });
    const ta = host.querySelector('textarea')!;
    await type(ta, '@d');
    expect(discoverAsked).toBe(true);
    await act(async () => { root!.render(<Harness onSend={vi.fn()} candidates={[DANA]} />); });
    await type(ta, '@d');
    expect(host.querySelector('[role="listbox"]')).not.toBeNull();
    await key(ta, 'Escape');
    expect(host.querySelector('[role="listbox"]')).toBeNull();
  });
});
