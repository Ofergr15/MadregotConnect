// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import CoreRunnerBadge from '@/components/CoreRunnerBadge';
import { CORE_RUNNER_MARK } from '@/lib/core-runner';

const HEBREW = /[֐-׿]/;

function mount(locale: 'he' | 'en', variant: 'mark' | 'chip') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <CoreRunnerBadge variant={variant} />
    </NextIntlClientProvider>,
  ).container;
}

afterEach(cleanup);

describe('CoreRunnerBadge copy', () => {
  it('mark: the label reads as before in Hebrew and carries the emoji alone', () => {
    const el = mount('he', 'mark').querySelector('[role="img"]')!;
    expect(el.getAttribute('aria-label')).toBe('רץ גרעין');
    expect(el.getAttribute('title')).toBe('רץ גרעין');
    expect(el.textContent).toBe(CORE_RUNNER_MARK);
  });

  it('chip: mark + label in Hebrew', () => {
    expect(mount('he', 'chip').textContent).toBe(`${CORE_RUNNER_MARK}רץ גרעין`);
  });

  it('English has no Hebrew left in either shape', () => {
    const mark = mount('en', 'mark').querySelector('[role="img"]')!;
    expect(mark.getAttribute('aria-label')).toBe('Core runner');
    expect(HEBREW.test(mark.getAttribute('title') ?? '')).toBe(false);
    cleanup();
    const chip = mount('en', 'chip').textContent ?? '';
    expect(chip).toBe(`${CORE_RUNNER_MARK}Core runner`);
    expect(HEBREW.test(chip)).toBe(false);
  });
});
