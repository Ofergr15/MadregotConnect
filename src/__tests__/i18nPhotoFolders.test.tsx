// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/components/ui', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) =>
    open ? <div><h2>{title}</h2>{children}</div> : null,
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-10-19' }));

import { EditProposalSheet, NewFolderSheet, type Proposal } from '@/components/content/PhotoFolders';

/** The photo folders' sheets read their copy from messages/{he,en}.json under `photoFolders`. */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).photoFolders;
const EN = (en as unknown as Record<string, Ns>).photoFolders;

const proposal: Proposal = {
  date: '2026-10-20', name: 'אימון איכות', workout: 'שלישי - בוקר', kind: 'quality', tags: [],
  createsAt: '2026-10-19T20:00', enabled: true, source: 'plan',
};

async function mount(locale: 'he' | 'en', el: React.ReactElement) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        {el}
      </NextIntlClientProvider>,
    );
  });
}
const text = () => document.body.textContent ?? '';
const nameInput = () => document.querySelectorAll('input:not([type])')[0] as HTMLInputElement;
const click = (label: string) => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent === label);
  if (!b) throw new Error(`no button ${label}`);
  fireEvent.click(b);
};

afterEach(() => { cleanup(); });

describe('photoFolders copy', () => {
  it('keeps he and en keys in step, with no Hebrew in English', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
    for (const v of Object.values(EN)) expect(v).not.toMatch(HEBREW);
  });

  it('renders the new-folder sheet in Hebrew as before', async () => {
    await mount('he', <NewFolderSheet open onOpenChange={() => {}} onMade={() => {}} />);
    const s = text();
    for (const w of ['תיקייה חדשה לתמונות', 'לאיזה יום (של האימון)', 'שם התיקייה', 'מה זה', 'תגיות מיוחדות', 'להוסיף',
      'מתי ליצור', 'עכשיו', 'ערב לפני · 20:00', 'בבוקר האימון', 'יום ושעה אחרים',
      'לשלוח את הקישור לעורכי האינסטגרם', 'להעלות לפיד אוטומטית את התמונות מהתיקייה', 'ליצור תיקייה']) {
      expect(s).toContain(w);
    }
    expect(nameInput().placeholder).toBe('אימון · שני 19.10');
    click('ערב לפני · 20:00');
    expect(text()).toContain('⏰ תיווצר ראשון 18.10 ב־20:00');
    expect(text()).toContain('לתזמן תיקייה');
  });

  it('renders the edit sheet in Hebrew as before', async () => {
    await mount('he', <EditProposalSheet p={proposal} onClose={() => {}} onSaved={() => {}} />);
    const s = text();
    for (const w of ['עריכה · שלישי 20', 'מהתוכנית · שלישי - בוקר', 'שם התיקייה', '⏰ תיווצר שני 19.10 ב־20:00', 'לשמור']) {
      expect(s).toContain(w);
    }
  });

  it('renders both sheets in English', async () => {
    await mount('en', <NewFolderSheet open onOpenChange={() => {}} onMade={() => {}} />);
    for (const w of ['New photo folder', 'Folder name', 'When to create', 'Create folder']) expect(text()).toContain(w);
    expect(nameInput().placeholder).toBe('Session · Monday 19.10');
    cleanup();
    await mount('en', <EditProposalSheet p={{ ...proposal, workout: 'Tempo' }} onClose={() => {}} onSaved={() => {}} />);
    const s = text().replace('אימון איכות', '');
    for (const w of ['Edit · Tuesday 20', 'From the plan · Tempo', 'Will be created Monday 19.10 at 20:00', 'Save']) expect(s).toContain(w);
  });
});
