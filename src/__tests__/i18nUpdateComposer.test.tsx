// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/components/ui', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) =>
    open ? <div><h2>{title}</h2>{children}</div> : null,
  Switch: ({ ariaLabel }: { ariaLabel: string }) => <button type="button" aria-label={ariaLabel} />,
}));
vi.mock('@/components/MentionTextarea', () => ({
  MentionTextarea: ({ placeholder }: { placeholder: string }) => <textarea placeholder={placeholder} />,
}));
vi.mock('@/lib/feed-client', () => ({ uploadMedia: vi.fn() }));

import { UpdateComposer } from '@/components/club-updates/UpdateComposer';
import type { ClubUpdate } from '@/lib/club-updates/server';

/** The update composer reads its copy from messages/{he,en}.json under `updateComposer`. */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).updateComposer;
const EN = (en as unknown as Record<string, Ns>).updateComposer;

async function mount(locale: 'he' | 'en', editing: ClubUpdate | null = null) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <UpdateComposer open onOpenChange={() => {}} me={null} editing={editing} onSubmit={async () => {}} />
      </NextIntlClientProvider>,
    );
  });
}
const text = () => document.body.textContent ?? '';
const placeholder = () => document.querySelector('textarea')?.getAttribute('placeholder');

afterEach(() => { cleanup(); localStorage.clear(); });

describe('updateComposer copy', () => {
  it('keeps he and en keys in step, with no Hebrew in English', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
    for (const v of Object.values(EN)) expect(v).not.toMatch(HEBREW);
  });

  it('renders the new-update sheet in Hebrew as before', async () => {
    await mount('he');
    const s = text();
    for (const w of ['עדכון חדש', 'תמונה', 'לנעוץ', 'מבזק', 'כתום בזרם, והתראה לכל המועדון', 'לפרסם', 'מתפרסם מיד. אפשר לבטל ב־6 השניות הראשונות.']) {
      expect(s).toContain(w);
    }
    expect(placeholder()).toBe('מה קורה עכשיו? @ לתייג רץ');
  });

  it('renders the edit sheet in Hebrew as before', async () => {
    const editing = { body: 'x', imageUrl: null, breaking: true, pinned: true } as unknown as ClubUpdate;
    await mount('he', editing);
    const s = text();
    for (const w of ['עריכת עדכון', 'נעוץ · תמיד בפיד', 'שמירה לא שולחת התראה שוב', 'לשמור']) expect(s).toContain(w);
    expect(s).not.toContain('מתפרסם מיד');
  });

  it('renders the sheet in English', async () => {
    await mount('en');
    const s = text();
    for (const w of ['New update', 'Image', 'Pin', 'Breaking', 'Publish']) expect(s).toContain(w);
    expect(s).not.toMatch(HEBREW);
    expect(placeholder()).toBe("What's happening now? @ to tag a runner");
  });
});
