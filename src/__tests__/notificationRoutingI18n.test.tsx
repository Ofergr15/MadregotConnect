import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({ useApi: () => api.value, apiHeaders: async () => ({}) }));
vi.mock('@/components/AthleteLink', () => ({
  AthleteLink: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

import NotificationRouting from '@/components/admin/NotificationRouting';

const HEBREW = /[\u0590-\u05FF]/;

const render = (locale: 'he' | 'en') => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    <NotificationRouting />
  </NextIntlClientProvider>,
);

const payload = (migrated: boolean) => ({
  migrated,
  roles: [{ role: 'admin', people: 1 }, { role: 'mystery_role', people: 2 }],
  kinds: [
    {
      kind: 'bug', label: 'Bug', hint: 'hint', source: 'src', roles: { admin: true, mystery_role: true },
      recipients: [{ id: 'a', name: 'Dana', role: 'admin', devices: 0, muted: true }],
    },
    { kind: 'pain', label: 'Pain', hint: 'hint', source: 'src', roles: {}, recipients: [] },
  ],
  categories: ['workouts', 'management'],
  people: [{ id: 'a', name: 'Dana', role: 'admin', devices: 0, prefs: { workouts: false } }],
});

describe('NotificationRouting i18n', () => {
  beforeEach(() => { api.value = { data: payload(true), mutate: vi.fn() }; });

  it('keeps the Hebrew wording', () => {
    const html = render('he');
    for (const text of [
      'התראות ניהול', '2 סוגי התראות', 'חבר מועדון אחד', '2 התראות לא יגיעו לאף אחד',
      'Bug · Pain — אין להן נמען עם מכשיר רשום', 'מנהל', '1 במועדון', 'ללא מכשיר', '· כבוי בהגדרות האישיות',
      'אף אחד לא מקבל את ההתראה הזו', '1 מתוך 2 ערוצים', 'חיפוש לפי שם או תפקיד',
    ]) expect(html).toContain(text);
  });

  it('has no Hebrew in English, and shows an unknown role by its raw name', () => {
    const html = render('en');
    expect(html).not.toMatch(HEBREW);
    expect(html).toContain('2 alert types');
    expect(html).toContain('1 club member<');
    expect(html).toContain('mystery_role');
    expect(html).not.toContain('dir="rtl"');
  });

  it('the routing is read here and changed in one place: a link per alert, to that alert, and no switch', () => {
    const html = render('he');
    expect(html).toContain('/dashboard/access?tab=alerts&amp;kind=bug&amp;from=notifRouting');
    expect(html).toContain('/dashboard/access?tab=alerts&amp;kind=pain&amp;from=notifRouting');
    expect(html).not.toContain('role="switch"');
  });

  it('names the migration file in both languages while the table is missing', () => {
    api.value = { data: payload(false), mutate: vi.fn() };
    for (const locale of ['he', 'en'] as const) {
      expect(render(locale)).toContain('<code dir="ltr">supabase/migrations/099_notification_routing.sql</code>');
    }
    expect(render('en')).not.toMatch(HEBREW);
  });

  it.each([[403, 'adminOnlyTitle', 'adminOnlyBody'], [500, 'loadFailedTitle', 'loadFailedBody']] as const)(
    'explains a %i in the reader\'s language',
    (status, title, body) => {
      api.value = { error: Object.assign(new Error('x'), { status }), mutate: vi.fn() };
      expect(render('he')).toContain(he.notificationRouting[title]);
      expect(render('he')).toContain(he.notificationRouting[body]);
      expect(render('en')).not.toMatch(HEBREW);
    },
  );
});
