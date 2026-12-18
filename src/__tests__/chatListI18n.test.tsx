// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { ChatList, type ChatPayload } from '@/components/academy/ChatList';
import type { ChatRow } from '@/lib/academy/chat-list';

const R = (o: Partial<ChatRow> & { athleteId: string; name: string }): ChatRow => ({
  lastTraineeMessageAt: null, lastStaffMessageAt: null, unreadCount: 0, reason: 'quiet', waitingHours: null,
  quietDays: null, urgency: 0, lastAt: null, lastAuthorId: null, lastText: null, coachNames: [], mine: true, ...o,
});

const DATA: ChatPayload = {
  viewerId: 'coach-1',
  degraded: true,
  rows: [
    R({ athleteId: 'a1', name: 'A', reason: 'awaiting_reply', lastAt: '2026-10-19T07:30:00+03:00', lastText: 'x' }),
    R({ athleteId: 'r1', name: 'B', reason: 'silent', quietDays: 9, lastAt: '2026-10-11T08:00:00+03:00', lastText: 'y', lastAuthorId: 'coach-1' }),
  ],
};

async function show(locale: 'he' | 'en', data: ChatPayload = DATA) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <ChatList data={data} />
      </NextIntlClientProvider>,
    );
  });
  return document.body;
}

describe('ChatList copy', () => {
  afterEach(() => cleanup());

  it('renders the same Hebrew as before the strings moved', async () => {
    const body = await show('he');
    expect(body.querySelector('button[aria-label]')!.getAttribute('aria-label')).toBe('שיחה חדשה');
    const input = body.querySelector('input')!;
    expect(input.getAttribute('placeholder')).toBe('חיפוש מתאמן או הודעה');
    expect(input.getAttribute('aria-label')).toBe('חיפוש');
    const tabs = [...body.querySelectorAll('[role="tab"]')].map((b) => b.textContent);
    expect(tabs).toEqual(['הכל', 'לא נקראו', 'ממתינים לי · 1', 'שלי · 2']);
    const text = body.textContent!;
    expect(text).toContain('הצ׳אט לא זמין כרגע — הרשימה בלי ההודעות האחרונות.');
    expect(text).toContain('ממתינים לתשובה');
    expect(text).toContain('אחרונות');
    expect(text).toContain('ממתין');
    const quiet = [...body.querySelectorAll('span')].find((s) => s.querySelector('bdi') && s.textContent!.startsWith('שקט'))!;
    expect(quiet.textContent).toBe('שקט 9 ימים');
    expect(quiet.querySelector('bdi')!.getAttribute('dir')).toBe('ltr');
  });

  it('renders English from the English catalogue', async () => {
    const body = await show('en');
    expect(body.querySelector('button[aria-label]')!.getAttribute('aria-label')).toBe('New conversation');
    expect(body.textContent).toContain('Waiting for a reply');
    expect(body.textContent).toContain('Quiet 9 days');
  });

  it('keeps the two empty states', async () => {
    const body = await show('he', { rows: [] });
    expect(body.textContent).toContain('אין מתאמנים באקדמיה.');
  });
});
