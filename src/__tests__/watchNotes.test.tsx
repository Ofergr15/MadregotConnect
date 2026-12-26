// @vitest-environment happy-dom
// Row 174: the coach reads on the website which day a cancelled workout was taken off, and which one may still be on the watch.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
import { WatchNotes } from '@/components/WatchNotes';
import { ResendButton } from '@/components/academy/PlansWeekStatus';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const text = () => (document.body.textContent ?? '').replace(/[\u2066\u2069]/g, '');
const show = (locale: 'he' | 'en', node: React.ReactElement) => render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);

describe('what a send says beside "sent"', () => {
  it('a cancelled workout went, in both languages', () => {
    show('he', <WatchNotes results={[{ athleteName: 'א', takenOff: { days: ['2026-12-24'] } }]} />);
    expect(text()).toBe('א: אימון שבוטל ירד מ-Garmin Connect: 24.12');
    cleanup();
    show('en', <WatchNotes results={[{ takenOff: { days: ['2026-12-24', '2026-12-25'] } }]} />);
    expect(text()).toBe('Cancelled workouts were taken off Garmin Connect: 24.12, 25.12');
  });
  it('one that may still be there, in both languages', () => {
    show('he', <WatchNotes results={[{ oldStays: true, days: ['2026-12-24'] }]} />);
    expect(text()).toBe('אימון קודם אולי עדיין בשעון: 24.12. אפשר לשלוח שוב את השבוע.');
    cleanup();
    show('en', <WatchNotes results={[{ oldStays: true, days: ['2026-12-24'] }]} />);
    expect(text()).toBe('An earlier workout may still be on the watch: 24.12. You can send the week again.');
  });
  it('two runners of one name, with the same line: both are shown, each under its own key', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const one = { athleteName: 'א', takenOff: { days: ['2026-12-24'] } };
    show('he', <WatchNotes results={[one, { ...one }]} />);
    expect(document.querySelectorAll('li')).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
  it('nothing to say: nothing is shown', () => {
    show('he', <WatchNotes results={[{ athleteName: 'א' }, { oldStays: ['2026-12-24'] }]} />);
    expect(text()).toBe('');
  });
});

it('"send again" of a trainee’s week shows it beside "sent"', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, workouts: 0, takenOff: { days: ['2026-12-24'], message: 'x', messageEn: 'x' } }), { status: 200 })));
  show('he', <ResendButton athleteId="a1" weekStart="2026-12-20" />);
  await act(async () => { fireEvent.click(document.querySelector('button')!); });
  await vi.waitFor(() => expect(text()).toContain('אימון שבוטל ירד מ-Garmin Connect: 24.12'));
});
