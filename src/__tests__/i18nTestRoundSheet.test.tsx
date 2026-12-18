// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: () => ({ data: undefined }) }));
vi.mock('@/components/ui', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) =>
    open ? <div><h2>{title}</h2>{children}</div> : null,
}));

import { TestRoundSheet } from '@/components/academy/TestRoundSheet';

/** The test-round sheet reads its copy from messages/{he,en}.json under `testRoundSheet`. */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).testRoundSheet;
const EN = (en as unknown as Record<string, Ns>).testRoundSheet;

// Synthetic trainees only.
const CANDIDATES = [
  { athleteId: 'a1', name: 'Test Runner One', ageDays: null, overdue: true },
  { athleteId: 'a2', name: 'Test Runner Two', ageDays: 200, overdue: true },
  { athleteId: 'a3', name: 'Test Runner Three', ageDays: 10, overdue: false },
];

async function mount(locale: 'he' | 'en') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <TestRoundSheet open onOpenChange={() => {}} candidates={CANDIDATES} />
      </NextIntlClientProvider>,
    );
  });
}
const text = () => document.body.textContent ?? '';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: [] }), { status: 200 })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('testRoundSheet copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
  });

  it('renders the Hebrew as before', async () => {
    await mount('he');
    const s = text();
    for (const w of ['שיבוץ סבב טסטים', 'מי בסבב · 2', 'אין טסט', 'לפני 7 חודשים', 'לא בסבב: מתאמן אחד עם טסט עדכני.', 'איזה טסט', 'שליחת 2 הזמנות']) {
      expect(s).toContain(w);
    }
    expect(document.querySelectorAll('bdi[dir="ltr"]').length).toBeGreaterThan(2);
  });

  it('renders the sheet copy in English', async () => {
    await mount('en');
    const s = text();
    for (const w of ['Schedule a test round', 'In the round · 2', 'No test', '7 months ago', 'Not in the round: 1 trainee with a current test.', 'Which test', 'Send 2 invitations']) {
      expect(s).toContain(w);
    }
    for (const w of ['שיבוץ', 'מי בסבב', 'איזה טסט', 'שליחת']) expect(s).not.toContain(w);
  });

  it('every plural has an English one and other branch', () => {
    for (const k of ['skippedCurrent', 'skippedInvited', 'sendInvites', 'invitesSent', 'clashed', 'broke']) {
      expect(EN[k]).toMatch(/one \{/);
      expect(EN[k]).toMatch(/other \{/);
      expect(EN[k]).not.toMatch(HEBREW);
    }
  });
});
