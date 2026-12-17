// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { RoundCandidate } from '@/lib/academy/testRound';

// The real Sheet lazy-loads its drawer; the copy is what is under test here, not the drawer.
vi.mock('@/components/ui', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title?: ReactNode; children?: ReactNode }) =>
    open ? <div><h2>{title}</h2>{children}</div> : null,
}));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));

const { TestRoundSheet } = await import('@/components/academy/TestRoundSheet');

const candidates: RoundCandidate[] = [
  { athleteId: 'a1', name: 'Dana', ageDays: null, overdue: true },
  { athleteId: 'a2', name: 'Uri', ageDays: 187, overdue: true },
  { athleteId: 'a3', name: 'Noa', ageDays: 20, overdue: false },
  { athleteId: 'a4', name: 'Gil', ageDays: 200, overdue: true },
];

const show = (locale: 'he' | 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <TestRoundSheet open onOpenChange={() => {}} candidates={candidates} />
    </NextIntlClientProvider>,
  );

beforeEach(() => {
  // Gil already has an open invitation on the board.
  vi.stubGlobal('fetch', vi.fn(async () =>
    new Response(JSON.stringify({ rows: [{ invite: { athleteId: 'a4' } }] }), { status: 200 })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TestRoundSheet copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.testRoundSheet).sort()).toEqual(Object.keys(he.testRoundSheet).sort());
  });

  it('uses only keys that exist', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/academy/TestRoundSheet.tsx'), 'utf8');
    const used = [...src.matchAll(/\bt(?:\.rich)?\('([A-Za-z]+)'/g)].map(m => m[1]);
    expect(used.length).toBeGreaterThan(15);
    for (const key of used) expect(he.testRoundSheet).toHaveProperty(key);
    const code = src.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l));
    expect(code.filter(l => /[\u05d0-\u05ea]/.test(l))).toEqual([]);
  });

  it('renders the Hebrew copy as before', async () => {
    const { container } = show('he');
    await waitFor(() => expect(container.textContent).toContain('לא בסבב: מתאמן אחד עם טסט עדכני · אחד עם הזמנה פתוחה.'));
    const text = container.textContent ?? '';
    expect(text).toContain('שיבוץ סבב טסטים');
    expect(text).toContain('מי בסבב · 2');
    expect(text).toContain('אין טסט');
    expect(text).toContain('לפני 6 חודשים');
    expect(text).toContain('איזה טסט');
    expect(text).toContain('יש לבחור יום אחד לפחות.');
    expect(text).toContain('שליחת 2 הזמנות');
  });

  it('renders the English copy', async () => {
    const { container } = show('en');
    await waitFor(() => expect(container.textContent).toContain('Not in the round: One trainee with a current test · One with an open invitation.'));
    const text = container.textContent ?? '';
    expect(text).toContain('Schedule a test round');
    expect(text).toContain('In the round · 2');
    expect(text).toContain('No test');
    expect(text).toContain('6 months ago');
    expect(text).toContain('Pick at least one day.');
    expect(text).toContain('Send 2 invitations');
  });

  it('formats the result lines in both languages', () => {
    const tag = { num: (c: ReactNode) => `[${String(c)}]` };
    const heT = createTranslator({ locale: 'he', messages: he, namespace: 'testRoundSheet' });
    const enT = createTranslator({ locale: 'en', messages: en, namespace: 'testRoundSheet' });
    expect(heT.rich('resultSentMany', { count: 3, ...tag })).toBe('נשלחו [3] הזמנות.');
    expect(heT.rich('clashedMany', { count: 2, ...tag })).toBe('ל[2] מתאמנים כבר הייתה הזמנה פתוחה, והיא נשארה כפי שהיא:');
    expect(heT('brokeOne')).toBe('הזמנה אחת נכשלה — אפשר לשבץ סבב שוב, ומי שכבר קיבל הזמנה לא יקבל שנייה.');
    expect(enT.rich('brokeMany', { count: 2, ...tag })).toBe('[2] invitations failed — you can schedule the round again, and nobody already invited will get a second one.');
    expect(enT('close')).toBe('Close');
  });
});
