// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { CONTENT_TYPES, TYPE_ORDER } from '@/lib/content/hub';
import type { RolePerson } from '@/lib/auth/roles';
import type { LogEntry } from '@/lib/access/grants';
import { PeopleTab, PersonPage, levelText, logText, roleLine, sentence, type G, type T } from '@/components/access/PeopleTab';

/**
 * הרשאות › אנשים (components/access/PeopleTab) moved to next-intl under `accessPeople`.
 * Hebrew renders exactly as the hardcoded copy did; English carries no Hebrew except the
 * Content type names, which still come from lib/content/hub.
 */

const HEBREW = /[֐-׿]/;
const CONTENT_LABELS = TYPE_ORDER.map((k) => CONTENT_TYPES[k].label);

let api: Record<string, unknown> = {};
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => ({ data: key ? api[key.split('?')[0]] : undefined, error: undefined, isLoading: false, mutate: async () => {} }),
}));
vi.mock('@/components/FeedAvatar', () => ({ FeedAvatar: () => <span /> }));

const person = (over: Partial<RolePerson>): RolePerson => ({ id: 'x', name: 'Noa Levi', email: 'n@x', avatarUrl: null, roles: [], ...over });
const coach = person({ id: 'c', name: 'Dana Cohen', roles: ['coach', 'academy_coach'] });
const core = person({ id: 'r', name: 'Avi Bar', coreRunner: true, academy: true, clubManager: true });
const plain = person({ id: 'p', name: 'Plain Runner' });
const grants = { r: { content: { messages: 3, surveys: 2 } } } as unknown as G;
const tr = (locale: 'he' | 'en') => createTranslator({ locale, messages: locale === 'he' ? he : en, namespace: 'accessPeople' }) as unknown as T;

type Locale = 'he' | 'en';
async function mount(locale: Locale, node: React.ReactNode) {
  await act(async () => {
    render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
  });
}
const text = () => document.body.textContent ?? '';
const attrs = () => Array.from(document.querySelectorAll('[aria-label],[placeholder]'))
  .map((e) => `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('placeholder') ?? ''}`).join(' ');
const strip = (s: string) => [...CONTENT_LABELS].sort((a, b) => b.length - a.length).reduce((acc, w) => acc.split(w).join(''), s);
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(label))!;

beforeEach(() => { api = {}; });
afterEach(() => { cleanup(); });

describe('PeopleTab helpers', () => {
  it('Hebrew sentences and roles read as before', () => {
    const t = tr('he');
    expect(roleLine(coach, grants, t)).toBe('מאמן');
    expect(roleLine(plain, grants, t)).toBe('רץ');
    expect(roleLine(person({ id: 's' }), { __supers: ['s'] } as G, t)).toBe('מנהל-על');
    expect(sentence(coach, grants, t)).toBe('עמודי המאמנים ו' + 'המתאמנים שלו באקדמיה · מפרסם בכל התוכן');
    expect(sentence(plain, grants, t)).toBe('מה שכל רץ רואה');
    expect(sentence(person({ roles: ['admin'] }), grants, t)).toBe('רואה ועושה הכל');
    const s = sentence(core, grants, t);
    expect(s).toContain(`מפרסם ב${CONTENT_TYPES.messages.label}`);
    expect(s).toContain(`שולח לאישור ב${CONTENT_TYPES.surveys.label}`);
    expect(s.endsWith('רואה מספרים · גרעין · מתאמן אקדמיה')).toBe(true);
    expect([0, 1, 2, 3].map((l) => levelText(t, l as 0))).toEqual(['לא', 'רואה', 'באישור', 'מפרסם']);
    expect(logText({ athleteId: 'r', at: '', kind: 'messages', from: 1, to: 3 } as LogEntry, t)).toBe(`${CONTENT_TYPES.messages.label}: רואה ← מפרסם`);
  });

  it('English has no Hebrew of its own', () => {
    const t = tr('en');
    expect(sentence(coach, grants, t)).toBe('the coach pages and their own academy trainees · publishes in all Content');
    for (const p of [coach, core, plain]) {
      expect(HEBREW.test(roleLine(p, grants, t))).toBe(false);
      expect(HEBREW.test(strip(sentence(p, grants, t)))).toBe(false);
    }
  });
});

describe('PeopleTab render', () => {
  it('he: the list, filters and groups carry the old copy', async () => {
    await mount('he', <PeopleTab people={[coach, core, plain]} grants={grants} onOpen={() => {}} onChanged={() => {}} />);
    for (const s of ['כל אחד ומה יש לו', 'לפי קבוצות', 'עם תפקיד או הרשאה', 'צוות', 'כולם']) expect(text()).toContain(s);
    expect(attrs()).toContain('חיפוש');
    await act(async () => { fireEvent.click(button('לפי קבוצות')); });
    for (const s of ['מנהלים', 'רואים ועושים הכל, כולל ההרשאות', 'מזמינים בפודיום עבור אחרים', 'מתאמני אקדמיה', 'הוספה']) expect(text()).toContain(s);
    expect(attrs()).toContain('הוספה למאמנים');
  });

  it('en: no Hebrew left in the list or the groups', async () => {
    await mount('en', <PeopleTab people={[coach, core, plain]} grants={grants} onOpen={() => {}} onChanged={() => {}} />);
    expect(HEBREW.test(strip(text()) + attrs())).toBe(false);
    await act(async () => { fireEvent.click(button('By group')); });
    expect(text()).toContain('Academy managers');
    expect(HEBREW.test(strip(text()) + attrs())).toBe(false);
  });
});

describe('PersonPage render', () => {
  it('he: questions, switches and empty states read as before', async () => {
    api = { '/api/admin/notifications': { kinds: [] } };
    await mount('he', <PersonPage p={core} grants={grants} log={[]} busy={false} onBack={() => {}} onChanged={() => {}} onSetLevel={() => {}} />);
    for (const s of ['‹ הרשאות', 'מה התפקיד שלו?', 'מה עוד מותר לו?', 'שיתוף האימון (אינסטגרם)', 'אילו עמודים נוספים הוא רואה?', '— מעבר לתפקיד',
      'פתוח', 'מה הוא עושה בתוכן?', 'אף אחת.', 'נקבע לפי התפקיד, בלשונית ״התראות״.', 'עוד לא שונה אצלו כלום מכאן.', 'באישור', 'מפרסם']) expect(text()).toContain(s);
  });

  it('en: no Hebrew besides the Content type names', async () => {
    api = { '/api/admin/notifications': { kinds: [] } };
    await mount('en', <PersonPage p={coach} grants={grants} log={[]} busy={false} onBack={() => {}} onChanged={() => {}} onSetLevel={() => {}} />);
    expect(text()).toContain('Publishes · from the role');
    expect(HEBREW.test(strip(text()) + attrs())).toBe(false);
  });
});
