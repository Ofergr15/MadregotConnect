// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { RunChatSessionProvider } from '@/components/run-chat/RunChatSession';
import { StravaRunCard } from '@/components/run-chat/StravaRunCard';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const LAPS = [1, 2].map((lap_index) => ({ lap_index, distance: 1000, moving_time: null, average_speed: null }));
const show = async (id: string, hidden: string[] | undefined, mine: object) => {
  const fetchMock = vi.fn(async () => Response.json({ laps: LAPS, run: mine }));
  vi.stubGlobal('fetch', fetchMock);
  const run = { id, name: 'run', date: '2026-12-01T06:00:00Z', distance_m: 10000, distance_km: 10, duration_s: 3000, pace: null, average_hr: null, lap_count: 2 };
  const ui = render(
    <NextIntlClientProvider locale="he" messages={he}>
      <RunChatSessionProvider chatId="c" supabaseToken="t" ownRun={false}>
        <StravaRunCard attachment={{ type: 'strava_run', version: 1, run, strava_url: null, chat_url: '', hidden } as never} />
      </RunChatSessionProvider>
    </NextIntlClientProvider>,
  );
  await waitFor(() => expect(ui.container.querySelector('table')).not.toBeNull());
  fireEvent.click(ui.getByRole('button', { name: he.runChat.expandDetails }));
  return ui.container.textContent!;
};

it('whoever may see them gets the figures the card was written without', async () => {
  const text = await show('r1', ['pace', 'heart_rate'], { pace: '5:00/km', average_hr: 150 });
  expect(text).toContain('5:00');
  expect(text).toContain('150 bpm');
});

it('anybody else sees none', async () => {
  const text = await show('r2', ['pace', 'heart_rate'], { pace: null, average_hr: null });
  expect(text).not.toContain('5:00');
  expect(text).not.toContain('bpm');
  expect(text).toContain('—');
});

it('a card from before is not filled in', async () => {
  expect(await show('r3', undefined, { pace: '5:00/km', average_hr: 150 })).not.toContain('5:00');
});
