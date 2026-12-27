// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
vi.mock('@/components/AthleteLink', () => ({ AthleteLink: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
// Plain stand-ins so the copy each one is handed is visible in the DOM.
vi.mock('@/components/ui', () => ({
  SaveFailed: () => null,
  Spinner: () => <i />,
  SkeletonList: () => <div>loading</div>,
  Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => <button onClick={onClick}>{children}</button>,
  EmptyState: ({ title, description }: { title: string; description: string }) => <div><h3>{title}</h3><p>{description}</p></div>,
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) => (open ? <div><h2>{title}</h2>{children}</div> : null),
  ConfirmSheet: ({ open, title, description, confirmLabel, cancelLabel }: Record<string, string | boolean>) =>
    (open ? <div><h2>{title}</h2><p>{description}</p><button>{confirmLabel}</button><button>{cancelLabel}</button></div> : null),
}));

import { AcademyResults } from '@/components/AcademyResults';

const row = (id: string, over: object = {}) => ({
  id, test_name: '2000m', athlete_name: `Runner ${id}`, athlete_id: `a${id}`, time_seconds: 346.96, notes: null, recorded_on: null, rank: 1, ...over,
});

async function screen(locale: 'he' | 'en', { approved = [row('1')], pending = [row('p', { rank: null })] } = {}) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(
    url.includes('status=pending') ? { results: pending } : { results: approved, tests: ['2000m'] },
  ))));
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <AcademyResults />
      </NextIntlClientProvider>,
    );
  });
  await vi.waitFor(() => expect(html()).not.toContain('loading'));
}
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!;
const html = () => document.body.innerHTML;
const HEBREW = /[א-ת]/;

describe('AcademyResults copy', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('reads the board in Hebrew exactly as before the strings moved', async () => {
    await screen('he');
    for (const s of ['>מחכים לאישור (1)<', 'title="אישור"', 'title="דחייה"', '>1 תוצאות<', 'הוספת תוצאה', '>מקושר<']) expect(html()).toContain(s);
  });

  it('reads the add sheet and its validation in Hebrew', async () => {
    await screen('he');
    fireEvent.click(button('הוספת תוצאה'));
    for (const s of ['<h2>הוספת תוצאה</h2>', '>מבחן<', '>שם מלא<', 'aria-label="שם מלא"', 'placeholder="שם מלא"', '>זמן (m:ss.ss)<', '>הערות (לא חובה)<', 'שמירה']) {
      expect(html()).toContain(s);
    }
    fireEvent.click(button('שמירה'));
    expect(html()).toContain('צריך למלא שם');
    fireEvent.change(document.querySelector('input[aria-label="שם מלא"]')!, { target: { value: 'Noa' } });
    fireEvent.click(button('שמירה'));
    expect(html()).toContain('הזמן צריך להיראות כמו 5:46.96 או 6:03');
  });

  it('reads the empty state in Hebrew', async () => {
    await screen('he', { approved: [], pending: [] });
    expect(html()).toContain('עדיין אין תוצאות');
    expect(html()).toContain('הוספת תוצאת מבחן תבנה את לוח המקומות.');
  });

  it('has no Hebrew left in English: board, sheets and empty state', async () => {
    await screen('en');
    for (const s of ['>Awaiting approval (1)<', 'title="Approve"', '>1 results<', '>Linked<']) expect(html()).toContain(s);
    fireEvent.click(button('Add result'));
    fireEvent.click(button('Save'));
    expect(html()).toContain('A name is required');
    expect(html()).not.toMatch(HEBREW);
    cleanup();
    await screen('en', { approved: [], pending: [] });
    expect(html()).toContain('No results yet');
    expect(html()).not.toMatch(HEBREW);
  });
});
