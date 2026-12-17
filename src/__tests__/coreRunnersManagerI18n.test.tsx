import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const state = vi.hoisted(() => ({ data: {} as { athletes?: unknown[]; migrated?: boolean } }));

vi.mock('@/components/ui', () => ({
  Card: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  LoadingBlock: () => <div />,
}));
// Both carry their own Hebrew and are migrated separately.
vi.mock('@/components/CoreAddConfirm', () => ({ useCoreConfirm: () => ({ ask: async () => null, sheet: null }) }));
vi.mock('@/components/CoreRunnerBadge', () => ({ default: () => <i /> }));
vi.mock('@/components/AthleteLink', () => ({ AthleteLink: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string) => ({
    data: url === '/api/admin/core-runners' ? state.data : { groups: [] },
    isLoading: false,
    mutate: async () => {},
  }),
}));

import CoreRunnersManager from '@/components/CoreRunnersManager';

const HEBREW = /[֐-׿]/;
const html = (locale: 'he' | 'en') => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><CoreRunnersManager /></NextIntlClientProvider>,
);
const athlete = (name: string, role: string, isCoreRunner: boolean, isLegacy = false) => ({
  id: name, name, email: `${name}@example.com`, role, groupId: null, status: 'active', isCoreRunner, isLegacy,
});

describe('CoreRunnersManager copy', () => {
  beforeEach(() => {
    state.data = {
      migrated: false,
      athletes: [
        athlete('Avi', 'coach', true),
        athlete('Dana', 'core_runner', true, true),
        athlete('Guy', 'runner', false),
        athlete('Noa', 'mystery_role', false),
      ],
    };
  });

  it('the Hebrew reads as it did before the move', () => {
    const out = html('he');
    for (const s of [
      '🌰 רצי הגרעין', '>2 בגרעין<', '> · מתוך 4 חברי מועדון<', '>בגרעין · 2<', '>להוספה<',
      'צריך להריץ את <code dir="ltr">supabase/migrations/091_athlete_core_runner_flag.sql</code> ב-Supabase SQL editor. עד אז',
      'המסכים שמסומנים ל-<span dir="ltr">core_runner</span> ב-Tab Manager',
      '1 רשומים בשיטה הישנה',
      '(<span dir="ltr">role = core_runner</span>), ולכן', 'ל&quot;רץ&quot; ב-User Manager',
      '>מאמן<', '>רץ גרעין (מדור קודם)<', '>רץ<', 'aria-label="Avi — רץ גרעין"',
      'placeholder="חיפוש לפי שם או אימייל"',
    ]) expect(out).toContain(s);
  });

  it('the English has no Hebrew left', () => {
    const out = html('en');
    for (const s of ['🌰 Core runners', '>2 core runners<', 'of 4 club members', '>Coach<', '>Core runner (legacy)<', 'aria-label="Avi — core runner"']) {
      expect(out).toContain(s);
    }
    expect(out).not.toMatch(HEBREW);
  });

  it('an unknown role shows its raw value', () => {
    expect(html('he')).toContain('>mystery_role<');
  });

  it('the empty states, in both languages', () => {
    state.data = { migrated: true, athletes: [] };
    const heOut = html('he');
    for (const s of ['>אף אחד לא בגרעין<', 'אף אחד עדיין. אפשר להוסיף מהרשימה למטה.', 'כל חברי המועדון בגרעין']) expect(heOut).toContain(s);
    const enOut = html('en');
    expect(enOut).toContain('>No core runners<');
    expect(enOut).not.toMatch(HEBREW);
  });
});
