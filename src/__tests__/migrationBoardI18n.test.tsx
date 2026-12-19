import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { MigrationBoardRow } from '@/lib/academy/migration-server';

const api = vi.hoisted(() => ({ data: undefined as unknown, error: undefined as unknown }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: api.data, error: api.error, mutate: () => {} }) }));
// FlowOverlay portals into document.body after an effect, so it renders nothing on the server.
vi.mock('@/components/academy/book/ui', async (orig) => ({
  ...(await orig<typeof import('@/components/academy/book/ui')>()),
  FlowOverlay: ({ children, label }: { children: React.ReactNode; label: string }) => <div aria-label={label}>{children}</div>,
}));

import { MigrationBoard } from '@/components/academy/MigrationBoard';

const HEBREW = /[֐-׿]/;
const noop = () => {};
const html = (locale: 'he' | 'en') => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    <MigrationBoard onClose={noop} onSelect={noop} />
  </NextIntlClientProvider>,
);

const row = (over: Partial<MigrationBoardRow>): MigrationBoardRow => ({
  athleteId: 'a', name: 'Amit Cohen', avatarUrl: null, phone: null, inviteUrl: null, email: null,
  at: 0, step: 'moved', owner: null, daysSinceMove: null, stuck: false, ...over,
});

describe('MigrationBoard copy', () => {
  it('rows, steps, summary and the reminder in both languages', () => {
    api.error = undefined;
    api.data = {
      summary: { done: 1, onTheWay: 2, stuck: 1 },
      rows: [
        row({ athleteId: 'a1', step: 'watch', at: 2, owner: 'trainee', daysSinceMove: 7, stuck: true }),
        row({ athleteId: 'a2', name: 'Noa Bar', step: 'test', at: 3, owner: 'coach' }),
        row({ athleteId: 'a3', name: 'Guy Mor', step: 'joined', at: 1, owner: 'trainee', daysSinceMove: 1,
          inviteUrl: 'https://x.y/j/1', phone: '0500000000', email: 'g@x.y' }),
        row({ athleteId: 'a4', step: 'done', at: 6 }),
      ],
    };
    const heOut = html('he');
    for (const s of [
      'מעבר האקדמיה', 'חזרה', 'עם שבוע ראשון', 'בדרך', 'תקועים', 'הועבר', 'נכנס', 'שעון', 'טסט', '4 שאלות', 'שבוע ראשון',
      'לא חיבר שעון', 'טסט מחכה לאישור המאמן', 'הוזמן · עוד לא נכנס', 'עם שבוע ראשון ✓', '7 ימים',
      'לשלוח שוב את הקישור', 'להזכיר לAmit', 'התזכורת לכל אחד היא על הצעד שלו',
    ]) expect(heOut).toContain(s);
    // The WhatsApp text is the same message it always was, email line included.
    expect(heOut).toContain(encodeURIComponent('היי Guy 👋 תזכורת קטנה: האקדמיה של מדרגות עוברת לאפליקציה. כניסה בלחיצה, בלי טופס: https://x.y/j/1\n(ההתחברות עם g@x.y)'));

    const enOut = html('en');
    for (const s of ['Academy move', 'Back', 'On the way', 'Hasn&#x27;t connected a watch', '7 days', '1 day', 'Send the link again', 'Remind Amit']) {
      expect(enOut).toContain(s);
    }
    expect(decodeURIComponent(enOut.replace(/&amp;/g, '&'))).not.toMatch(HEBREW);
  });

  it('empty board and load error', () => {
    api.data = { summary: { done: 0, onTheWay: 0, stuck: 0 }, rows: [] };
    api.error = undefined;
    expect(html('he')).toContain('עוד אף אחד לא הועבר.');
    expect(html('en')).toContain('Nobody has been moved yet.');
    api.data = undefined;
    api.error = new Error('x');
    expect(html('he')).toContain('לא הצלחנו לטעון');
    expect(html('en')).toContain('Couldn&#x27;t load');
  });
});
