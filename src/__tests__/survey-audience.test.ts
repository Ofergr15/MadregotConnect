import { describe, expect, it } from 'vitest';
import { surveyAudienceAllows, type SurveyAudience, type SurveyVoter } from '@/lib/survey-audience';

/**
 * The rule on its own, over a small synthetic roster. The routes that apply it (403 on a
 * vote from outside, names withheld) are covered in surveyAudienceVote.test.ts.
 */
const roster: SurveyVoter[] = [
  { id: 'fast', group_id: 'g1', is_academy: false },
  { id: 'fast-academy', group_id: 'g1', is_academy: true },
  { id: 'slow', group_id: 'g2', is_academy: false },
  { id: 'no-group-academy', group_id: null, is_academy: true },
  { id: 'blank', group_id: null, is_academy: null },
];
const everyone = roster.map((a) => a.id);

const poll = (audience_type: string | null, audience_id: string | null = null): SurveyAudience => ({ audience_type, audience_id });
const allowed = (s: SurveyAudience) => roster.filter((a) => surveyAudienceAllows(s, a)).map((a) => a.id);

describe('surveyAudienceAllows — who each audience lets in', () => {
  it('all: the whole club, with or without a group', () => {
    expect(allowed(poll('all'))).toEqual(everyone);
  });

  it('a poll with no audience type is club-wide', () => {
    expect(allowed(poll(null))).toEqual(everyone);
  });

  it('group: only that group', () => {
    expect(allowed(poll('group', 'g1'))).toEqual(['fast', 'fast-academy']);
    expect(allowed(poll('group', 'g2'))).toEqual(['slow']);
  });

  it('academy: every academy member whatever their group, and nobody whose flag is null', () => {
    expect(allowed(poll('academy'))).toEqual(['fast-academy', 'no-group-academy']);
  });

  it('athlete: exactly one person', () => {
    expect(allowed(poll('athlete', 'slow'))).toEqual(['slow']);
  });
});

describe('surveyAudienceAllows — edge cases', () => {
  it('a leftover audience_id does not narrow a club-wide or academy poll', () => {
    expect(allowed(poll('all', 'g1'))).toEqual(everyone);
    expect(allowed(poll(null, 'g1'))).toEqual(everyone);
    expect(allowed(poll('academy', 'g2'))).toEqual(['fast-academy', 'no-group-academy']);
  });

  it('a group poll with no target lets nobody in: a null id must not match a null group', () => {
    expect(allowed(poll('group', null))).toEqual([]);
  });

  it('an empty target matches nobody, even a row holding an empty value', () => {
    const empty: SurveyVoter = { id: '', group_id: '', is_academy: false };
    expect(surveyAudienceAllows(poll('group', ''), empty)).toBe(false);
    expect(surveyAudienceAllows(poll('athlete', ''), empty)).toBe(false);
  });

  it('an athlete poll with no target, or an unknown one, lets nobody in', () => {
    expect(allowed(poll('athlete', null))).toEqual([]);
    expect(allowed(poll('athlete', 'nobody'))).toEqual([]);
  });

  it('a group id is not an athlete id, nor the other way round', () => {
    expect(allowed(poll('athlete', 'g1'))).toEqual([]);
    expect(allowed(poll('group', 'fast'))).toEqual([]);
  });

  it.each(['pack', 'ALL', 'Group', ' all', ''])('an unknown audience type %j fails closed', (type) => {
    expect(allowed(poll(type, 'g1'))).toEqual([]);
  });
});
