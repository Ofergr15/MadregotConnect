// @vitest-environment happy-dom
// Academy screens whose save failed in silence: the settings, the results board, the sign-ups, and the move's reminder.
// Each is asked with a refusal and with no answer at all. Synthetic data only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ write: 'refuse' as 'refuse' | 'throw' | 'ok', reads: {} as Record<string, unknown>, writes: 0 }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: () => ({
    data: { summary: { done: 0, onTheWay: 0, stuck: 1 }, rows: [{ athleteId: 'a1', name: 'Dana Test', avatarUrl: null, phone: null, inviteUrl: null, email: null, at: 2, step: 'watch', owner: 'trainee', daysSinceMove: 7, stuck: true }] },
    isLoading: false, mutate: async () => {},
  }),
}));
vi.mock('@/components/academy/book/ui', async (orig) => ({
  ...(await orig<object>()), FlowOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/AthleteLink', () => ({ AthleteLink: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
import { AcademySettingsPanel } from '@/components/AcademySettings';
import { AcademyResults } from '@/components/AcademyResults';
import { MigrationBoard } from '@/components/academy/MigrationBoard';

beforeEach(() => {
  h.writes = 0;
  h.reads = {
    '/api/academy/settings': { settings: {} },
    '/api/academy/benchmarks': { results: [], tests: ['2000m'] },
    '/api/academy/benchmarks?status=pending': { results: [{ id: 'p', test_name: '2000m', athlete_name: 'Dana Test', athlete_id: null, time_seconds: 400, notes: null, recorded_on: null, rank: null }] },
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
    if (!init?.method) return new Response(JSON.stringify(h.reads[url] ?? {}));
    h.writes += 1;
    if (h.write === 'throw') throw new TypeError('offline');
    return new Response('{}', { status: h.write === 'ok' ? 200 : 503 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const alerts = () => Array.from(document.querySelectorAll('[role="alert"]')).map((e) => e.textContent);
async function press(node: React.ReactElement, find: () => Element | null | undefined) {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>); });
  await vi.waitFor(() => expect(find()).toBeTruthy());
  await act(async () => { fireEvent.click(find()!); });
  await vi.waitFor(() => expect(h.writes).toBe(1));
}
const byText = (text: string) => () => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text));

describe.each(['refuse', 'throw', 'ok'] as const)('the server: %s', (write) => {
  beforeEach(() => { h.write = write; });
  const said = (words: string) => vi.waitFor(() => expect(alerts()).toEqual(write === 'ok' ? [] : [words]));

  it('the academy settings', async () => {
    await press(<AcademySettingsPanel />, byText(he.academySettings.save));
    await said(he.academySettings.saveFailed);
  });
  it('a result that waits for approval', async () => {
    await press(<AcademyResults />, () => document.querySelector(`button[title="${he.academyResults.approve}"]`));
    await said(he.notificationRouting.actionFailed);
  });
  it('the reminder on the move board', async () => {
    await press(<MigrationBoard onClose={() => {}} onSelect={() => {}} />, byText(he.academyMigrationBoard.remindOne.split('{')[0].trim()));
    await said(he.academyImportFlow.remindFailed);
  });
});
