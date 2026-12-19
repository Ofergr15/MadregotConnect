// @vitest-environment happy-dom
/**
 * The comment sheet's icon-only buttons (send, delete) are named in the reader's
 * language: they were hardcoded English, read out as such to a Hebrew screen reader.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../messages/en.json';
import he from '../../messages/he.json';
import type { FeedItem } from '@/lib/feed/project';

vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ children, footer }: { children: React.ReactNode; footer?: React.ReactNode }) =>
    <div role="dialog">{children}{footer}</div>,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/feed-client', () => ({
  fetchComments: async () => ({
    comments: [{
      id: 'c1', body: 'nice run', createdAt: '2026-12-01T10:00:00Z', canDelete: true,
      author: { athleteId: 'a1', name: 'Dana', avatarUrl: null },
    }],
  }),
  addComment: vi.fn(),
  deleteComment: vi.fn(),
}));

const { FeedCommentSheet } = await import('@/components/FeedCommentSheet');
afterEach(() => cleanup());

const item = { id: 'item-1', commentCount: 1, commentPreview: [] } as unknown as FeedItem;

describe('comment sheet button names', () => {
  it.each([
    ['he', he, 'שליחת תגובה', 'מחיקת תגובה'],
    ['en', en, 'Send comment', 'Delete comment'],
  ] as const)('%s', async (locale, messages, send, del) => {
    render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Jerusalem">
        <FeedCommentSheet item={item} myAthleteId="me" onClose={() => {}} />
      </NextIntlClientProvider>,
    );
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    expect(screen.getByRole('button', { name: send })).toBeTruthy();
    expect(screen.getByRole('button', { name: del })).toBeTruthy();
  });
});
