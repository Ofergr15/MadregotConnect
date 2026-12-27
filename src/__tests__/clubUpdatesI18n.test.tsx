// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({ useApi: () => api.value, apiHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/updates',
}));

import UpdatesPage from '@/app/(app)/updates/page';
import ClubUpdatesAdminPage from '@/app/(app)/dashboard/club-updates/page';
import { agoLabel, dayLabel } from '@/components/club-updates/format';
import { roleLabel } from '@/lib/club-updates/server';

/** The two club-updates pages (the stream and the admin's switches): Hebrew as before, English with none. */
const HEBREW = /[\u0590-\u05FF]/;
type Locale = 'he' | 'en';

const show = (locale: Locale, node: React.ReactNode) => render(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>,
);

const update = (id: string, role: string, createdAt: string, pinned = false) => ({
  id, author: { id: 'a', name: 'Dana Levi', avatarUrl: null, role }, body: 'Track moved', imageUrl: null,
  breaking: false, pinned, topicId: null, createdAt, editedAt: null, reactions: [],
});
const stream = (o: object = {}) => ({
  enabled: true, admin: true, canWrite: true, me: 'a',
  updates: [
    update('u1', roleLabel('admin', null), new Date().toISOString()),
    update('u2', roleLabel('coach', null), '2026-01-01T08:00:00Z'),
    update('u3', roleLabel('runner', null), '2026-01-01T07:00:00Z', true),
  ],
  ...o,
});

/** Everything a reader or a screen reader gets. */
const copy = () => [
  document.body.textContent,
  ...[...document.querySelectorAll('[aria-label],[placeholder]')].flatMap((e) => [e.getAttribute('aria-label'), e.getAttribute('placeholder')]),
].join('\n');

beforeEach(() => { window.scrollTo = vi.fn() as unknown as typeof window.scrollTo; });
afterEach(cleanup);

describe('the club updates stream', () => {
  it('keeps the Hebrew wording', () => {
    api.value = { data: stream({ enabled: false }), mutate: vi.fn() };
    show('he', <UpdatesPage />);
    for (const text of ['עדכונים מהמועדון', 'עודכן עכשיו', 'חזרה לפיד', '📌 נעוץ', 'היום · ', 'חמישי 1.1', 'מנהל', 'מאמן', 'צוות', 'עדכון חדש', 'כבוי לחברים — רק אתה רואה את זה']) {
      expect(copy()).toContain(text);
    }
  });

  it('has no Hebrew in English, the roles the API names in Hebrew included', () => {
    api.value = { data: stream({ enabled: false }), mutate: vi.fn() };
    show('en', <UpdatesPage />);
    expect(copy()).not.toMatch(HEBREW);
    for (const text of ['Club updates', 'Updated · Just now', 'Thursday 1.1', 'Admin', 'Coach', 'Staff']) expect(copy()).toContain(text);
    expect(document.querySelector('[dir="rtl"]')).toBeNull();
  });

  it.each([
    ['empty', stream({ updates: [] }), 'עוד אין עדכונים', 'No updates yet'],
    ['switched off', stream({ updates: [], enabled: false, admin: false, canWrite: false }), 'אין עדכונים כרגע', 'No updates right now'],
    ['before the migration', stream({ updates: [], missing: true }), 'צריך להריץ את מיגרציה 154', 'Run migration 154'],
  ])('says it is %s', (_n, data, hebrew, english) => {
    api.value = { data, mutate: vi.fn() };
    show('he', <UpdatesPage />);
    expect(copy()).toContain(hebrew);
    cleanup();
    show('en', <UpdatesPage />);
    expect(copy()).toContain(english);
    expect(copy()).not.toMatch(HEBREW);
  });

  it.each([[1, 'עדכון חדש ↑', 'New update ↑'], [2, '2 עדכונים חדשים ↑', '2 new updates ↑']])('counts %i waiting', (n, hebrew, english) => {
    for (const [locale, text] of [['he', hebrew], ['en', english]] as const) {
      api.value = { data: stream({ updates: [] }), mutate: vi.fn() };
      const page = (
        <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><UpdatesPage /></NextIntlClientProvider>
      );
      const view = render(page);
      api.value = { data: stream({ updates: stream().updates.slice(0, n) }), mutate: vi.fn() };
      view.rerender(
        <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><UpdatesPage /></NextIntlClientProvider>,
      );
      expect(screen.getByText(text).tagName).toBe('BUTTON');
      cleanup();
    }
  });
});

describe('the labels', () => {
  const now = Date.parse('2026-10-18T08:00:00Z');
  it('says how long ago', () => {
    const t = createTranslator({ locale: 'he', messages: he, namespace: 'clubUpdatesCard' }) as unknown as Parameters<typeof agoLabel>[2];
    expect(agoLabel('2026-10-18T07:59:40Z', now, t)).toBe('עכשיו');
    expect(agoLabel('2026-10-18T07:55:00Z', now, t)).toBe('לפני 5 דק׳');
    expect(agoLabel('2026-10-18T06:00:00Z', now, t)).toBe('לפני שעתיים');
  });
  it('names the day', () => {
    const t = createTranslator({ locale: 'he', messages: he, namespace: 'clubUpdatesPage' }) as unknown as Parameters<typeof dayLabel>[2];
    expect(dayLabel('2026-10-18', '2026-10-18', t)).toBe('היום · ראשון 18.10');
    expect(dayLabel('2026-10-17', '2026-10-18', t)).toBe('אתמול · שבת 17.10');
    expect(dayLabel('2026-10-15', '2026-10-18', t)).toBe('חמישי 15.10');
  });
});

describe('the club updates admin page', () => {
  const data = {
    config: { enabled: false, writerIds: ['w'] }, me: 'me', tablesReady: false,
    people: [
      { id: 'r', name: 'Avi Runner', avatarUrl: null, role: roleLabel('runner', null) },
      { id: 'c', name: 'Beni Coach', avatarUrl: null, role: roleLabel('coach', null) },
      { id: 'w', name: 'Zvi Writer', avatarUrl: null, role: roleLabel('runner', null) },
    ],
  };
  beforeEach(() => { api.value = { data, mutate: vi.fn() }; });

  it('keeps the Hebrew wording, and the order: writers, staff, members', () => {
    show('he', <ClubUpdatesAdminPage />);
    for (const text of [
      'תוכן', 'עדכונים מהמועדון', 'צריך להריץ את מיגרציה 154 (supabase/migrations/154_club_updates.sql) לפני שאפשר לכתוב.',
      'פעיל לכל המועדון', 'כבוי — רק אתה רואה, כדי לנסות', 'מי כותב · 1 חוץ ממך', 'חיפוש', 'מאמן', 'הרשאת כתיבה · Avi Runner',
    ]) expect(copy()).toContain(text);
    const text = document.body.textContent ?? '';
    expect(text.indexOf('Zvi Writer')).toBeLessThan(text.indexOf('Beni Coach'));
    expect(text.indexOf('Beni Coach')).toBeLessThan(text.indexOf('Avi Runner'));
  });

  it('has no Hebrew in English, an empty search included', () => {
    show('en', <ClubUpdatesAdminPage />);
    expect(copy()).not.toMatch(HEBREW);
    for (const text of ['Who posts · 1 besides you', 'Coach', 'Club member', 'Can post · Avi Runner']) expect(copy()).toContain(text);
    fireEvent.change(screen.getByPlaceholderText('Search'), { target: { value: '9999' } });
    expect(copy()).toContain('No one matches this search');
    expect(copy()).not.toMatch(HEBREW);
  });
});
