// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { FolderMenu, type MenuFolder } from '@/components/photos/FolderMenu';

vi.mock('@/components/ui', () => ({
  Sheet: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

/**
 * The photo folder's long-press menu (components/photos/FolderMenu) moved to next-intl under
 * `photos.folderMenu`. Hebrew renders exactly as the hardcoded copy did; English carries no
 * Hebrew of its own (a folder's title and tags are data and stay as typed).
 */

const HEBREW = /[֐-׿]/;
const FOLDER: MenuFolder = { id: 'f1', title: 'Track day', count: 1234, kind: 'quality', tags: [] };

type Locale = 'he' | 'en';
async function mount(locale: Locale, folder: MenuFolder = FOLDER, staff = true) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <FolderMenu folder={folder} staff={staff} onClose={vi.fn()} onChanged={vi.fn()} onDownloadAll={vi.fn()} onPickCover={vi.fn()} />
      </NextIntlClientProvider>,
    );
  });
  return () => document.body.textContent ?? '';
}

function click(label: string) {
  const btn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
  if (!btn) throw new Error(`no button ${label}`);
  fireEvent.click(btn);
}

afterEach(() => { cleanup(); });

describe('FolderMenu i18n', () => {
  it('renders the original Hebrew menu', async () => {
    const text = await mount('he', { ...FOLDER, tags: ['מרתון'] });
    const body = text();
    expect(body).toContain('1234 תמונות');
    for (const s of ['לפתוח בגוגל דרייב', 'להעתיק קישור לתיקייה', 'לשתף', 'להוריד תמונות', 'למנהל', 'להצמיד למעלה', 'לשנות שם', 'סוג ותגיות · אימון איכות · #מרתון', 'לבחור תמונת שער']) {
      expect(body).toContain(s);
    }
    cleanup();
    expect((await mount('he', { ...FOLDER, pinned: true }))()).toContain('לבטל הצמדה');
  });

  it('hides the admin rows from a non-staff member', async () => {
    const body = (await mount('he', FOLDER, false))();
    expect(body).not.toContain('למנהל');
    expect(body).not.toContain('לשנות שם');
  });

  it('renders the Hebrew rename and kind panels', async () => {
    const text = await mount('he');
    await act(async () => { click('לשנות שם'); });
    expect(text()).toContain('רק השם באפליקציה. בדרייב השם לא משתנה.');
    expect(text()).toContain('לשמור');
    cleanup();
    const kind = await mount('he');
    await act(async () => { click('סוג ותגיות'); });
    for (const s of ['אימון איכות', 'ארוכה', 'מרוץ', 'אירוע', 'להוסיף', 'לשמור']) expect(kind()).toContain(s);
    expect(document.body.querySelector('input[placeholder="תגית אחרת"]')).not.toBeNull();
  });

  it('renders English with no Hebrew of its own', async () => {
    const text = await mount('en');
    expect(text()).toContain('1234 photos');
    expect(text()).toContain('Kind and tags · Quality session');
    expect(HEBREW.test(text())).toBe(false);
    await act(async () => { click('Rename'); });
    expect(text()).toContain('Only the name in the app.');
    expect(HEBREW.test(text())).toBe(false);
    cleanup();
    const kind = await mount('en');
    await act(async () => { click('Kind and tags'); });
    for (const s of ['Quality session', 'Long run', 'Race', 'Event', 'Add', 'Save']) expect(kind()).toContain(s);
    expect(document.body.querySelector('input[aria-label="Another tag"]')).not.toBeNull();
  });
});
