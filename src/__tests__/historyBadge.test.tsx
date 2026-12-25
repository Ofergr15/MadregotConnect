// @vitest-environment happy-dom
// The history says of a week what the planner's badge says: published is not sent. The real route on an in-memory database.
import { cleanup, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import en from '../../messages/en.json';
import he from '../../messages/he.json';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let unread = false, reads = 0;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaff: async () => null }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
const { GET } = await import('@/app/api/plans/history/route');
const { default: Page } = await import('@/app/(app)/dashboard/history/page');

/** The newest first, as the page lists them. */
const WEEKS: Array<[string, string]> = [['none', 'pushed'], ['sent', 'pushed'], ['some', 'partial'], ['failed', 'pushed'], ['draft', 'draft']];
beforeEach(() => {
  unread = false; reads = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: { weekly_plans: ['id', 'coach_id', 'week_start_date', 'status', 'created_at', 'parsed_workouts'], workout_deliveries: ['id', 'plan_id', 'status'] },
    fail: (q) => { if (q.table !== 'workout_deliveries') return null; reads += 1; return unread ? { message: 'timeout' } : null; },
  });
  WEEKS.forEach(([id, status], i) => db.tables.weekly_plans.push({ id, coach_id: COACH_ID, week_start_date: `2026-12-${20 - i}`, status, created_at: '2026-10-01', parsed_workouts: {} }));
  db.tables.workout_deliveries.push({ id: '1', plan_id: 'sent', status: 'success' }, { id: '2', plan_id: 'some', status: 'success' }, { id: '3', plan_id: 'failed', status: 'failed' });
  vi.stubGlobal('fetch', async (url: string) => GET(new Request(`http://x${url}`) as never));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const badges = async (locale: 'he' | 'en') => {
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  await waitFor(() => expect(document.querySelectorAll('[role="button"]')).toHaveLength(WEEKS.length));
  return Array.from(document.querySelectorAll('[role="button"] .rounded-full')).map((b) => b.textContent);
};

it.each([['he', he.planner], ['en', en.planner]] as const)('%s: "sent" only with a delivery, from one read for the whole page', async (locale, t) => {
  expect(await badges(locale)).toEqual([t.published, t.pushed, t.partial, t.published, t.draft]);
  expect(reads).toBe(1);
});

it('the deliveries were not read: the weeks are shown, and it is said that it is not known', async () => {
  unread = true;
  expect(await badges('he')).toEqual([...Array(4).fill(he.planner.publishedUnknown), he.planner.draft]);
  expect(document.body.textContent).not.toContain(he.history.notDelivered);
});
