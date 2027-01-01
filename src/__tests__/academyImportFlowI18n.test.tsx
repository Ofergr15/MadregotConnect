// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const answer = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: answer.value, error: undefined, mutate: async () => undefined }) }));

import { AcademyImportFlow, ImportEntry } from '@/components/academy/AcademyImportFlow';

const row = (over: object) => ({
  cardId: 'c1', athleteId: null, name: 'Dana Levi', email: 'dana@example.com', hasPhone: true,
  coachIds: ['k1'], coachNames: ['Roi Cohen'], requestedBand: 2, marked: false, linked: false,
  stage: 'not_invited', stuck: false, invitedAt: null, hasResults: false, staffNote: null, mail: null, ...over,
});
const board = {
  coaches: [{ id: 'k1', name: 'Roi Cohen' }],
  bands: [],
  rows: [
    row({}),
    row({ cardId: 'c2', name: 'Noa Bar', email: null }),
    row({ cardId: 'c3', name: 'Tal Gil', stage: 'invited', stuck: true }),
    row({ cardId: 'c4', name: 'Omer Paz', stage: 'in_app' }),
  ],
};

const show = (locale: 'he' | 'en', ui: React.ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      {ui}
    </NextIntlClientProvider>,
  );

// The flow renders through a portal, so read the whole document rather than the container.
const flowText = (locale: 'he' | 'en') => {
  show(locale, <AcademyImportFlow onClose={() => {}} />);
  return document.body.textContent ?? '';
};

afterEach(() => cleanup());

describe('AcademyImportFlow copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.academyImportFlow).sort()).toEqual(Object.keys(he.academyImportFlow).sort());
  });

  it('the board reads in Hebrew as before', () => {
    answer.value = board;
    const text = flowText('he');
    expect(text).toContain('מי מוזמן');
    expect(text).toContain('תקועים · הוזמנו לפני 48+ שעות');
    expect(text).toContain('Roi · רמה 2');
    expect(text).toContain('חסר מייל — בלי מייל אי אפשר להזמין');
    expect(text).toContain('באפליקציה');
  });

  it('the board speaks English with no Hebrew left', () => {
    answer.value = board;
    const text = flowText('en');
    expect(text).toContain("Who's invited");
    expect(text).toContain('Roi · Level 2');
    expect(text).toContain('Not invited · 2');
    expect(text).not.toContain('Remind everyone'); // the form is not mailed, so neither is its reminder
    expect(text).not.toMatch(/[\u05d0-\u05ea]/);
  });

  it('the upload screen speaks English with no Hebrew left', () => {
    answer.value = { coaches: [], bands: [], rows: [] };
    const text = flowText('en');
    expect(text).toContain("The academy's file");
    expect(text).toContain('Choose file');
    expect(text).not.toMatch(/[\u05d0-\u05ea]/);
  });

  it('the entry row summarises in both languages', () => {
    answer.value = board;
    expect(show('he', <ImportEntry onOpen={() => {}} />).container.textContent).toContain('2 לא הוזמנו · 1 באפליקציה · 1 תקועים');
    cleanup();
    expect(show('en', <ImportEntry onOpen={() => {}} />).container.textContent).toContain('2 not invited · 1 in the app · 1 stuck');
    cleanup();
    answer.value = { coaches: [], bands: [], rows: [] };
    expect(show('en', <ImportEntry onOpen={() => {}} />).container.textContent).toContain("Import the trainees from the academy's file");
  });
});
