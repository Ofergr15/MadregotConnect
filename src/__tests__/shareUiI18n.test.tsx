// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { ShareDays } from '@/app/api/quality-session/days/route';

const h = vi.hoisted(() => ({ data: undefined as ShareDays | undefined }));

vi.mock('@/lib/api', () => ({ useApi: () => ({ data: h.data }) }));
vi.mock('@/lib/quality-session/use-access', () => ({ useQualitySessionAccess: () => true }));

import { ShareBlock } from '@/components/content/share-ui';

function show(locale: 'he' | 'en', data: ShareDays) {
  h.data = data;
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <ShareBlock />
    </NextIntlClientProvider>,
  );
  return document.body.textContent ?? '';
}

const DAYS: ShareDays = {
  today: { date: '2026-12-18', name: 'שישי', long: true, runs: 7, packs: [{ pack: 1, done: 3, top: null }] },
  // 2026-12-15 is a Tuesday: a name that is just the weekday reads as the session's kind.
  past: [{ date: '2026-12-15', name: 'יום שלישי', long: false, runs: 12 }],
};

describe('ShareBlock copy', () => {
  afterEach(() => cleanup());

  it('reads in Hebrew exactly as before the strings moved', () => {
    const text = show('he', DAYS);
    for (const s of ['היום · ריצה ארוכה · 7 סיימו', 'רץ מכל דבוקה, מוכן', 'לשתף', 'אחרון', 'שלישי 15.12 · אימון איכות · 12 ריצות']) {
      expect(text).toContain(s);
    }
  });

  it('keeps a real session name, and treats the bare weekday as one too', () => {
    expect(show('he', { today: null, past: [{ date: '2026-12-15', name: '6×1000', long: false, runs: 1 }] })).toContain('שלישי 15.12 · 6×1000 · 1 ריצות');
    cleanup();
    expect(show('en', { today: null, past: [{ date: '2026-12-15', name: 'שלישי', long: true, runs: 1 }] })).toContain('Tuesday 15.12 · Long run · 1 run');
  });

  it('reads in English', () => {
    const text = show('en', DAYS);
    for (const s of ['Today · Long run · 7 finished', 'A runner from each pack, ready', 'Share', 'Last', 'Tuesday 15.12 · Quality session · 12 runs']) {
      expect(text).toContain(s);
    }
    // The block's heading comes from hub-ui's CONTENT_TYPES, not this file.
    expect(text.replace('שיתוף האימון', '')).not.toMatch(/[֐-׿]/);
  });
});
