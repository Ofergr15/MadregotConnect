// @vitest-environment happy-dom
import { useEffect } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string | null) => ({ data: url ? api.data[url] : undefined, mutate: async () => undefined }),
}));
vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null),
}));

import { useCoreConfirm } from '@/components/CoreAddConfirm';

const HEBREW = /[֐-׿]/;
const PREVIEW = '/api/admin/core-runners/preview?athleteId=a1';
function Host({ adding }: { adding: boolean }) {
  const { ask, sheet } = useCoreConfirm();
  useEffect(() => { void ask({ id: 'a1', name: 'Dana Levi' }, adding); }, [ask, adding]);
  return sheet;
}

function screen(locale: 'he' | 'en', adding: boolean, podium: boolean) {
  api.data = {
    [PREVIEW]: {
      person: { name: 'Dana Levi', group: 'Pack 2', since: '2025-03-04T10:00:00Z', runs8: 30, km8: 312, quality8: 9 },
      welcome: { title: 'Welcome T', body: 'Welcome B' },
      podium: podium ? { roundId: 'r1', title: 'Podium', locksAt: '2026-12-20T10:00:00Z', copy: { title: 'Pod T', body: 'Pod B' } } : null,
    },
  };
  const r = render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><Host adding={adding} /></NextIntlClientProvider>,
  );
  return r.container.textContent ?? '';
}

afterEach(cleanup);

describe('CoreAddConfirm copy', () => {
  it('the Hebrew reads as it did before the move (adding, with an open order)', () => {
    const out = screen('he', true, true);
    for (const s of [
      'להוסיף את Dana לגרעין?', 'כל ההטבות של רצי הגרעין וההזמנות של החנות נפתחות.', 'במועדון מ־04.03.25',
      'ריצות ב־8 שב׳', 'ק״מ', 'אימוני איכות', '🌟 התראת ברוך הבא', 'נשלחת עכשיו, רק לאדם הזה',
      '🛍️ Podium פתוחה', 'נסגרת יום ראשון', '· רק לאדם הזה', 'עכשיו', '✏️ לשנות את הטקסט',
      '✓ להוסיף לגרעין ולשלוח 2 התראות', 'ביטול',
    ]) expect(out).toContain(s);
  });

  it('one push, and no open order', () => {
    const out = screen('he', true, false);
    expect(out).toContain('🛍️ הזמנה מהחנות');
    expect(out).toContain('אין כרגע הזמנה פתוחה');
    expect(out).toContain('✓ להוסיף לגרעין ולשלוח התראה');
  });

  it('removing', () => {
    const out = screen('he', false, false);
    for (const s of ['להסיר את Dana מהגרעין?', 'ההטבות וההזמנות של הגרעין נסגרות. בלי התראה.', '✓ להסיר מהגרעין']) expect(out).toContain(s);
  });

  it('the English has no Hebrew left', () => {
    const out = screen('en', true, true);
    for (const s of ['Add Dana to the core?', 'In the club since', 'Welcome notification', 'Podium is open', '✓ Add to the core and send 2 notifications', 'Cancel']) {
      expect(out).toContain(s);
    }
    expect(out).not.toMatch(HEBREW);
    cleanup();
    expect(screen('en', false, false)).not.toMatch(HEBREW);
  });
});
