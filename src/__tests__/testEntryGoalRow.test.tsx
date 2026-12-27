// @vitest-environment happy-dom
// The trainee's test card when only the goal could not be read: the card stands, the goal row does not.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

let entry: Record<string, unknown> = {};
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: (key: string | null) => ({ data: key?.includes('/tests/entry') ? entry : undefined, mutate: async () => {} }) }));
vi.mock('@/lib/view-as-person', () => ({ useViewAsReadOnly: () => false }));
const { TestEntryCard } = await import('@/components/academy/completion/TestEntryCard');

afterEach(cleanup);
const goalTitle = he.completion.self.goalTitle;
const open = (over: object) => {
  entry = { isMember: true, show: 'missing', test: { kind: 'none' }, coach: null, ...over };
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><TestEntryCard athleteId="t1" /></NextIntlClientProvider>);
  fireEvent.click(screen.getByText(he.completion.self.type));
};

it('unreadable goal: no goal row to save an empty goal from', () => {
  open({ goal: null, goalsStored: false, goalUnreadable: true });
  expect(screen.queryByText(goalTitle)).toBeNull();
  expect(screen.getByText(he.completion.self.titleNone)).toBeTruthy();
});

it('a goal that was read, even none, keeps the row', () => {
  open({ goal: { goalType: null, targetRace: null, targetRaceDate: null, goalTimeSec: null }, goalsStored: true });
  expect(screen.getByText(goalTitle)).toBeTruthy();
});
