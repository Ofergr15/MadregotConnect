import { describe, expect, it } from 'vitest';
import {
  isReminderKind, planReminders, readReminderTarget, REMINDER_TEXT_MAX, reminderKind, reminderPeople, reminderWho, type ReminderWho,
} from '@/lib/survey-reminders';
import { SURVEY_REMIND_BODY, SURVEY_STILL_OPEN_BODY, surveyReminderBody } from '@/lib/notifications/copy';

// A poll's additional notification (Ofer, 2027-01-01): to whom, in which words, and at which time.
const ASKED = ['a', 'b', 'c'];

describe('who the additional notification goes to', () => {
  it.each<[ReminderWho, string[]]>([['unanswered', ['b', 'c']], ['answered', ['a']], ['all', ASKED]])('%s', (who, expected) => {
    // 'x' answered and is no longer asked (moved pack): never in.
    expect(reminderPeople(who, ASKED, new Set(['a', 'x']))).toEqual(expected);
    expect(reminderWho(reminderKind(who))).toBe(who);
    expect(isReminderKind(reminderKind(who))).toBe(true);
  });
  it('a row written before this is for whoever has not answered', () => {
    expect(reminderWho('survey_reminder')).toBe('unanswered');
    expect(isReminderKind('survey')).toBe(false);
  });
});

describe('what the request says', () => {
  it('the web form names nobody: the old rule', () => {
    expect(readReminderTarget({ picked: ['day'] })).toEqual({ who: 'unanswered', text: null, chosen: false });
    expect(readReminderTarget({ who: 'everybody' }).chosen).toBe(false);
  });
  it('who and the words, trimmed and capped', () => {
    expect(readReminderTarget({ who: 'answered', text: '  נפגשים ב-6  ' })).toEqual({ who: 'answered', text: 'נפגשים ב-6', chosen: true });
    expect(readReminderTarget({ who: 'all', text: 'x'.repeat(500) }).text).toHaveLength(REMINDER_TEXT_MAX);
  });
});

describe('a poll with no close', () => {
  const now = new Date('2027-01-01T08:00:00Z');
  it('has only the times the staff picked', () => {
    const r = planReminders(null, ['day', 'hour'], ['2027-01-02T10:00:00.000Z', '2026-12-31T10:00:00.000Z'], now);
    expect(r.map((x) => [x.key, x.at, x.skip])).toEqual([['custom', '2026-12-31T10:00:00.000Z', true], ['custom', '2027-01-02T10:00:00.000Z', false]]);
  });
  it('an unreadable close plans nothing', () => {
    expect(planReminders('soon', ['day'], ['2027-01-02T10:00:00.000Z'], now)).toEqual([]);
  });
});

it('our own sentences are in the reader’s language, the staff’s words as written', () => {
  expect(surveyReminderBody(SURVEY_REMIND_BODY.he, 'en')).toBe(SURVEY_REMIND_BODY.en);
  expect(surveyReminderBody(SURVEY_STILL_OPEN_BODY.he, 'en')).toBe(SURVEY_STILL_OPEN_BODY.en);
  expect(surveyReminderBody('נפגשים ב-6', 'en')).toBe('נפגשים ב-6');
});
