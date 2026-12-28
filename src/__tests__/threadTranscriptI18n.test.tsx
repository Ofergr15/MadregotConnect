// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { ThreadTranscript, type ThreadMessage } from '@/components/academy/ThreadTranscript';
import { SEAT_STYLE } from '@/lib/academy/seat-style';

const show = (locale: 'he' | 'en', ui: React.ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      {ui}
    </NextIntlClientProvider>,
  ).container;

const now = new Date().toISOString();
const messages: ThreadMessage[] = [
  { id: 'a', authorId: 'c1', authorName: 'Yossi', seat: 'coach', text: 'hi', at: now },
  { id: 'b', authorId: 'm1', authorName: 'Dana', seat: 'manager', text: 'hello', at: now },
  { id: 'c', authorId: 'me', authorName: 'Me', seat: 'coach', text: 'ok', at: now },
];
const thread = (msgs: ThreadMessage[]) => (
  <ThreadTranscript messages={msgs} viewerSeat="coach" viewerId="me" onSend={() => {}} />
);

afterEach(() => cleanup());

describe('ThreadTranscript copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.threadTranscript).sort()).toEqual(Object.keys(he.threadTranscript).sort());
  });

  it('the seat words in messages match SEAT_STYLE', () => {
    for (const seat of ['coach', 'trainee', 'manager'] as const) {
      expect(he.threadTranscript[`seat_${seat}`]).toBe(SEAT_STYLE[seat].word);
    }
  });

  it('reads in Hebrew as before the strings moved', () => {
    const c = show('he', thread(messages));
    expect(c.textContent).toContain('היום');
    expect(c.textContent).toContain('· מאמן');
    expect(c.textContent).toContain('· מנהל');
    expect(c.textContent).toContain('נשלח');
    expect(c.querySelector('textarea')?.getAttribute('placeholder')).toBe('הודעה');
    expect(c.querySelector('textarea')?.getAttribute('aria-label')).toBe('הודעה חדשה');
    expect(c.querySelector('button[aria-label="שליחה"]')).not.toBeNull();
    const empty = show('he', thread([]));
    expect(empty.textContent).toContain('עוד לא נכתב כאן כלום. אפשר לפתוח.');
  });

  it('reads in English', () => {
    const c = show('en', thread(messages));
    expect(c.textContent).toContain('Today');
    expect(c.textContent).toContain('· Coach');
    expect(c.textContent).toContain('Sent');
    expect(c.querySelector('textarea')?.getAttribute('placeholder')).toBe('Message');
    expect(c.querySelector('button[aria-label="Send"]')).not.toBeNull();
    expect(c.textContent).not.toMatch(/[֐-׿]/);
  });

  it('shows the earlier-messages button past a page', () => {
    const many = Array.from({ length: 31 }, (_, i) => ({ ...messages[0], id: `m${i}` }));
    expect(show('en', thread(many)).textContent).toContain('Earlier messages');
    expect(show('he', thread(many)).textContent).toContain('הודעות קודמות');
  });
});
