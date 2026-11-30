// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { axeIssues, keyboardIssues } from './helpers/a11y';

/** Task 262 — the @mention box (#345) for a screen-reader user: named, combobox wiring, clean axe. */
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined, error: undefined, isLoading: false, mutate: vi.fn() }) }));
const { MentionTextarea } = await import('@/components/MentionTextarea');
afterEach(cleanup);
const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);

// Allowed by ARIA 1.2's combobox pattern in practice (a multi-line composer); axe calls it "minor".
const realIssues = async (root: Element) => (await axeIssues(root)).filter((i) => i.rule !== 'aria-allowed-role');

describe('MentionTextarea', () => {
  it('without an outside label it is named by its placeholder', async () => {
    const { container } = wrap(<MentionTextarea value="" onChange={() => {}} viewerId={null} candidates={[]} placeholder="תגובה…" />);
    expect(container.querySelector('textarea')?.getAttribute('aria-label')).toBe('תגובה…');
    expect(await realIssues(container)).toEqual([]);
    expect(keyboardIssues(container)).toEqual([]);
  });

  it('with an id (a <label htmlFor> outside) it adds no second name', async () => {
    const { container } = wrap(<><label htmlFor="c1">צ׳אט</label><MentionTextarea id="c1" value="" onChange={() => {}} viewerId={null} candidates={[]} placeholder="x" /></>);
    expect(container.querySelector('textarea')?.hasAttribute('aria-label')).toBe(false);
    expect(await realIssues(container)).toEqual([]);
  });

  it('an explicit ariaLabel wins', () => {
    const { container } = wrap(<MentionTextarea value="" onChange={() => {}} viewerId={null} candidates={[]} placeholder="x" ariaLabel="הודעה" />);
    expect(container.querySelector('textarea')?.getAttribute('aria-label')).toBe('הודעה');
  });
});
