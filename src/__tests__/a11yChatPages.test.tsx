// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { axeIssues, keyboardIssues } from './helpers/a11y';

/**
 * Task 262 — accessibility of the round-9 web chat pieces (#331 mute, #337 photos): axe-core
 * rules + a keyboard pass on every state, and the photo viewer's focus handling.
 */

const h = vi.hoisted(() => ({ api: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: () => h.api }));
vi.mock('@/lib/features/use-feature', () => ({ useFeatureState: () => true }));
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
const { MuteToggle } = await import('@/components/group-chat/MuteToggle');
const { ChatPhotoBubble, ChatPhotoPicker, ChatPhotoViewer } = await import('@/components/group-chat/ChatPhotos');
const { default: ChatListPage } = await import('@/app/(app)/chat/page');

const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="he" messages={he}>{ui}</NextIntlClientProvider>);
afterEach(cleanup);
const photo = { photoId: 'p1', width: 800, height: 600, urls: { thumb: 'https://x/t.webp', medium: 'https://x/m.webp', full: 'https://x/f.webp' } };
const line = { id: 'm1', text: '', attachments: [{ type: 'group_photo', photo_id: '00000000-0000-4000-8000-000000000001', paths: {} }] } as never;
const clean = async (root: Element) => {
  expect(await axeIssues(root)).toEqual([]);
  expect(keyboardIssues(root)).toEqual([]);
};

describe('chat — axe + keyboard', () => {
  it.each([false, true])('the mute bell (muted=%s): one stable name, the state in aria-pressed', async (muted) => {
    const { container, getByRole } = wrap(<MuteToggle groupId="g" muted={muted} onChange={() => {}} onFail={() => {}} />);
    await clean(container);
    const bell = getByRole('button');
    expect(bell.getAttribute('aria-label')).toBe(he.groupChat.mute);
    expect(bell.getAttribute('aria-pressed')).toBe(String(muted));
  });

  it('a photo bubble opens from a named button', async () => {
    const { container, getByRole } = wrap(<ChatPhotoBubble line={line} photos={[photo]} onOpen={() => {}} />);
    await clean(container);
    expect(getByRole('button').getAttribute('aria-label')).toBe(he.groupChat.openPhoto);
  });

  it('a photo still loading is a plain placeholder, nothing to tab to', async () => {
    const { container } = wrap(<ChatPhotoBubble line={line} photos={undefined} onOpen={() => {}} />);
    await clean(container);
    expect(container.querySelector('button')).toBeNull();
  });

  it('the photo picker: a named button; the hidden file input is named and out of the tab order', async () => {
    const { container } = wrap(<ChatPhotoPicker groupId="g" onProblem={() => {}} />);
    await clean(container);
    const input = container.querySelector('input[type="file"]')!;
    expect(input.getAttribute('tabindex')).toBe('-1');
  });

  it('the photo viewer is a named modal dialog and Escape closes it (focus handling: the MediaViewer PR)', async () => {
    const onClose = vi.fn();
    wrap(<ChatPhotoViewer order={['m1']} byMessage={new Map([['m1', [photo]]])} startId="p1" title="Pack chat" onClose={onClose} />);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-label')).toBe('Pack chat');
    expect(await axeIssues(dialog)).toEqual([]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('the /chat list', () => {
  it('rows are named links, bells are toggles, and unread counts are read as sentences (not a bare number)', async () => {
    h.api = { data: { unreadTotal: 3, streamError: null, chats: [
      { groupId: 'g1', name: 'Pack A', unread: 3, muted: false, lastText: 'hi', lastAuthorName: 'Dana L', lastAt: '2026-11-28T10:00:00Z' },
      { groupId: 'g2', name: 'Pack B', unread: 2, muted: true, lastText: null, lastAuthorName: null, lastAt: null },
    ] }, mutate: () => {} };
    const { container } = wrap(<ChatListPage />);
    await clean(container);
    const hidden = [...container.querySelectorAll('.sr-only')].map((e) => e.textContent);
    expect(hidden).toHaveLength(3); // the header total + two row badges
    expect(container.querySelectorAll('button[aria-pressed]')).toHaveLength(2);
    h.api = {};
  });
});

describe('the checker itself', () => {
  it('catches what it is for', async () => {
    const { container } = render(<div><img src="x" /><button /><div onClick={() => {}}>x</div><input /><span tabIndex={2}>y</span><span aria-label="z">3</span></div>);
    expect((await axeIssues(container)).map((i) => i.rule)).toEqual(expect.arrayContaining(['button-name', 'image-alt', 'label']));
    expect(keyboardIssues(container)).toEqual(expect.arrayContaining([
      'positive tabindex on <span>', 'click handler on a <div> without a role (not keyboard-reachable)', 'unnamed <button>', 'unnamed <input>', 'aria-label on a <span> without a role ("z")',
    ]));
  });
});
