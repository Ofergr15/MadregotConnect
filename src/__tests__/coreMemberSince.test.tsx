// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

/** The core card printed "MEMBER SINCE" with the current year, so on 1 January everyone would have joined that year. */
let createdAt: string | null | undefined = null;
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'a1', isCoreRunner: true, isStaff: false, isSuperUser: false, role: 'core_runner' } }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (t: string) => (t === 'club_perks'
      ? { select: () => ({ eq: () => ({ order: async () => ({ data: [], error: null }) }) }) }
      : { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: createdAt === undefined ? null : { name: 'Runner One', gender: null, created_at: createdAt } }) }) }) }),
  }),
}));
let answer: unknown;
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: answer }) }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/podium/PodiumCard', () => ({ PodiumCard: () => null }));

const { GET } = await import('@/app/api/perks/core/route');
const { default: CorePage } = await import('@/app/(app)/dashboard/core/page');
const year = async (at: string | null | undefined) => {
  createdAt = at;
  return ((await (await GET(new Request('https://x.test/api/perks/core'))).json()) as { memberSinceYear: number | null }).memberSinceYear;
};
const card = (memberSinceYear?: number | null) => {
  answer = { preview: false, name: 'Runner One', memberSinceYear, clubCount: 0, perks: [] };
  return render(<NextIntlClientProvider locale="he" messages={he}><CorePage /></NextIntlClientProvider>).container.textContent;
};
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('core card: member since', () => {
  it('the route gives the year the account was opened, by the Israel date; null when not known', async () => {
    expect(await year('2026-03-10T08:00:00Z')).toBe(2026);
    expect(await year('2025-12-31T22:30:00Z')).toBe(2026);
    expect(await year(null)).toBeNull();
    expect(await year(undefined)).toBeNull();
    expect(await year('not a date')).toBeNull();
  });
  it('the card shows that year in 2027 too, and no line when it is not known', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'));
    expect(card(2026)).toContain('MEMBER SINCE 2026');
    cleanup();
    for (const none of [null, undefined]) { expect(card(none)).not.toContain('MEMBER SINCE'); cleanup(); }
  });
});
