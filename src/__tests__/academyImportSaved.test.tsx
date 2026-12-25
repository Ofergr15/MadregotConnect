// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/** The academy's file on the website: after the save the manager reads who was left out and why (R24-03, R28-02). */

vi.mock('@/lib/api', () => ({
  useApi: () => ({ data: { coaches: [], bands: [], rows: [] }, error: undefined, mutate: async () => undefined }),
  apiHeaders: async () => ({}),
}));
vi.mock('@/lib/xlsx/read', () => ({ readWorkbook: () => ({}) }));
const rows = [['r2', 'Dana Levi'], ['r3', 'Noa Bar'], ['r4', 'Tal Gil'], ['r5', 'Omer Paz']].map(([key, name]) => ({ key, name, email: `${key}@example.com`, phone: null, coachNick: null }));
vi.mock('@/lib/academy/sheet-import', async (original) => ({
  ...(await original<object>()),
  parseAcademyWorkbook: () => ({ rows, merged: [], withResults: 0, unread: [], problems: [] }),
}));

import { AcademyImportFlow } from '@/components/academy/AcademyImportFlow';

const posted: Array<Record<string, unknown>> = [];
let answer: { status: number; body: unknown };

beforeEach(() => {
  posted.length = 0;
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    posted.push(body);
    if (body.action === 'preview') return Response.json({ needs: [{ key: 'r2', kind: 'has_card' }], ready: ['r3', 'r4', 'r5'], coaches: [], bands: [] });
    return Response.json(answer.body, { status: answer.status });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function toPreview(locale: 'he' | 'en') {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <AcademyImportFlow onClose={() => {}} />
    </NextIntlClientProvider>,
  );
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'a.xlsx')] } });
  await screen.findByText('Dana Levi');
}
const save = () => fireEvent.click([...document.querySelectorAll('button')].find((b) => /without sending|בלי לשלוח/.test(b.textContent ?? ''))!);

describe('after the import', () => {
  it('names who was left out, with the reason, and counts the rest', async () => {
    answer = { status: 200, body: { created: 1, linked: 0, skipped: 3, alreadyThere: 0, unsure: [{ key: 'r3', name: 'Noa Bar', why: 'same_name' }, { key: 'r4', name: 'Tal Gil', why: 'same_phone' }] } };
    await toPreview('en');
    save();
    const text = (await screen.findByTestId('import-saved')).textContent ?? '';
    expect(text).toContain('1 card opened · 1 already had a card');
    expect(text).toContain('add by hand');
    expect(text).toContain('Noa BarThere is a card with the same name');
    expect(text).toContain('Tal GilThere is a card with the same phone and another name');
    expect(text).not.toContain("weren't saved");
    expect(text).not.toMatch(/[\u05d0-\u05ea]/);
  });

  it('says how many were not saved', async () => {
    answer = { status: 200, body: { created: 1, linked: 0, skipped: 3, alreadyThere: 0, unsure: [] } };
    await toPreview('he');
    save();
    const text = (await screen.findByTestId('import-saved')).textContent ?? '';
    expect(text).toContain('נפתח כרטיס אחד');
    expect(text).toContain('2 לא נשמרו');
  });

  it('a person with a card is never sent for import, and there is no button that says otherwise', async () => {
    answer = { status: 200, body: { created: 3, linked: 0, skipped: 1, alreadyThere: 0, unsure: [] } };
    await toPreview('en');
    expect(document.querySelectorAll('button[aria-pressed]')).toHaveLength(0);
    expect(document.body.textContent).toContain('Not importing');
    save();
    await screen.findByTestId('import-saved');
    expect(posted.at(-1)).toMatchObject({ action: 'commit', skip: ['r2'] });
  });

  it('a save that failed says so and keeps the file', async () => {
    answer = { status: 500, body: { error: 'Failed' } };
    await toPreview('en');
    save();
    await waitFor(() => expect(document.body.textContent).toContain('The import failed'));
    expect(screen.queryByTestId('import-saved')).toBeNull();
    expect(document.body.textContent).toContain('Dana Levi');
  });
});
