// @vitest-environment happy-dom
/**
 * A like must not turn into an unlike after the feed is reopened.
 *
 * The feed paints the page it saved last time, then swaps in the fresh page under
 * the same card keys. ActionRow copied `likedByMe` into state once, so a run liked
 * since the save kept its hollow heart; the member tapped to like it "again", the
 * bare toggle flipped what the server had, and the like was removed.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import type { FeedItem } from '@/lib/feed/project';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
const calls: unknown[] = [];
vi.mock('@/lib/feed-client', () => ({
  toggleLike: async (...a: unknown[]) => {
    calls.push(a);
    return { liked: a[1] ?? true, likeCount: 3, likePreview: [] };
  },
}));

const { ActionRow } = await import('@/components/FeedCard');
afterEach(() => { cleanup(); calls.length = 0; });

const item = (over: Partial<FeedItem>): FeedItem => ({
  id: 'item-1', likedByMe: false, likeCount: 2, likePreview: [], commentPreview: [], ...over,
} as unknown as FeedItem);

const row = (it: FeedItem) => (
  <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
    <ActionRow item={it} commentCount={0} myAthleteId="me" isStaff={false} onCommentPress={() => {}} />
  </NextIntlClientProvider>
);

const heart = (c: HTMLElement) => c.querySelector('[aria-pressed]') as HTMLElement;

describe('feed like follows the item', () => {
  it('shows the fresh page\'s like after the saved page painted first', () => {
    const view = render(row(item({ likedByMe: false, likeCount: 2 })));
    expect(heart(view.container).getAttribute('aria-pressed')).toBe('false');

    view.rerender(row(item({ likedByMe: true, likeCount: 3 })));
    expect(heart(view.container).getAttribute('aria-pressed')).toBe('true');
  });

  it('sends the state the member tapped to, not a bare toggle', async () => {
    const view = render(row(item({ likedByMe: false })));
    await act(async () => { fireEvent.click(heart(view.container)); });
    expect(calls).toEqual([['item-1', true]]);
  });
});
