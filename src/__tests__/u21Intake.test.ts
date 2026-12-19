import { describe, expect, it } from 'vitest';
import {
  U21_TRACKS, ageBand, ageOn, fieldVisible, pickKnownAnswers, screenSafety, validateU21Intake,
  type U21Answers,
} from '@/lib/u21/intake';

const NOW = new Date('2026-11-19T12:00:00Z');

function adult(over: U21Answers = {}): U21Answers {
  return {
    firstName: 'דניאל', lastName: 'לוי', email: 'test@example.com', phone: '050-1234567',
    birthDate: '2006-05-01', framework: 'שנת שירות', goal: 'גיבוש', experience: 'פחות משנה',
    runsPerWeek: '1–2', strengthExperience: 'מעט', availableDays: ['ראשון', 'שלישי'],
    sleepHours: '7–8', chestPain: 'no', fainting: 'no', bonePain: 'no', acuteInjury: 'no',
    ...over,
  };
}

describe('U21 tracks', () => {
  it('has the three spec prices', () => {
    expect(U21_TRACKS.map(t => [t.id, t.priceIls])).toEqual([['basic', 79], ['advanced', 119], ['pro', 219]]);
  });
});

describe('ageOn / ageBand', () => {
  it('counts whole years around the birthday', () => {
    expect(ageOn('2008-11-19', NOW)).toBe(18);
    expect(ageOn('2008-11-20', NOW)).toBe(17);
    expect(ageOn('2008-02-30', NOW)).toBeNull();
    expect(ageOn('nope', NOW)).toBeNull();
  });
  // The birthday turns at Israeli midnight, not when the UTC day turns (02:00 winter / 03:00 summer).
  it.each([
    ['winter, 16th', '2010-11-20', '2026-11-19T23:59:00+02:00', '2026-11-20T00:30:00+02:00', 15],
    ['winter, 18th', '2008-11-20', '2026-11-19T23:59:00+02:00', '2026-11-20T00:30:00+02:00', 17],
    ['summer, 16th', '2010-06-20', '2026-06-19T23:59:00+03:00', '2026-06-20T00:30:00+03:00', 15],
    ['summer, 18th', '2008-06-20', '2026-06-19T23:59:00+03:00', '2026-06-20T00:30:00+03:00', 17],
  ])('%s birthday: 23:59 Israel is the day before, 00:30 Israel is the day', (_label, birth, before, after, ageBefore) => {
    expect(ageOn(birth, new Date(before))).toBe(ageBefore);
    expect(ageOn(birth, new Date(after))).toBe(ageBefore + 1);
  });
  it('00:30 Israel on the 16th birthday passes intake; 23:59 the night before does not', () => {
    const b = { birthDate: '2010-11-20' };
    expect(validateU21Intake('basic', adult(b), new Date('2026-11-20T00:30:00+02:00')).age).toBe(16);
    expect(validateU21Intake('basic', adult(b), new Date('2026-11-20T00:30:00+02:00')).errors.birthDate).toBeUndefined();
    expect(validateU21Intake('basic', adult(b), new Date('2026-11-19T23:59:00+02:00')).errors.birthDate).toBeDefined();
  });
  it('bands', () => {
    expect(ageBand(15)).toBe('under16');
    expect(ageBand(17)).toBe('16-17');
    expect(ageBand(18)).toBe('18-21');
    expect(ageBand(22)).toBe('over21');
  });
});

describe('validateU21Intake', () => {
  it('accepts a complete adult intake', () => {
    const r = validateU21Intake('advanced', adult(), NOW);
    expect(r.errors).toEqual({});
    expect(r.ok).toBe(true);
    expect(r.age).toBe(20);
  });
  it('requires a known track', () => {
    expect(validateU21Intake('gold', adult(), NOW).errors.track).toBeDefined();
  });
  it('rejects ages outside 16-21', () => {
    expect(validateU21Intake('basic', adult({ birthDate: '2011-01-01' }), NOW).errors.birthDate).toBeDefined();
    expect(validateU21Intake('basic', adult({ birthDate: '2000-01-01' }), NOW).errors.birthDate).toBeDefined();
  });
  it('requires guardian name, phone and consent under 18', () => {
    const minor = adult({ birthDate: '2009-06-01' });
    const r = validateU21Intake('basic', minor, NOW);
    expect(Object.keys(r.errors).sort()).toEqual(['guardianConsent', 'guardianName', 'guardianPhone']);
    const ok = validateU21Intake('basic', { ...minor, guardianName: 'אמא', guardianPhone: '0521234567', guardianConsent: true }, NOW);
    expect(ok.ok).toBe(true);
  });
  it('does not ask an adult for a guardian', () => {
    expect(fieldVisible('guardianName', {}, 19)).toBe(false);
    expect(fieldVisible('guardianName', {}, 16)).toBe(true);
  });
  it('accepts a missing or empty phone (App Review 5.1.1(v))', () => {
    expect(validateU21Intake('pro', adult({ phone: undefined }), NOW).ok).toBe(true);
    expect(validateU21Intake('pro', adult({ phone: '  ' }), NOW).ok).toBe(true);
    expect(validateU21Intake('pro', adult({ phone: '050-1234567' }), NOW).ok).toBe(true);
  });
  it('rejects bad email, phone, options and missing safety answers', () => {
    const r = validateU21Intake('pro', adult({ email: 'x', phone: '123', runsPerWeek: '9', chestPain: undefined }), NOW);
    expect(r.errors).toMatchObject({ email: expect.any(String), phone: expect.any(String), runsPerWeek: expect.any(String), chestPain: expect.any(String) });
  });
});

describe('screenSafety (draft list)', () => {
  it('no flags when all answers are no', () => {
    expect(screenSafety(adult()).flagged).toBe(false);
  });
  it('any yes flags, naming which', () => {
    const r = screenSafety(adult({ bonePain: 'yes' }));
    expect(r.flagged).toBe(true);
    expect(r.flags.bone_pain).toBe(true);
    expect(r.flags.chest_pain).toBe(false);
  });
});

describe('pickKnownAnswers', () => {
  it('drops unknown keys and hidden guardian fields for adults', () => {
    const out = pickKnownAnswers({ ...adult(), evil: 'x', guardianName: 'y' }, 20);
    expect(out.evil).toBeUndefined();
    expect(out.guardianName).toBeUndefined();
    expect(out.firstName).toBe('דניאל');
  });
});

describe('validateU21Intake — runtime types', () => {
  it.each([
    ['firstName', true], ['email', true], ['phone', true], ['birthDate', 20060501],
    ['goal', { x: 1 }], ['runsPerWeek', 3], ['chestPain', false], ['weeklyKm', 30],
    ['availableDays', 'ראשון'], ['availableDays', [1, 2]], ['framework', ['תיכון']],
  ] as const)('rejects %s = %j', (key, value) => {
    const r = validateU21Intake('basic', adult({ [key]: value as never }), NOW);
    expect(r.ok).toBe(false);
    expect(r.errors[key]).toBeDefined();
  });
  it('type-checks optional fields too', () => {
    for (const [k, v] of [['fitnessResults', 5], ['equipment', 'מתח'], ['injuries', true], ['preferences', []], ['targetDate', 1]] as const) {
      expect(validateU21Intake('basic', adult({ [k]: v as never }), NOW).errors[k]).toBeDefined();
    }
  });
  it('accepts only a boolean for the guardian checkbox', () => {
    const minor = adult({ birthDate: '2009-06-01', guardianName: 'אמא', guardianPhone: '0521234567' });
    expect(validateU21Intake('basic', { ...minor, guardianConsent: 'true' }, NOW).errors.guardianConsent).toBeDefined();
    expect(validateU21Intake('basic', { ...minor, guardianConsent: true }, NOW).ok).toBe(true);
  });
});
