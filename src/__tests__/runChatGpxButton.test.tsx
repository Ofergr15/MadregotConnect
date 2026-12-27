// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { TooltipProvider } from '@/components/ui/tooltip';
import { RunChatSessionProvider } from '@/components/run-chat/RunChatSession';
import { GpxButton } from '@/components/run-chat/GpxButton';

const fetchMock = vi.fn();
const opened: string[] = [];
beforeEach(() => {
  opened.length = 0; fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { opened.push(this.href); });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const show = (ownRun: boolean) => render(
  <NextIntlClientProvider locale="he" messages={he}>
    <TooltipProvider>
      <RunChatSessionProvider chatId="c1" supabaseToken="tok" ownRun={ownRun}><GpxButton activityId="r1" /></RunChatSessionProvider>
    </TooltipProvider>
  </NextIntlClientProvider>,
);

it('asks with the session, then opens the link it got', async () => {
  fetchMock.mockResolvedValue(Response.json({ url: 'https://signed/r1.gpx' }));
  const { getByRole, queryByRole } = show(true);
  fireEvent.click(getByRole('button', { name: he.runChat.gpxDownload }));
  await waitFor(() => expect(opened).toEqual(['https://signed/r1.gpx']));
  expect(fetchMock).toHaveBeenCalledWith('/api/activities/gpx?activityId=r1', { headers: { Authorization: 'Bearer tok', Accept: 'application/json' } });
  expect(queryByRole('alert')).toBeNull();
});

it.each([
  ['refused', () => Promise.resolve(Response.json({ error: 'No GPX' }, { status: 404 }))],
  ['no answer', () => Promise.reject(new Error('offline'))],
])('%s: says so, opens nothing, and can be tried again', async (_n, answer) => {
  fetchMock.mockImplementationOnce(answer).mockResolvedValue(Response.json({ url: 'https://signed/r1.gpx' }));
  const { getByRole, findByRole } = show(true);
  fireEvent.click(getByRole('button'));
  expect((await findByRole('alert')).textContent).toBe(he.runChat.gpxFailed);
  expect(opened).toEqual([]);
  fireEvent.click(getByRole('button'));
  await waitFor(() => expect(opened).toHaveLength(1));
});

it('nobody but the runner sees it', () => {
  expect(show(false).queryByRole('button')).toBeNull();
});
