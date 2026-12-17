// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));

import { RecordTest } from '@/components/academy/RecordTest';

const TWO = [
  { athleteId: 'a1', name: 'Dana Levi' },
  { athleteId: 'a2', name: 'Avi Cohen' },
];

const show = (locale: 'he' | 'en', props: { protocol?: string; selfSubmit?: boolean } = {}) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <RecordTest athletes={TWO} onSaved={() => {}} {...props} />
    </NextIntlClientProvider>,
  );

const openForm = (container: HTMLElement) => fireEvent.click(container.querySelector('button')!);

afterEach(() => cleanup());

describe('RecordTest copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.recordTest).sort()).toEqual(Object.keys(he.recordTest).sort());
  });

  it('shows the Hebrew closed button unchanged, by role', () => {
    expect(show('he').container.textContent).toContain('רישום טסט');
    cleanup();
    expect(show('he', { selfSubmit: true }).container.textContent).toContain('שליחת טסט למאמן');
  });

  it('shows the Hebrew form unchanged', () => {
    const { container } = show('he');
    openForm(container);
    const text = container.textContent ?? '';
    for (const s of ['רישום טסט', 'מתאמן', 'בחירת מתאמן…', 'סוג הטסט', '30 דקות', '2000 מ׳', '5000 מ׳', 'תאריך',
      'מרחק (מטרים)', 'קצב סף מחושב', 'דופק ממוצע (לא חובה)', 'הערות (לא חובה)', 'שמירה']) {
      expect(text).toContain(s);
    }
    expect(text).toContain('משך הטסט קבוע: 30:00. מודדים את המרחק.');
    expect(container.querySelector('p bdi')?.getAttribute('dir')).toBe('ltr');
    expect(container.querySelector('input[placeholder="למשל 168"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="ביטול"]')).not.toBeNull();
  });

  it('states the fixed distance for a distance protocol', () => {
    const { container } = show('he', { protocol: '2000m' });
    openForm(container);
    expect(container.textContent).toContain('המרחק קבוע: 2000 מ׳. מודדים את הזמן.');
    expect(container.textContent).toContain('זמן (דקות:שניות)');
  });

  it('speaks English with no Hebrew left on the screen', () => {
    const { container } = show('en', { selfSubmit: true });
    expect(container.textContent).toContain('Send a test to the coach');
    openForm(container);
    const text = container.textContent ?? '';
    expect(text).toContain('Send a test');
    expect(text).toContain('Choose a trainee…');
    expect(text).toContain('The test length is fixed: 30:00. Measure the distance.');
    expect(text).toContain('Send for approval');
    expect(text).not.toMatch(/[\u05d0-\u05ea]/);
    const attrs = [...container.querySelectorAll('[placeholder], [aria-label]')]
      .map((n) => `${n.getAttribute('placeholder') ?? ''} ${n.getAttribute('aria-label') ?? ''}`).join(' ');
    expect(attrs).not.toMatch(/[\u05d0-\u05ea]/);
  });
});
