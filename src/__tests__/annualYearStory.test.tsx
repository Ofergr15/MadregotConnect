// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { YearStory } from '@/components/birthday/YearStory';
import { addDaysIso } from '@/lib/birthday-year/stats';
import type { BirthdayStory } from '@/lib/birthday-year/server';

/**
 * The annual story (Dec 31) plays the birthday story's slides over January to December. It has
 * its own opener and not one birthday word on any slide or picture; the birthday story keeps
 * every word it had (the second describe holds without the `annual` change too).
 */

let me = 'dana';
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => me }));

const BIRTHDAY = /מזל טוב|הולדת|🎂|birthday/i;

function story(from: string, to: string, birthday: string, firstRun: string, over: Partial<BirthdayStory> = {}): BirthdayStory {
  const total = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  // Every second day, 20 runs.
  const runDates = Array.from({ length: 20 }, (_, i) => addDaysIso(firstRun, i * 2));
  return {
    athleteId: 'dana', name: 'Dana', avatarUrl: null, birthday, gender: 'female', config: {},
    stats: {
      from, to, totalDays: total, km: 2450, runs: 20, hours: 210, elevM: 9000, calories: 150000,
      runDates, restDays: total - runDates.length, activeWeeks: 6, totalWeeks: 53, streak: null,
      months: [{ ym: from.slice(0, 7), km: 100 }], bestMonth: { ym: from.slice(0, 7), km: 100 },
      commonHour: 6, before7: 12, topWeekday: { day: 5, runs: 5 }, doubleDays: 4, over30: 1, avgKm: 10.2, outdoor: 18, treadmill: 2,
      longest: { km: 45.3, date: firstRun, name: null },
      bests: [{ key: 'fm', seconds: 11400, date: firstRun, activityId: 'f1' }],
      moment: { key: 'fm', activityId: 'f1', seconds: 11400, km: 42.2, date: firstRun, name: null, route: [{ lat: 32, lng: 34.7 }, { lat: 32.1, lng: 34.8 }] },
    } as BirthdayStory['stats'],
    ...over,
  };
}
const annualStory = (firstRun = '2026-01-01', to = '2026-12-31') => story('2026-01-01', to, '2026-12-31', firstRun);
const birthdayStory = () => story('2025-10-20', '2026-10-19', '2026-10-20', '2025-10-20', { config: { message: 'A word' } });

/** Every slide's text, by its key, plus the labels a screen reader hears. */
function slidesOf(node: React.ReactElement, locale: 'he' | 'en'): Record<string, string> {
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
  const out: Record<string, string> = { label: document.querySelector('.ys')?.getAttribute('aria-label') ?? '' };
  for (let i = 0; i < 16; i++) {
    const sl = document.querySelector('.sl.show')!;
    out[[...sl.classList].find((c) => c.startsWith('s-'))!.slice(2)] = sl.textContent ?? '';
    act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
  }
  return out;
}

afterEach(() => { cleanup(); me = 'dana'; });

describe('the annual story', () => {
  const play = (locale: 'he' | 'en', s = annualStory()) => slidesOf(<YearStory annual story={s} onClose={() => {}} />, locale);

  it('opens with the year, January to December, in both languages', () => {
    const h = play('he');
    expect(h.intro).toBe('השנה שלך בריצה2026 🏁Dana, זאת השנה שלך בריצה, מינואר ועד דצמבר.לחיצה שמאלה להמשך ‹');
    cleanup();
    expect(play('en').intro).toBe('Your year of running2026 🏁Dana, this is your year of running, from January to December.Tap left to continue ‹');
  });

  it('says the day it stops at while the year is not over', () => {
    expect(play('he', annualStory('2026-01-01', '2026-12-24')).intro).toContain('מינואר ועד 24.12.');
  });

  it.each(['he', 'en'] as const)('has no birthday word on any slide, the poster or the label (%s), a personal word included', (locale) => {
    const all = play(locale, { ...annualStory(), config: { message: 'A word' } });
    expect(Object.keys(all)).toEqual(expect.arrayContaining(['intro', 'thanks', 'km', 'days', 'moment', 'prs', 'long', 'rhythm', 'climb', 'more', 'summary']));
    for (const [key, text] of Object.entries(all)) expect(`${key}: ${text}`).not.toMatch(BIRTHDAY);
    expect(all.summary).toContain('🏁 2026');
  });

  it('counts rest days from the first run of the year, never from before it', () => {
    // First run on November 1: 61 days to December 31, 20 of them with a run.
    const days = play('he', annualStory('2026-11-01')).days;
    expect(days).toContain('41 ימי מנוחה מאז הריצה הראשונה של השנה.');
    expect(days).not.toContain('345');
    // The days before it are drawn as days without a run, not as rest.
    expect(days).toContain('בלי ריצה');
    // And they still count against "almost every day".
    expect(days).not.toContain('כמעט כל יום');
  });
});

describe('the birthday story is as it was', () => {
  it('opener, days, thanks and poster, to the owner', () => {
    const s = slidesOf(<YearStory story={birthdayStory()} onClose={() => {}} />, 'he');
    expect({ intro: s.intro, thanks: s.thanks, days: s.days.slice(0, 80), legend: s.days.slice(-9), poster: s.summary }).toMatchInlineSnapshot(`
      {
        "days": "הימים שרצת0ימים עם ריצה, מתוך 365כל ריבוע הוא יום. 345 ימי מנוחה בכל השנה.אוק׳ 2",
        "intro": "מזל טובDana! 🎂הנה השנה שלך בריצה, מיום ההולדת הקודם ועד היום.לחיצה שמאלה להמשך ‹",
        "legend": "9רצתמנוחה",
        "poster": "השנה שלDanaמ־20.10.25 עד 19.10.262,450ק״מ20ריצות20ימים3:10:00מרתון45.3ק״מ הכי ארוכה210שעות🎂 מזל טוב מכל המדרגותשיתוף התמונה הזו לסטורישמירת כל התמונות",
        "thanks": "מכל המדרגותDana, תודה.A wordמזל טוב 🎂 · כל המדרגות",
      }
    `);
  });

  it('opener, days, thanks and poster, to somebody else, in English', () => {
    me = 'someone-else';
    const s = slidesOf(<YearStory story={birthdayStory()} onClose={() => {}} />, 'en');
    expect({ intro: s.intro, thanks: s.thanks, days: s.days.slice(0, 80), legend: s.days.slice(-9), poster: s.summary }).toMatchInlineSnapshot(`
      {
        "days": "The days Dana ran0days with a run, out of 365Each square is a day. 345 rest days",
        "intro": "Happy birthdayDana! 🎂Here is Dana's year of running, from the last birthday to today.Tap left to continue ‹",
        "legend": "a runRest",
        "poster": "The year ofDanaFrom 20.10.25 to 19.10.262,450km20runs20days3:10:00Marathon45.3km, the longest210hours🎂 Happy birthday from all of MadregotShare this image to storySave all the images",
        "thanks": "From all of MadregotDana, thank you.A wordHappy birthday 🎂 · all of Madregot",
      }
    `);
  });
});
