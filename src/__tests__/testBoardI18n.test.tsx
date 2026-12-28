// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));

import { BoardLists, TestBoard } from '@/components/academy/TestBoard';
import { buildBoard, type Board, type BoardRow } from '@/lib/academy/testBoard';

const HEBREW = /[\u05d0-\u05ea]/;
const NOW = '2026-12-15T07:00:00.000Z';
const DAY = 24 * 3_600_000;
const iso = (days: number) => new Date(Date.parse(NOW) + days * DAY).toISOString();

const row = (id: string, invite: Partial<BoardRow['invite']>): BoardRow => ({
  name: `Runner ${id}`,
  createdAt: iso(-3),
  updatedAt: iso(-1),
  invite: {
    id,
    athleteId: id,
    protocol: '30min',
    proposedSlots: [iso(2), iso(3)],
    status: 'proposed',
    ...invite,
  } as BoardRow['invite'],
});

const EMPTY: Board = { onCoach: [], onAthlete: [], testingThisWeek: 0 };
const FULL = buildBoard([
  row('a1', { status: 'other', requestedNote: 'mornings only' }),
  row('a2', { status: 'confirmed', confirmedSlot: iso(2) }),
  row('a3', { status: 'confirmed', confirmedSlot: iso(3) }),
], NOW);

const wrap = (locale: 'he' | 'en', node: React.ReactNode) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      {node}
    </NextIntlClientProvider>,
  );

const lists = (locale: 'he' | 'en', board: Board) =>
  wrap(locale, <BoardLists board={board} onOffer={() => {}} onInvite={() => {}} invitable={4} />);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TestBoard copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.testBoard).sort()).toEqual(Object.keys(he.testBoard).sort());
  });

  it('shows the Hebrew empty board unchanged', () => {
    const { container } = lists('he', EMPTY);
    const text = container.textContent ?? '';
    expect(text).toContain('אין טסטים פתוחים.');
    expect(text).toContain('כל מתאמן שהוזמן לטסט יופיע כאן עד שהטסט נרשם — מי שטרם ענה, מי שביקש זמן אחר ומי שרץ השבוע.');
    expect(text).toContain('הזמנה לטסט');
    expect(text).toContain('4 בלי הזמנה פתוחה');
    expect(container.querySelector('button bdi')?.getAttribute('dir')).toBe('ltr');
  });

  it('shows the Hebrew lists unchanged', () => {
    expect(FULL.onCoach.length).toBe(1);
    expect(FULL.testingThisWeek).toBe(2);
    const { container } = lists('he', FULL);
    const text = container.textContent ?? '';
    for (const s of ['2 מתאמנים עם טסט קבוע בשבוע הקרוב.', 'מחכים לך', 'אצל המתאמנים', 'להציע זמנים']) {
      expect(text).toContain(s);
    }
  });

  it('words the week count for none and one', () => {
    const none = { ...FULL, testingThisWeek: 0 };
    expect(lists('he', none).container.textContent).toContain('אין טסט קבוע בשבוע הקרוב.');
    cleanup();
    expect(lists('he', { ...FULL, testingThisWeek: 1 }).container.textContent).toContain('מתאמן אחד עם טסט קבוע בשבוע הקרוב.');
    cleanup();
    expect(lists('en', { ...FULL, testingThisWeek: 1 }).container.textContent).toContain('One trainee has a test scheduled in the coming week.');
  });

  it('says nobody is waiting when the coach list is empty', () => {
    const board = { ...FULL, onCoach: [] };
    expect(lists('he', board).container.textContent).toContain('אף אחד לא מחכה לתשובה ממך. כל ההזמנות שנשלחו נענו, ואין זמנים שפגו.');
  });

  it('speaks English with no Hebrew on the empty board', () => {
    const text = lists('en', EMPTY).container.textContent ?? '';
    expect(text).toContain('No open tests.');
    expect(text).toContain('Invite to a test');
    expect(text).toContain('4 without an open invitation');
    expect(text).not.toMatch(HEBREW);
  });

  it('speaks English for the component copy on a full board', () => {
    const text = lists('en', FULL).container.textContent ?? '';
    for (const s of ['2 trainees have a test scheduled in the coming week.', 'Waiting for you', 'With the trainees', 'Offer times']) {
      expect(text).toContain(s);
    }
  });

  it('names the pre-migration and failed-load states in either language', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ tableMissing: true }) })));
    let r = wrap('he', <TestBoard />);
    await waitFor(() => expect(r.container.textContent).toContain('טבלת הזמנות הטסט עוד לא הוקמה במסד הנתונים.'));
    expect(r.container.textContent).toContain('צריך להריץ את מיגרציה 112.');
    cleanup();
    r = wrap('en', <TestBoard />);
    await waitFor(() => expect(r.container.textContent).toContain('Migration 112 needs to be run.'));
    expect(r.container.textContent).not.toMatch(HEBREW);
    cleanup();

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    r = wrap('he', <TestBoard />);
    await waitFor(() => expect(r.container.textContent).toContain('לא הצלחנו לטעון את הזמנות הטסט'));
    cleanup();
    r = wrap('en', <TestBoard />);
    await waitFor(() => expect(r.container.textContent).toContain("We couldn't load the test invitations"));
  });
});
