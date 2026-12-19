import { describe, expect, it } from 'vitest';
import {
  closePreset, israelDateTime, israelLocalToIso, outOfNight, planReminders, readReminders, surveyWhen,
} from '@/lib/survey-reminders';

// The basic rules are in surveyReminders.test.ts; this file covers the edges: the two clock
// changes (2026: forward Fri 27 March 02:00, back Sun 25 October 02:00), boundaries, bad input.
const at = (date: string, time: string) => israelLocalToIso(date, time)!;
const il = (v: string | number) => { const x = israelDateTime(new Date(v).toISOString()); return `${x.date} ${x.time}`; };
const night = (date: string, time: string) => { const r = outOfNight(Date.parse(at(date, time))); return [il(r.ms), r.moved]; };

describe('israelLocalToIso / israelDateTime', () => {
  it('round-trips in winter and summer, with the weekday', () => {
    expect(at('2026-01-15', '20:00')).toBe('2026-01-15T18:00:00.000Z');
    expect(at('2026-07-15', '9:05')).toBe('2026-07-15T06:05:00.000Z');
    expect(israelDateTime('2026-07-15T06:05:00Z')).toEqual({ date: '2026-07-15', time: '09:05', dow: 3 });
  });
  it('uses the Israel day, not the UTC one', () => {
    expect(israelDateTime('2026-12-31T22:00:00Z')).toEqual({ date: '2027-01-01', time: '00:00', dow: 5 });
  });
  it.each([['', '20:00'], ['2026-10-29', ''], ['2026-10-29', '20:60'], ['2026-10-29', '24:00'], ['2026-10-29T', '20:00']])(
    'refuses %j %j', (d, t) => expect(israelLocalToIso(d, t)).toBeNull(),
  );
});

describe('closePreset', () => {
  it('rolls over a month and a year', () => {
    const now = new Date(at('2026-12-31', '12:00'));
    expect(closePreset('tomorrow', now).date).toBe('2027-01-01');
    expect(closePreset('week', now).date).toBe('2027-01-07');
  });
  it('late on the eve of the short day, tomorrow is still the next date', () => {
    const now = new Date(at('2026-03-26', '23:30'));
    expect(closePreset('today', now).date).toBe('2026-03-26');
    expect(closePreset('tomorrow', now).date).toBe('2026-03-27');
    expect(closePreset('week', now).date).toBe('2026-04-02');
  });
  it('just after midnight on the long day, tomorrow is not today', () => {
    const now = new Date(at('2026-10-25', '00:30'));
    expect(closePreset('tomorrow', now).date).toBe('2026-10-26');
    expect(closePreset('week', now).date).toBe('2026-11-01');
  });
});

describe('outOfNight', () => {
  it('07:00 and 21:59 stay, 22:00 and 06:59 move', () => {
    expect(night('2026-07-15', '07:00')).toEqual(['2026-07-15 07:00', false]);
    expect(night('2026-07-15', '21:59')).toEqual(['2026-07-15 21:59', false]);
    expect(night('2026-07-15', '22:00')).toEqual(['2026-07-16 07:00', true]);
    expect(night('2026-07-15', '06:59')).toEqual(['2026-07-15 07:00', true]);
  });
  it('rolls over the end of a month', () => {
    expect(night('2026-07-31', '23:00')).toEqual(['2026-08-01 07:00', true]);
  });
  it('is 07:00 on the wall the morning after the clocks go forward', () => {
    expect(night('2026-03-26', '23:00')).toEqual(['2026-03-27 07:00', true]);
  });
  it('is 07:00 on the wall the morning after the clocks go back', () => {
    expect(night('2026-10-24', '23:00')).toEqual(['2026-10-25 07:00', true]);
  });
});

describe('planReminders', () => {
  const now = new Date(at('2026-07-01', '12:00'));

  it('plans nothing without a valid close or anything picked', () => {
    expect(planReminders('nope', ['day'], [], now)).toEqual([]);
    expect(planReminders(at('2026-07-20', '20:00'), [], [], now)).toEqual([]);
  });
  it('keeps the clock time a week and a day before, across a clock change', () => {
    const r = planReminders(at('2026-10-25', '20:00'), ['day', 'week'], [], now);
    expect(r.map((x) => [x.key, il(x.at)])).toEqual([['week', '2026-10-18 20:00'], ['day', '2026-10-24 20:00']]);
  });
  it('counts back over the start of a month', () => {
    const r = planReminders(at('2026-08-01', '20:00'), ['day', 'week'], [], now);
    expect(r.map((x) => il(x.at))).toEqual(['2026-07-25 20:00', '2026-07-31 20:00']);
  });
  it('a reminder needs more than a minute from now', () => {
    const custom = ['2026-07-01T09:01:00.000Z', '2026-07-01T09:01:01.000Z'];
    expect(planReminders(at('2026-07-20', '20:00'), [], custom, now).map((x) => x.skip)).toEqual([true, false]);
  });
  it('a custom time at or after the close is skipped, and a malformed one dropped', () => {
    const close = at('2026-07-20', '20:00');
    const r = planReminders(close, [], [at('2026-07-21', '10:00'), close, 'nope', at('2026-07-10', '10:00')], now);
    expect(r.map((x) => [x.key, il(x.at), x.skip])).toEqual([
      ['custom', '2026-07-10 10:00', false],
      ['custom', '2026-07-20 20:00', true],
      ['custom', '2026-07-21 10:00', true],
    ]);
  });
  it('two night times that both move to 07:00 are sent once', () => {
    const r = planReminders(at('2026-07-20', '20:00'), [], [at('2026-07-09', '23:00'), at('2026-07-10', '02:00')], now);
    expect(r).toEqual([{ key: 'custom', at: at('2026-07-10', '07:00'), moved: true, skip: false }]);
  });
});

describe('readReminders', () => {
  it('ignores wrong shapes and repeated keys', () => {
    expect(readReminders({ picked: 'day', custom: 'x' })).toEqual({ picked: [], custom: [] });
    expect(readReminders({ picked: ['day', 'day'], custom: [5, null] })).toEqual({ picked: ['day'], custom: [] });
  });
  it('takes the first five valid custom times', () => {
    const days = [1, 2, 3, 4, 5, 6].map((d) => `2026-07-0${d}T10:00:00Z`);
    expect(readReminders({ custom: ['nope', ...days] }).custom).toEqual(days.slice(0, 5));
  });
});

describe('surveyWhen', () => {
  it('writes the Israel day, date and time', () => {
    expect(surveyWhen('2026-11-18T18:00:00Z')).toBe('ד׳ 18.11 · 20:00');
    expect(surveyWhen('2026-07-04T22:30:00Z', ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])).toBe('Sun 5.7 · 01:30');
  });
  it.each([null, undefined, '', 'nope'])('is empty for %j', (v) => expect(surveyWhen(v)).toBe(''));
});
