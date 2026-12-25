// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// The real Sheet is a portalled drawer that stays empty in happy-dom; only its copy matters here.
vi.mock('@/components/ui', () => ({
  Sheet: ({ title, children }: { title?: ReactNode; children?: ReactNode }) => <div>{title}{children}</div>,
}));

import { PrEditSheet } from '@/components/profile/PrEditSheet';
import { PR_BUCKETS } from '@/lib/prs/pr-buckets';

// The labels are the fixed English ones the API sends; the sheet must not print them.
const PRS = PR_BUCKETS.map(({ key, label }) => ({ key, label, seconds: null, date: null }));

function show(locale: 'he' | 'en') {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <PrEditSheet open onOpenChange={() => {}} athleteId="x" prs={PRS} onSaved={() => {}} />
    </NextIntlClientProvider>,
  );
  return document.body.textContent ?? '';
}

describe('PrEditSheet distance names', () => {
  afterEach(() => cleanup());

  it('names the distances in Hebrew', () => {
    const text = show('he');
    expect(text).toContain('חצי מרתון');
    expect(text).not.toMatch(/marathon/i);
  });

  it('names the distances in English with no Hebrew', () => {
    const text = show('en');
    expect(text).toContain('Half marathon');
    expect(text).not.toMatch(/[֐-׿]/);
  });
});
