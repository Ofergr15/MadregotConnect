// @vitest-environment happy-dom
// The track beside "סוג הליווי" (`academy_track_from_form`): said, and set only by whoever may. Synthetic data only.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: h.data, mutate: async () => undefined }), apiHeaders: async () => ({}) }));
vi.mock('@/components/ui', () => ({ PartialNote: () => null, Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null) }));
vi.mock('@/components/academy/ZoneRows', () => ({ ZoneRows: () => null }));
import { TraineeSetupBanner } from '@/components/academy/TraineeSetup';

const t = he.traineeSetup;
const [MEET, ONLINE] = ['שילוב של תכנית און ליין עם מפגשים פיזיים', 'רק תכנית אימון און ליין ומעקב'];
let sent: Array<{ url: string; body: unknown }>, ok = true;
const flush = () => act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
const text = () => document.body.textContent ?? '';
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
const show = async (track: unknown, coachingType: string | null) => {
  h.data = { name: 'Test Runner', coachingType, bandId: null, bands: [], candidateId: null, fromTrainee: { medicalHistory: null, medicalDetails: null }, missing: [], ...(track ? { track } : {}) };
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><TraineeSetupBanner athleteId="a1" /></NextIntlClientProvider>);
  fireEvent.click(document.querySelector('button')!); await flush();
};
beforeEach(() => { sent = []; ok = true; vi.stubGlobal('fetch', async (url: string, init: { body: string }) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response('{}', { status: ok ? 200 : 500 }); }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('without a track in the answer the form is as before', async () => {
  await show(null, MEET);
  expect(text()).not.toContain(t.trackNone);
  expect(button(t.track_online)).toBeUndefined();
});
it('a coach reads it and that it differs, and has nothing to press', async () => {
  await show({ value: 'online', canSet: false }, MEET);
  expect(text()).toContain(`${t.track}: ${t.track_online}`);
  expect(text()).toContain(t.trackDiffers);
  expect(button(t.track_frontal)).toBeUndefined();
});
it('says nothing of a difference when they agree, and when nobody chose', async () => {
  await show({ value: 'online', canSet: false }, ONLINE);
  expect(text()).not.toContain(t.trackDiffers);
  cleanup();
  await show({ value: null, canSet: false }, ONLINE);
  expect(text()).toContain(t.trackNone);
  expect(text()).not.toContain(t.trackDiffers);
});
it('the manager sets it through the existing route; a failed save goes back', async () => {
  await show({ value: null, canSet: true }, MEET);
  fireEvent.click(button(t.track_frontal)!); await flush();
  expect(sent).toEqual([{ url: '/api/academy/online/track', body: { athleteId: 'a1', track: 'frontal' } }]);
  expect(button(t.track_frontal)!.getAttribute('aria-pressed')).toBe('true');
  ok = false; fireEvent.click(button(t.track_online)!); await flush();
  expect(text()).toContain(t.saveFailed);
  expect(button(t.track_online)!.getAttribute('aria-pressed')).toBe('false');
});
