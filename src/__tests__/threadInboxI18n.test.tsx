// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { Inbox, InboxRow } from '@/lib/academy/thread';

/**
 * ThreadInbox's copy lives in messages/{he,en}.json under `threadInbox`. Hebrew renders
 * exactly as the hardcoded strings did; English carries no Hebrew beyond the data (names).
 */

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));

import { InboxList } from '@/components/academy/ThreadInbox';

const HEBREW = /[֐-׿]/;
type Tree = { [k: string]: string | Tree };
const flat = (o: Tree, p = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [p + k] : flat(v, `${p}${k}.`)));

const row = (over: Partial<InboxRow>): InboxRow =>
  ({ athleteId: over.name, unreadCount: 0, waitingHours: null, quietDays: null, urgency: 0, ...over }) as InboxRow;

const inbox: Inbox = {
  rows: [
    row({ name: 'Dana', reason: 'awaiting_reply', waitingHours: 0.2 }),
    row({ name: 'Eli', reason: 'awaiting_reply', waitingHours: 5 }),
    row({ name: 'Gal', reason: 'awaiting_reply', waitingHours: 26 }),
    row({ name: 'Hila', reason: 'awaiting_reply', waitingHours: 72 }),
    row({ name: 'Itai', reason: 'silent', quietDays: null }),
    row({ name: 'Yoni', reason: 'silent', quietDays: 9 }),
    row({ name: 'Maya', reason: 'unread', unreadCount: 3 }),
    row({ name: 'Noa', reason: 'quiet' }),
  ],
  counts: { awaiting_reply: 4, silent: 2, unread: 1, quiet: 1 },
  needsAttention: 6,
};

const mount = (locale: 'he' | 'en', value: Inbox) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <InboxList inbox={value} />
    </NextIntlClientProvider>,
  ).container.textContent ?? '';

afterEach(cleanup);

describe('ThreadInbox i18n', () => {
  it('keeps he and en keys in step', () => {
    const ns = (m: unknown) => flat((m as Record<string, Tree>).threadInbox).sort();
    expect(ns(en)).toEqual(ns(he));
  });

  it('renders the same Hebrew as before', () => {
    const text = mount('he', inbox);
    for (const s of [
      '6 שיחות מחכות לך', '4 לתשובה · 2 עוד בלי הודעה',
      'ממתין לתשובה', 'שקט', 'לא נקרא', 'מעודכן',
      'שאל עכשיו', 'מחכה 5 שעות', 'מחכה יום', 'מחכה 3 ימים',
      'אף אחד עוד לא כתב בשיחה הזאת', '9 ימים בלי מילה משני הצדדים',
    ]) expect(text).toContain(s);
    expect(mount('he', { ...inbox, needsAttention: 1 })).toContain('1 שיחה מחכה לך');
    expect(mount('he', { ...inbox, needsAttention: 0 })).toContain('אף אחד לא מחכה לתשובה.');
    expect(mount('he', { ...inbox, rows: [] })).toContain('אין מתאמנים באקדמיה.');
  });

  it('renders English with no Hebrew', () => {
    const text = mount('en', inbox);
    expect(text).toContain('6 conversations are waiting for you');
    expect(text).toContain('Waiting 5 hours');
    expect(HEBREW.test(text)).toBe(false);
    expect(HEBREW.test(mount('en', { ...inbox, needsAttention: 0 }))).toBe(false);
    expect(HEBREW.test(mount('en', { ...inbox, rows: [] }))).toBe(false);
  });
});
