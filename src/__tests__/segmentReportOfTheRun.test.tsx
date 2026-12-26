// @vitest-environment happy-dom
// Item 149: a workout done on another day of the week. The coach's row has the run; its step by step asked for the runs of
// the planned day, and answered "no run on this day" beside a workout that is done, or graded another run.
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { useSegmentReport } from '@/components/academy/useSegmentReport';

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.unstubAllGlobals(); });

function Row({ runId }: { runId: string | null }) {
  useSegmentReport('trainee', '2026-12-22', true, runId);
  return null;
}
async function asked(runId: string | null): Promise<string[]> {
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (u: string) => { urls.push(u); return Response.json({ segments: [], aligned: false }); });
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Row runId={runId} /></NextIntlClientProvider>); });
  await act(async () => { root.unmount(); });
  return urls;
}

it('asks for the run the row was graded by', async () => {
  expect(await asked('run-1')).toEqual(['/api/academy/segments?athleteId=trainee&activityId=run-1']);
});
it('a row with no run asks by the day, as before', async () => {
  expect(await asked(null)).toEqual(['/api/academy/segments?athleteId=trainee&date=2026-12-22']);
});
