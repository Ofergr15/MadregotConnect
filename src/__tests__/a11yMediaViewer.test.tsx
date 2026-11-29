// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { axeIssues, keyboardIssues } from './helpers/a11y';
import { MediaViewer } from '@/components/photos/MediaViewer';

/**
 * Task 262 — the photo viewer (photos module, and the round-9 chat photos #337 / gallery
 * albums #344 that reuse it) as a keyboard user meets it: a named modal dialog that takes
 * focus when it opens and gives it back when it closes, Escape closes, every control named.
 */
afterEach(cleanup);
const items = [
  { kind: 'photo' as const, id: 'p1', thumb: 'https://x/1t', full: 'https://x/1f', w: 4, h: 3 },
  { kind: 'photo' as const, id: 'p2', thumb: 'https://x/2t', full: 'https://x/2f', w: 4, h: 3 },
];

describe('MediaViewer — keyboard and screen reader', () => {
  it('a named modal dialog with focus inside; Escape closes; focus returns to the opener', async () => {
    const opener = document.createElement('button');
    opener.type = 'button';
    opener.textContent = 'open';
    document.body.appendChild(opener);
    opener.focus();
    const onClose = vi.fn();
    const { unmount } = render(
      <NextIntlClientProvider locale="he" messages={he}><MediaViewer items={items} startId="p1" title="אימון שלישי" onClose={onClose} /></NextIntlClientProvider>,
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-label')).toBe('אימון שלישי');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute('aria-label')).toBe(he.photosPage.close);
    expect(await axeIssues(dialog)).toEqual([]);
    expect(keyboardIssues(dialog)).toEqual([]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
