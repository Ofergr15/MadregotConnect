// @vitest-environment happy-dom
/**
 * A comment thread that fails to load must not say "be the first to comment" — and
 * closing the sheet afterwards must not blank the card's own comment preview.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import type { FeedItem } from '@/lib/feed/project';
import type { FeedComment } from '@/lib/feed-client';

vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, children, trailingAction, footer }: { open: boolean; children: React.ReactNode; trailingAction?: React.ReactNode; footer?: React.ReactNode }) =>
    (open ? <div role="dialog">{trailingAction}{children}{footer}</div> : null),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
let answer: () => Promise<{ comments: FeedComment[] }> = async () => ({ comments: [] });
vi.mock('@/lib/feed-client', () => ({
  fetchComments: () => answer(),
  addComment: vi.fn(),
  deleteComment: vi.fn(),
}));

const { FeedCommentSheet } = await import('@/components/FeedCommentSheet');
afterEach(() => cleanup());

const comment = (id: string): FeedComment => ({
  id, body: `comment ${id}`, createdAt: '2026-12-01T10:00:00Z', canDelete: false,
  author: { athleteId: 'a1', name: 'Dana', avatarUrl: null },
} as unknown as FeedComment);

const preview = [comment('c1'), comment('c2')];
const item = { id: 'item-1', commentCount: 12, commentPreview: preview } as unknown as FeedItem;

const sheet = (onClose: (n: number, latest: FeedComment[]) => void) => (
  <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
    <FeedCommentSheet item={item} myAthleteId="me" onClose={onClose} />
  </NextIntlClientProvider>
);

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

describe('comment sheet when the thread fails to load', () => {
  it('says it could not load, not "be the first", and offers a retry', async () => {
    answer = async () => { throw new Error('offline'); };
    render(sheet(() => {}));
    await settle();
    expect(screen.queryByText(he.feed.firstToComment)).toBeNull();
    expect(screen.getByText(he.feed.commentsLoadError)).toBeTruthy();

    answer = async () => ({ comments: [comment('c9')] });
    fireEvent.click(screen.getByText(he.feed.retry));
    await settle();
    expect(screen.getByText('comment c9')).toBeTruthy();
    expect(screen.queryByText(he.feed.commentsLoadError)).toBeNull();
  });

  it('keeps the card preview when closed after a failed load', async () => {
    answer = async () => { throw new Error('offline'); };
    const onClose = vi.fn();
    render(sheet(onClose));
    await settle();
    fireEvent.click(screen.getByLabelText(he.feed.close));
    expect(onClose).toHaveBeenCalledWith(12, preview);
  });
});
