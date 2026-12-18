// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/**
 * One person's story screen (components/stories/StoryPerson) moved to next-intl under
 * `storyPerson`. Hebrew renders exactly as the hardcoded copy did. The day words and the
 * chip labels come from lib/stories/area and are still Hebrew in both locales.
 */

const TODAY = '2026-12-18'; // a Friday
const api: { person: unknown; prep: unknown; error?: unknown } = { person: null, prep: undefined };
const mutate = vi.fn(async () => undefined);

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => (key?.startsWith('/api/admin/stories/person')
    ? { data: api.person, error: api.error, mutate }
    : { data: key ? api.prep : undefined }),
}));
vi.mock('@/components/publish/PublishPreview', () => ({
  PreviewStage: () => null, FeedPreview: () => null, CheerCirclePreview: () => null, LockPreview: () => null,
  draftItem: () => ({}),
}));
vi.mock('@/components/birthday/BirthdayPrep', () => ({ BirthdayPrep: () => null }));
vi.mock('@/components/stories/WatchWeekStory', () => ({ WatchWeekStory: () => null }));

import { StoryPerson } from '@/components/stories/StoryPerson';

type Feature = 'birthday' | 'weekly' | 'annual';

function person(over: Record<string, unknown> = {}, effective: Record<string, unknown> = {}) {
  return {
    name: 'Dana Levi', avatarUrl: null, state: 'all', today: TODAY, pushed: false,
    effective: {
      on: true, reason: null, publishAt: '2026-12-18T04:00:00.000Z', until: '2026-12-21T04:00:00.000Z',
      displayDays: 3, feedPost: true, placement: 'both', sendPush: true, manualUntil: false, ...effective,
    },
    settings: { feed_post: true, send_push: true },
    push: { title: 'Hi', body: '' },
    instance: null,
    ...over,
  };
}

function show(locale: 'he' | 'en', feature: Feature = 'birthday') {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <StoryPerson feature={feature} athleteId="a1" period={TODAY} backHref="/back" />
    </NextIntlClientProvider>,
  );
  return document.body.textContent ?? '';
}

function button(label: string) {
  const btn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
  if (!btn) throw new Error(`no button ${label}`);
  return btn;
}

beforeEach(() => {
  api.person = person();
  api.error = undefined;
  api.prep = { rows: [{ athleteId: 'a1', name: 'Dana Levi', birthday: TODAY, config: { photos: { a: 'x', b: 'y' }, message: 'hey' } }] };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('StoryPerson i18n', () => {
  it('renders the original Hebrew for a birthday on the day', () => {
    const text = show('he');
    for (const s of [
      '‹ יום הולדת', 'איפה זה מופיע', 'כמה זמן', 'התראה לDana',
      // Today by its word, a far day with its weekday and date.
      '⭕ עיגול מדרגות · היום 06:00 עד ב׳ 21.12 06:00',
      '📰 פוסט בפיד · היום 06:00 עד ב׳ 21.12 06:00',
      '🔔 התראה לDana · היום 06:00',
      'העיגול: כל המועדון · ״השנה שלך״: רק Dana',
      'מה בפנים · לא חובה', '2 תמונות · יש מילה אישית', 'להכין',
      'לא לשלוח לDana השנה', 'שמירה', '🎂 לפרסם עכשיו',
    ]) expect(text).toContain(s);
  });

  it('says tomorrow by its word in the range', () => {
    api.person = person({}, { displayDays: 1 });
    expect(show('he')).toContain('היום 06:00 עד מחר 06:00');
  });

  it('renders the original Hebrew for the weekly story, off', () => {
    api.person = person({ state: 'off' });
    const text = show('he', 'weekly');
    for (const s of [
      '‹ סיכום שבועי', '▶ לצפות בסטורי של Dana', 'שבת מ־12:00 · ״Hi״', 'הסיפור: רק Dana',
      'לא לשלוח לDana הפעם', 'סיכום שבועי כבוי: נשמר, ויוצא כשמדליקים · להדליק',
    ]) expect(text).toContain(s);
  });

  it('renders the Hebrew fallbacks with no name, nothing on, and "only me"', () => {
    api.person = person({ name: null, state: 'self', settings: { feed_post: false, send_push: false } });
    api.prep = { rows: [] };
    const text = show('he');
    for (const s of [
      'כרגע זה לא מופיע בשום מקום: הפוסט, העיגול וההתראה כבויים.',
      'הפוסט והעיגול כבויים לכל המועדון (במסך יום הולדת, ״לכולם״)',
      'התראות כבויות לכל המועדון', 'נפתח כשיום הולדת דולק', 'לא לשלוח השנה',
      'יום הולדת במצב ״רק אני״: נשמר, ויוצא כשמדליקים',
    ]) expect(text).toContain(s);
    cleanup();
    expect(show('he', 'weekly')).toContain('▶ לצפות בסטורי של השבוע');
  });

  it('renders the skipped state, the manual range and the load error in Hebrew', () => {
    api.person = person({ instance: { skipped: true } }, { manualUntil: true });
    const text = show('he');
    for (const s of ['בכל זאת לשלוח', 'מתחיל', 'נגמר']) expect(text).toContain(s);
    cleanup();
    api.error = new Error('x');
    expect(show('he')).toBe('לא הצלחנו לטעון');
  });

  it.each([
    [200, {}, 'נשמר'],
    [200, { warning: 'x' }, 'נשמר · חלק מהבחירות יישמרו אחרי מיגרציה 162'],
    [400, { error: 'until_at in the past' }, 'הזמן עבר. בחרו שעה בעתיד.'],
    [400, { error: 'until_at before publish_at' }, 'הסוף לפני ההתחלה'],
    [500, {}, 'השמירה נכשלה'],
  ])('shows the Hebrew save result (%s %j)', async (status, json, message) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(json), { status })));
    show('he');
    await act(async () => { fireEvent.click(button('שמירה')); });
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe(message);
  });

  it('renders English', () => {
    const text = show('en');
    for (const s of [
      '‹ Birthday', 'Where it shows', 'How long', 'Notification to Dana', 'The circle: the whole club · “Your year”: only Dana',
      "What's inside · optional", '2 photos · has a personal word', "Don't send to Dana this year", 'Save', '🎂 Publish now',
    ]) expect(text).toContain(s);
    cleanup();
    api.person = person({ state: 'off' });
    const weekly = show('en', 'weekly');
    expect(weekly).toContain("▶ Watch Dana's story");
    expect(weekly).toContain('Weekly summary is off: saved, and goes out once turned on · Turn on');
  });

  it('carries no Hebrew in the English messages', () => {
    expect(JSON.stringify(en.storyPerson)).not.toMatch(/[֐-׿]/);
  });
});
