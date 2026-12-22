// @vitest-environment happy-dom
/**
 * The comments sheet marks a staff author (server `isCoach`, PR #1359) with the profile's
 * brand chip beside the name, and nothing for everyone else or for an older payload
 * without the field.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import type { FeedItem } from '@/lib/feed/project';
import type { FeedComment } from '@/lib/feed-client';

vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    (open ? <div role="dialog">{children}</div> : null),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
let comments: FeedComment[] = [];
vi.mock('@/lib/feed-client', () => ({
  fetchComments: async () => ({ comments }),
  addComment: vi.fn(),
  deleteComment: vi.fn(),
}));

const { FeedCommentSheet } = await import('@/components/FeedCommentSheet');
afterEach(() => cleanup());

const comment = (id: string, name: string, isCoach?: boolean): FeedComment => ({
  id, itemId: 'item-1', body: `comment ${id}`, createdAt: '2026-12-01T10:00:00Z', canDelete: false,
  author: { athleteId: `a-${id}`, name, avatarUrl: null },
  ...(isCoach === undefined ? {} : { isCoach }),
});

const item = { id: 'item-1', commentCount: 3, commentPreview: [] } as unknown as FeedItem;

const renderSheet = async () => {
  render(
    <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
      <FeedCommentSheet item={item} myAthleteId="me" onClose={() => {}} />
    </NextIntlClientProvider>,
  );
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
};

describe('comment sheet staff chip', () => {
  it('is gender-neutral copy', () => {
    expect(he.feed.commentStaffChip).toBe('צוות');
  });

  it('shows the chip only beside a staff author', async () => {
    comments = [comment('c1', 'Coach Demo', true), comment('c2', 'Runner Demo', false), comment('c3', 'Old Payload')];
    await renderSheet();
    const chips = screen.getAllByText(he.feed.commentStaffChip);
    expect(chips).toHaveLength(1);
    // Same line as the coach's name, not the runner's.
    const line = chips[0].closest('p')!;
    expect(line.textContent).toContain('Coach Demo');
    // Brand tint, never an ink/black fill.
    expect(chips[0].className).toContain('text-brand-600');
    expect(chips[0].className).not.toMatch(/\bbg-(ink|black)/);
  });

  it('shows no chip when nobody is staff', async () => {
    comments = [comment('c2', 'Runner Demo', false), comment('c3', 'Old Payload')];
    await renderSheet();
    expect(screen.queryByText(he.feed.commentStaffChip)).toBeNull();
  });
});
