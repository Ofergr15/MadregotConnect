// @vitest-environment happy-dom
// The web run editor saved the whole list of hidden stats as it was when it opened, so one that was hidden meanwhile in the app was shown again.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({
  hidden: [] as unknown, reads: 0, fail: false, itemId: 'card',
  saved: vi.fn(async (_id: string, _patch: Record<string, unknown>) => ({})),
}));
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => <div>{children}{footer}</div> }));
vi.mock('@/components/ShareSheet', () => ({ ShareSheet: () => null }));
vi.mock('@/lib/feed-client', async (orig) => ({
  ...(await orig<object>()),
  fetchFeedItemByActivity: async () => {
    h.reads += 1;
    if (h.fail) throw new Error('Request failed (500)');
    return { item: { id: h.itemId, body: '', media: [], payload: { hiddenFields: h.hidden }, activity: null, visibility: 'club' } };
  },
  updateFeedItem: h.saved,
}));
vi.mock('@/lib/activities-client', async (orig) => ({ ...(await orig<object>()), fetchPlanMatch: async () => ({ json: async () => ({}) }) }));
import { ActivitySyncEditor } from '@/components/ActivitySyncEditor';

const t = he.feed.syncEditor;
const onClose = vi.fn();
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!;
const click = (text: string) => act(async () => { fireEvent.click(button(text)); });
const open = async (hidden: unknown) => {
  h.hidden = hidden;
  const activity = { id: 'r', distance: 5000, duration: 1500, average_pace: 300, activity_name: 'n' } as never;
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><ActivitySyncEditor activity={activity} onClose={onClose} /></NextIntlClientProvider>); });
};
const sent = () => h.saved.mock.calls.map(([, patch]) => patch.hiddenFields);
beforeEach(() => { Object.assign(h, { reads: 0, fail: false, itemId: 'card' }); h.saved.mockClear(); onClose.mockClear(); });
afterEach(cleanup);

it('nothing changed here: the list is not sent, so what was hidden meanwhile stays hidden', async () => {
  await open(['calories']);
  h.hidden = ['calories', 'heart_rate'];
  await click(t.done);
  expect(h.saved).toHaveBeenCalledTimes(1);
  expect(h.saved.mock.calls[0][1]).not.toHaveProperty('hiddenFields');
  expect(onClose).toHaveBeenCalledTimes(1);
});
it('a change goes on top of what is hidden now, and only the change', async () => {
  await open(['calories']);
  h.hidden = ['calories', 'power'];
  await click(t.hideHeartRate);
  await click(t.hideCalories);
  await click(t.done);
  expect(h.reads).toBe(2);
  expect(sent()).toEqual([['power', 'heart_rate']]);
});
it('hidden and shown again here is no change', async () => {
  await open([]);
  h.hidden = ['calories'];
  await click(t.hideCalories);
  await click(t.hideCalories);
  await click(t.done);
  expect(sent()).toEqual([undefined]);
});
it('a value this page does not draw is kept', async () => {
  await open(['weights', 'later']);
  await click(t.hidePower);
  await click(t.done);
  expect(sent()).toEqual([['weights', 'later', 'power']]);
});
it('shown meanwhile elsewhere, and not touched here: stays shown; no list at all is an empty one', async () => {
  await open(['calories']);
  h.hidden = null;
  await click(t.hideHeartRate);
  await click(t.done);
  expect(sent()).toEqual([['heart_rate']]);
});
it.each([['no answer', { fail: true }], ['another post', { itemId: 'other' }]])('%s: nothing is saved, it is said, and what was chosen stays for another try', async (_n, now) => {
  await open([]);
  Object.assign(h, now);
  await click(t.hideCalories);
  await click(t.done);
  expect(h.saved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain(t.hiddenNotRead);
  expect(button(t.hideCalories).getAttribute('aria-pressed')).toBe('true');
  Object.assign(h, { fail: false, itemId: 'card', hidden: ['heart_rate'] });
  await click(t.done);
  expect(sent()).toEqual([['heart_rate', 'calories']]);
  expect(onClose).toHaveBeenCalledTimes(1);
});
