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
  it('the message waits for an approval, or was not sent: once, however many runners', () => {
    show('he', <WatchNotes results={[{ messageWaits: true }, { messageWaits: true }, { messageLost: true }, {}]} />);
    expect(Array.from(document.querySelectorAll('li')).map((l) => l.textContent)).toEqual([he.publish.watchMessageWaits, he.publish.watchMessageLost]);
  });
  it('one that may still be there, in both languages', () => {
    show('he', <WatchNotes results={[{ oldStays: true, days: ['2026-12-24'] }]} />);
    expect(text()).toBe('אימון קודם אולי עדיין בשעון: 24.12. אפשר לשלוח שוב את השבוע.');
    cleanup();
    show('en', <WatchNotes results={[{ oldStays: true, days: ['2026-12-24'] }]} />);
    expect(text()).toBe('An earlier workout may still be on the watch: 24.12. You can send the week again.');
  });
  it('a day where nothing went, and a day where one of the workouts did not, each in its own words', () => {
    const r = { oldStays: true, code: 'ran-unclear', days: ['2026-12-24', '2026-12-25'], unclearDays: ['2026-12-24'] };
    show('he', <WatchNotes results={[r]} />);
    expect([...document.querySelectorAll('li')].map((l) => l.textContent!.replace(/[\u2066\u2069]/g, ''))).toEqual([
      'אחד מאימוני היום לא נשלח, כי כבר בוצע אימון ביום הזה: 25.12', expect.stringMatching(/השעון לא עודכן.*: 24\.12$/)]);
    cleanup();
    show('en', <WatchNotes results={[{ ...r, days: ['2026-12-25'], unclearDays: [] }]} />);
    expect(text()).toBe("One of the day's workouts was not sent, because a workout was already done that day: 25.12");
    cleanup();
    show('he', <WatchNotes results={[{ ...r, unclearDays: undefined }]} />);
    expect(text()).toMatch(/השעון לא עודכן.*24\.12, 25\.12$/);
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
