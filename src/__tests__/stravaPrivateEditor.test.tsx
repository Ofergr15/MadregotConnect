// @vitest-environment happy-dom
// The web run editor used to send visibility 'club' on every save, so adding a caption to a run
// that arrived private from Strava would have opened it to the club.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';

type Row = Record<string, any>;
const h = vi.hoisted(() => ({ saved: vi.fn(async (_id: string, _patch: unknown) => ({})) }));

vi.mock('next-intl', () => {
  const t = (k: string) => k; // one function: the editor reloads when `t` changes
  return { useTranslations: () => t, useLocale: () => 'he' };
});
vi.mock('next/link', () => ({ default: ({ children }: Row) => <a>{children}</a> }));
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ children, footer }: Row) => <div>{children}{footer}</div> }));
vi.mock('@/components/ShareSheet', () => ({ ShareSheet: () => null }));
vi.mock('@/lib/feed-client', async (orig) => ({
  ...(await orig<object>()),
  fetchFeedItemByActivity: async () => ({ item: { id: 'card', body: '', media: [], payload: null, activity: null, visibility: 'private' } }),
  updateFeedItem: h.saved,
}));
vi.mock('@/lib/activities-client', async (orig) => ({ ...(await orig<object>()), fetchPlanMatch: async () => ({ json: async () => ({}) }) }));

const { ActivitySyncEditor } = await import('@/components/ActivitySyncEditor');

async function open() {
  (globalThis as Row).IS_REACT_ACT_ENVIRONMENT = true;
  const el = document.createElement('div');
  document.body.appendChild(el);
  const activity = { id: 'r', distance: 5000, duration: 1500, average_pace: 300, activity_name: 'n' } as never;
  await act(async () => createRoot(el).render(<ActivitySyncEditor activity={activity} onClose={() => {}} />));
  return (text: string) => act(async () => { [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!.click(); });
}

beforeEach(() => { h.saved.mockClear(); });

it('saving without touching who sees it leaves that alone', async () => {
  const click = await open();
  await click('done');
  expect(h.saved).toHaveBeenCalledTimes(1);
  expect(h.saved.mock.calls[0][1]).not.toHaveProperty('visibility');
});

it('a tap sends it: how a member opens a run that Strava made private', async () => {
  const click = await open();
  await click('audienceEveryone');
  await click('done');
  expect(h.saved.mock.calls[0][1]).toMatchObject({ visibility: 'club', visibilityChosen: true });
});
