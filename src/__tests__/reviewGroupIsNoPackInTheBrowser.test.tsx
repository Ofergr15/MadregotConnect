// @vitest-environment happy-dom
// The App Review group comes from /api/groups marked `testOnly`. With a marathon goal on it, the one-day send
// screen gave it a pack number, and "pack 2" picked another pack's runners. Synthetic people only.
import { cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

let api: Record<string, unknown> = {};
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => ({ data: k ? api[k.split('?')[0]] : undefined, mutate: async () => undefined }),
  apiHeaders: async () => ({}),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => false }));
vi.mock('@/components/content/use-hub', () => ({ useContentLevels: () => ({ levels: null }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/FeedCard', () => ({ FeedCard: () => null }));

const { RecipientPicker, recipientIds, useRoster, EVERYONE } = await import('@/components/day-session/WatchSend');
const { default: PublishPage } = await import('@/app/(app)/dashboard/content/publish/page');

const REVIEW = 'Group 1 review';
/** Three packs, not in goal order, and the review group first. */
function club(reviewGoal: string) {
  api = {
    '/api/groups': { groups: [
      { id: 'review', name: REVIEW, marathonGoal: reviewGoal, testOnly: true },
      { id: 'slow', name: 'SUB 2:45', marathonGoal: 'SUB 2:45' }, { id: 'fast', name: 'SUB 2:30', marathonGoal: 'SUB 2:30' }, { id: 'mid', name: 'SUB 2:35', marathonGoal: 'SUB 2:35' },
    ] },
    '/api/athletes': { athletes: [['reviewer', 'review'], ['f', 'fast'], ['m', 'mid'], ['s', 'slow'], ['none', undefined]]
      .map(([id, group_id]) => ({ id, name: `runner ${id}`, group_id, status: 'active', hasGarmin: true })) },
  };
}
const draw = (el: React.ReactElement) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);
const roster = () => renderHook(() => useRoster()).result.current!;
const pack = (n: number) => recipientIds(roster(), { mode: 'pack', packs: [n - 1], picked: [] });

beforeEach(() => club('SUB 2:32'));
afterEach(cleanup);

describe('the one-day send screen: the review group is no pack', () => {
  it.each([['faster than all', '2:00'], ['between two packs', 'SUB 2:32'], ['equal to a pack', 'SUB 2:35'], ['none', '']])('its goal %s: each pack picks its own runners', (_n, goal) => {
    club(goal);
    expect(pack(1)).toEqual(['f']);
    expect(pack(2)).toEqual(['m', 'none']); // no pack is with the middle one, as before
    expect(pack(3)).toEqual(['s']);
  });

  it('everyone, and a person picked by name, are as before', () => {
    expect([...recipientIds(roster(), EVERYONE)].sort()).toEqual(['f', 'm', 'none', 'reviewer', 's']);
    expect(recipientIds(roster(), { mode: 'one', packs: [], picked: ['reviewer'] })).toEqual(['reviewer']);
  });

  it('by name, the group is listed under its own name, after the packs', () => {
    const r = draw(<RecipientPicker roster={roster()} paces={[null, null, null]} value={{ mode: 'one', packs: [], picked: [] }} onChange={() => {}} />);
    const text = r.container.textContent!;
    const at = ['● דבוקה 1', 'runner f', '● דבוקה 2', 'runner m', '● דבוקה 3', 'runner s', `● ${REVIEW}`, 'runner reviewer'].map((s) => text.indexOf(s));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(text.split('runner reviewer')).toHaveLength(2);
  });
});

describe('the publish screen: the review group is no pack', () => {
  it('the packs have their colours in goal order; the review group is last, by its own name and with no pack colour', () => {
    const r = draw(<PublishPage />);
    fireEvent.click(r.getByRole('tab', { name: he.publish.audGroup }));
    const chips = [...r.container.querySelectorAll('button[aria-pressed]')].filter((b) => b.querySelector('span[style]'))
      .map((b) => [b.textContent, (b.querySelector('span[style]') as HTMLElement).style.background.toLowerCase()]);
    expect(chips).toEqual([['דבוקה 1', '#16a34a'], ['דבוקה 2', '#159aff'], ['דבוקה 3', '#ff5315'], [REVIEW, '#bbbbbb']]);
  });
});
