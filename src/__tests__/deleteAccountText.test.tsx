// @vitest-environment happy-dom
// What a member reads before asking the club to delete the account: a request, its days, what goes, what may stay, whom to write to.
import { readFileSync } from 'node:fs';
import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { DELETE_CONTACT, DeleteAccountText } from '@/components/profile/DeleteAccountText';

afterEach(cleanup);
const LANGS = { he, en } as const;
const read = (lang: 'he' | 'en'): string => {
  const { container } = render(<NextIntlClientProvider locale={lang} messages={LANGS[lang]} timeZone="Asia/Jerusalem"><DeleteAccountText state="idle" onSend={() => {}} /></NextIntlClientProvider>);
  return container.textContent ?? '';
};

describe('before a request to delete the account', () => {
  it.each(['he', 'en'] as const)('%s: a request, 7 days, both lists and the mailbox', (lang) => {
    const text = read(lang);
    const d = LANGS[lang].profile.deleteAsk;
    for (const line of Object.values(d)) expect(text).toContain(line);
    expect(d.request).toContain('7');
    expect(screen.getByRole('link').getAttribute('href')).toBe(`mailto:${DELETE_CONTACT}`);
  });

  it('what the manual step leaves is never said to be removed', () => {
    const { goes, stays } = he.profile.deleteAsk;
    for (const word of ['נקודות ההתחלה', 'קובצי המסלול', 'שם המקום', 'הקפות, שעשויות לכלול מיקום', 'רישום המיילים', 'התוכניות', 'התגובות', 'הצ׳אטים', 'זיהוי הפנים', 'דיווחים', 'Apple']) {
      expect(stays).toContain(word);
      expect(goes).not.toContain(word);
    }
    expect(goes).toContain('מפת המסלול שמוצגת בכל ריצה'); // the map only: points, laps and files stay
    // Migration 193 is what the club runs: every removed thing is in it.
    const sql = readFileSync('supabase/migrations/193_settings_profile.sql', 'utf8');
    for (const col of ['avatar_url', 'phone', 'birth_date', 'height_cm', 'weight_kg', 'garmin_auth', 'strava_auth', 'route_preview', 'feed_items']) expect(sql).toContain(col);
  });

  it('the days are the ones of the request route', () => {
    expect(readFileSync('src/app/api/account/delete-request/route.ts', 'utf8')).toMatch(/SLA_DAYS = 7;/);
    expect(readFileSync('src/lib/email/index.ts', 'utf8')).toContain(`|| '${DELETE_CONTACT}'`);
    expect(he.profile.deleteSent).toContain('7');
    expect(en.profile.deleteSent).toContain('7');
  });
});
