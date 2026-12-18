// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import type { Channel } from 'stream-chat';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { AI_USER_ID, AI_USER_NAME } from '@/lib/stream/constants';
import { LANGUAGE_ENDONYM } from '@/lib/i18n/endonyms';
import { packLabel } from '@/lib/attendance/lineup';
import type { FeedActivity, FeedItem } from '@/lib/feed/project';
import { SurveyTemplates, type SurveyTemplate } from '@/components/publish/SurveySettings';
import { AttendanceRSVP } from '@/components/AttendanceRSVP';
import { AiMentionButton } from '@/components/run-chat/AiMentionButton';
import { NotificationPrefs } from '@/components/NotificationPrefs';
import { ShareSheet } from '@/components/ShareSheet';

/**
 * i18n sweep 10 (after sweeps 1–9): SurveySettings' poll templates, AttendanceRSVP's pack
 * buttons, AiMentionButton, NotificationPrefs and ShareSheet. The copy lives in
 * messages/{he,en}.json under `surveyTemplates` and `attendanceRsvp`. The other three had no
 * copy: the AI coach's mention name is the bot's stored Stream name (AI_USER_NAME), and the
 * language names are endonyms (lib/i18n/endonyms), the same in both locales on purpose.
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = he as unknown as Record<string, Ns>;
const EN = en as unknown as Record<string, Ns>;

vi.mock('@/lib/api', () => ({
  useApi: () => ({ data: { prefs: { workouts: true, coach: true, achievements: true, program: true, teammates: true, news: true, events: true, management: true, language: 'he' }, isStaff: false }, mutate: vi.fn() }),
  apiHeaders: async () => ({ Authorization: 'Bearer t' }),
}));
vi.mock('@/lib/client-log', () => ({ logClient: vi.fn() }));
vi.mock('@/lib/nav-items', () => ({ useNavIdentity: () => ({ isAcademyMember: false, isStaffView: false, traineeV2: false }) }));
vi.mock('@/components/stories/StoryPrefsSection', () => ({ StoryPrefsSection: () => null }));
// ShareSheet: the classic sheet, with the canvas renderers and the lazy drawer out of the way.
vi.mock('@/lib/use-evening-release', () => ({ useEveningRelease: () => false }));
vi.mock('@/lib/stories/client', async (o) => ({ ...(await o<Record<string, unknown>>()), useStoryAccess: () => ({ allowed: true }) }));
vi.mock('@/lib/share/full-route', () => ({ useFullRoute: () => null }));
vi.mock('@/lib/feed/share-image', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  renderShareCard: async () => new Blob(['x'], { type: 'image/png' }),
}));
vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title?: ReactNode; children?: ReactNode }) => (open ? <div><h2>{title}</h2>{children}</div> : null),
}));

const wrap = (locale: 'he' | 'en', node: ReactNode) => (
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>
);
const text = () => document.body.textContent ?? '';
const byText = (s: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === s);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe.each([
  ['surveyTemplates', 'components/publish/SurveySettings.tsx'],
  ['attendanceRsvp', 'components/AttendanceRSVP.tsx'],
])('%s copy', (ns, file) => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN[ns]).sort()).toEqual(Object.keys(HE[ns]).sort());
  });
  it('keeps the keys sorted', () => {
    expect(Object.keys(HE[ns])).toEqual(Object.keys(HE[ns]).sort());
    expect(Object.keys(EN[ns])).toEqual(Object.keys(EN[ns]).sort());
  });
  it('every key the screen names is in he.json', () => {
    const src = readFileSync(`src/${file}`, 'utf8');
    const keys = ns === 'attendanceRsvp'
      ? [...src.matchAll(/\btr\('([A-Za-z0-9_]+)'/g)].map((m) => m[1])
      : [...src.matchAll(/(?:question: |\{ k: )'([A-Za-z0-9_]+)'/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((k) => !(k in HE[ns]))).toEqual([]);
  });
  it('has no Hebrew left in English', () => {
    expect(Object.entries(EN[ns]).filter(([, v]) => HEBREW.test(v))).toEqual([]);
  });
});

describe.each([
  'components/publish/SurveySettings.tsx',
  'components/AttendanceRSVP.tsx',
  'components/run-chat/AiMentionButton.tsx',
  'components/NotificationPrefs.tsx',
  'components/ShareSheet.tsx',
])('%s', (file) => {
  it('has no Hebrew outside comments', () => {
    const src = readFileSync(`src/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
    expect(src).not.toMatch(HEBREW);
  });
});

// ── SurveySettings ──────────────────────────────────────────────────────────

describe('SurveyTemplates', () => {
  const tile = (locale: 'he' | 'en', key: string) => {
    const label = (locale === 'he' ? HE : EN).publish[`tpl_${key}`];
    return [...document.querySelectorAll('button')].find((b) => b.textContent?.endsWith(label))!;
  };

  it('Hebrew: the same question and answers as before', () => {
    const picked: SurveyTemplate[] = [];
    render(wrap('he', <SurveyTemplates onPick={(tpl) => picked.push(tpl)} />));
    for (const k of ['date', 'yesno', 'race', 'gear', 'workout', 'blank']) fireEvent.click(tile('he', k));
    expect(picked.map(({ key, question, options, multi }) => ({ key, question, options, multi }))).toEqual([
      { key: 'date', question: 'איזה ערב מתאים לכם?', options: ['', '', 'לא אוכל להגיע'], multi: true },
      { key: 'yesno', question: '', options: ['כן', 'לא'], multi: undefined },
      { key: 'race', question: 'מי רץ במרוץ?', options: ['נרשמתי', 'עוד לא החלטתי', 'לא הפעם'], multi: undefined },
      { key: 'gear', question: 'איזו מידה להזמין לך?', options: ['XS', 'S', 'M', 'L', 'XL'], multi: undefined },
      { key: 'workout', question: 'איזה אימון בא לכם?', options: ['', ''], multi: undefined },
      { key: 'blank', question: '', options: ['', ''], multi: undefined },
    ]);
  });

  it('English: the poll starts in English', () => {
    const picked: SurveyTemplate[] = [];
    render(wrap('en', <SurveyTemplates onPick={(tpl) => picked.push(tpl)} />));
    for (const k of ['date', 'yesno', 'race', 'gear', 'workout']) fireEvent.click(tile('en', k));
    expect(picked.map((p) => [p.question, ...p.options])).toEqual([
      ['Which evening works for you?', '', '', "I can't make it"],
      ['', 'Yes', 'No'],
      ["Who's running the race?", 'I signed up', "Haven't decided yet", 'Not this time'],
      ['Which size should we order for you?', 'XS', 'S', 'M', 'L', 'XL'],
      ['Which workout do you feel like?', '', ''],
    ]);
    expect(text()).not.toMatch(HEBREW);
  });
});

// ── AttendanceRSVP ──────────────────────────────────────────────────────────

describe('AttendanceRSVP', () => {
  let posts: Array<Record<string, unknown>>;
  beforeEach(() => {
    posts = [];
    localStorage.setItem('athlete_id', 'me');
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') { posts.push(JSON.parse(String(init.body))); return new Response('{}', { status: 200 }); }
      return new Response(JSON.stringify({ rsvp: { attending: true, groupLabel: packLabel(1) } }), { status: 200 });
    }));
  });

  it.each([
    ['he', ['דבוקה 1', 'דבוקה 2', 'דבוקה 3']],
    ['en', ['Pack 1', 'Pack 2', 'Pack 3']],
  ] as const)('%s: the pack buttons, the saved one picked, the label saved in Hebrew', async (locale, names) => {
    render(wrap(locale, <AttendanceRSVP />));
    await waitFor(() => expect(byText(names[0])).toBeTruthy());
    for (const n of names) expect(byText(n)).toBeTruthy();
    expect(byText(names[1])!.className).toMatch(/bg-brand-600/);
    expect(byText(names[0])!.className).not.toMatch(/bg-brand-600/);
    // A preset is not a free-text label, whatever the UI language.
    expect((document.querySelector('input') as HTMLInputElement).value).toBe('');
    await act(async () => { fireEvent.click(byText(names[2])!); });
    expect(posts.at(-1)?.groupLabel).toBe('דבוקה 3');
    if (locale === 'en') expect(text()).not.toMatch(HEBREW);
  });
});

// ── AiMentionButton ─────────────────────────────────────────────────────────

describe('AiMentionButton', () => {
  it.each(['he', 'en'] as const)('%s: mentions the bot by its stored name', async (locale) => {
    const insertText = vi.fn(async () => {});
    const upsertMentionEntity = vi.fn();
    const channel = { messageComposer: { textComposer: { text: '', insertText, upsertMentionEntity } } } as unknown as Channel;
    render(wrap(locale, <AiMentionButton channel={channel} />));
    const button = document.querySelector(`[aria-label="${(locale === 'he' ? HE : EN).runChat.aiAsk}"]`) as HTMLElement;
    await act(async () => { fireEvent.click(button); });
    expect(insertText).toHaveBeenCalledWith({ text: '@aicoach ' });
    expect(upsertMentionEntity).toHaveBeenCalledWith({ id: AI_USER_ID, mentionType: 'user', name: AI_USER_NAME });
    expect(AI_USER_NAME).toBe('מאמן AI');
  });
});

// ── NotificationPrefs ───────────────────────────────────────────────────────

describe('NotificationPrefs', () => {
  it.each(['he', 'en'] as const)('%s: each language named in itself', async (locale) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    render(wrap(locale, <NotificationPrefs athleteId="me" />));
    await waitFor(() => expect(text()).toContain((locale === 'he' ? HE : EN).notificationPrefs.languageHeader));
    expect(text()).toContain('עברית');
    expect(text()).toContain('English');
  });
  it('the endonyms', () => {
    expect(LANGUAGE_ENDONYM).toEqual({ he: 'עברית', en: 'English' });
  });
});

// ── ShareSheet ──────────────────────────────────────────────────────────────

describe('ShareSheet', () => {
  const subject = {
    kind: 'workout' as const,
    item: {
      id: 'feed-item-1234567890',
      activity: {
        id: 'a1', startTime: '2026-09-19 06:01:40', distance: 11400, duration: 2921,
        averagePace: 256, averageHr: 171, calories: 812, elevationGain: 94,
        activityName: 'Intervals', routePreview: [{ lat: 32, lng: 34 }, { lat: 32.1, lng: 34.1 }], paceBands: [270, 265, 258],
      } as FeedActivity,
    } as FeedItem,
  };
  it.each(['he', 'en'] as const)('%s: the card language toggle names each language in itself', async (locale) => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
    render(wrap(locale, <ShareSheet subject={subject} onClose={() => {}} />));
    const M = locale === 'he' ? HE : EN;
    await act(async () => { fireEvent.click(byText(M.shareSheet.tabText)!); });
    expect(text()).toContain(M.shareSheet.wordingTitle);
    const he1 = byText(LANGUAGE_ENDONYM.he)!;
    const en1 = byText(LANGUAGE_ENDONYM.en)!;
    expect(he1.getAttribute('aria-pressed')).toBe(String(locale === 'he'));
    expect(en1.getAttribute('aria-pressed')).toBe(String(locale === 'en'));
  });
});
