// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/** The core runner's chip and perks row on the owner's profile read from `profile.core`. */

const { api } = vi.hoisted(() => ({ api: { data: {} as Record<string, unknown> } }));
vi.mock('@/lib/api', () => ({ useApi: (url: string | null) => ({ data: url ? api.data[url] : undefined }) }));
vi.mock('@/lib/view-as-person', () => ({ announceReadOnly: () => {}, useViewAsReadOnly: () => false }));
vi.mock('@/components/GoalRaceBanner', () => ({ GoalRaceBanner: () => null }));
vi.mock('@/components/onboarding/SetupProgressCard', () => ({ SetupProgressCard: () => null }));
vi.mock('@/components/profile/MyWeekCard', () => ({ MyWeekCard: () => null }));

import { ProfileOverview } from '@/components/profile/ProfileOverview';

const HEBREW = /[֐-׿]/;
const perks = (gender: string | null, tones: Array<string | null>) => ({ gender, perks: tones.map((tone) => ({ tone })) });

function mount(locale: 'he' | 'en', core?: ReturnType<typeof perks>, isCoreRunner = true) {
  api.data = { '/api/auth/me': { isCoreRunner }, '/api/perks/core': core };
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <ProfileOverview
        part="header" athleteId="me" athleteName="Dana Test" avatarUrl={null} initials="DT"
        uploadingPhoto={false} onPhotoClick={() => {}} onOpenSetup={() => {}} onEditProfile={() => {}}
      />
    </NextIntlClientProvider>,
  ).container;
}

afterEach(cleanup);

describe('ProfileOverview core copy', () => {
  it('renders the Hebrew as before, by gender', () => {
    const female = mount('he', perks('female', ['now', 'now', null])).textContent;
    for (const w of ['רצת גרעין', 'מדרגות · הגרעין', 'ההטבות שלי', '3 הטבות · 2 זמינות עכשיו']) expect(female).toContain(w);
    cleanup();
    expect(mount('he', perks(null, [])).textContent).toContain('רץ גרעין');
    cleanup();
    expect(mount('he', perks(null, ['now'])).textContent).toContain('הטבה אחת · 1 זמינות עכשיו');
  });

  it('shows the general line until the perks load', () => {
    expect(mount('he').textContent).toContain('הטבות לרצי הגרעין');
    cleanup();
    expect(mount('en').textContent).toContain('Perks for core runners');
  });

  it('renders English with no Hebrew, in text or labels', () => {
    const el = mount('en', perks('female', ['now', null]));
    for (const w of ['Core runner', 'Madregot · The core', 'My perks', '2 perks · 1 available now']) expect(el.textContent).toContain(w);
    expect(el.innerHTML).not.toMatch(HEBREW);
    cleanup();
    expect(mount('en', perks(null, ['now'])).textContent).toContain('1 perk · 1 available now');
  });

  it('shows none of it to a runner outside the core', () => {
    expect(mount('en', undefined, false).textContent).not.toContain('My perks');
  });
});
