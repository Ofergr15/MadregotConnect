// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { CharacterizationForm } from '@/components/academy/CharacterizationForm';

const HEBREW = /[֐-׿]/;

function mount(locale: 'he' | 'en', completed = false) {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <CharacterizationForm
        candidateId="A"
        value={null}
        today="2026-11-19"
        onSave={async () => true}
        onComplete={() => {}}
        completed={completed}
      />
    </NextIntlClientProvider>,
  );
}

afterEach(cleanup);

describe('CharacterizationForm copy', () => {
  it('Hebrew reads exactly as before', () => {
    const { container, getByPlaceholderText, getByLabelText, getByText } = mount('he');
    expect(getByPlaceholderText('טבריה')).toBeTruthy();
    expect(getByPlaceholderText('דלקת בגיד אכילס לפני חצי שנה')).toBeTruthy();
    expect(getByLabelText('פציעות או מגבלות')).toBeTruthy();
    expect(getByText('נשמר אוטומטית')).toBeTruthy();
    expect(getByText('סיום שיחת אפיון')).toBeTruthy();
    expect(container.querySelector('option[value="21097"]')!.textContent).toBe('חצי מרתון');
    expect(container.textContent).toContain('תחרות מטרה');
    expect(container.textContent).toMatch(/חסר: /);
    expect(container.querySelector('[aria-label^="יום "]')).toBeTruthy();
  });

  it('completed: the button becomes a statement', () => {
    const { getByText, queryByText } = mount('he', true);
    expect(getByText('שיחת האפיון נרשמה')).toBeTruthy();
    expect(queryByText('סיום שיחת אפיון')).toBeNull();
  });

  it('English renders the form chrome in English', () => {
    const { container, getByPlaceholderText, getByLabelText, getByText } = mount('en');
    expect(getByPlaceholderText('Tiberias')).toBeTruthy();
    expect(getByLabelText('Injuries or limitations')).toBeTruthy();
    expect(getByText('Saved automatically')).toBeTruthy();
    expect(getByText('Finish characterization call')).toBeTruthy();
    expect(getByText('Target race')).toBeTruthy();
    const options = [...container.querySelectorAll('option')].map((o) => o.textContent ?? '');
    expect(options).toEqual(['—', '5 km', '10 km', 'Half marathon', 'Marathon']);
    expect(options.some((o) => HEBREW.test(o))).toBe(false);
  });
});
