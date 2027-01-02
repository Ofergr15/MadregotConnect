import { describe, expect, it } from 'vitest';
import { academyPackGoal, goalIn, recommendPlace, type PlacePack } from '@/lib/academy/recommend-place';
import { normalizeSettings } from '@/lib/academy/settings';

const H = 3600, M = 60;
const coaches = [{ id: 'c1', name: 'Coach One' }, { id: 'c2', name: 'Coach Two' }];
const packs: PlacePack[] = [
  { id: 'slow', name: 'B', goalSec: 4 * H, coachId: 'c2' },
  { id: 'fast', name: 'A', goalSec: 3 * H + 20 * M, coachId: 'c1' },
  { id: 'hurt', name: 'פצועים', goalSec: 5 * H, coachId: 'c1', injured: true },
  { id: 'free', name: 'C' },
];
const ask = (intake: object | null, over: Partial<Parameters<typeof recommendPlace>[0]> = {}) =>
  recommendPlace({ intake, track: 'teams', packs, coaches, onlineCoachId: 'c2', today: new Date('2027-01-02T12:00:00Z'), ...over });

describe('the time a pack is for', () => {
  it('reads a limit and nothing else', () => {
    expect(goalIn('SUB 3:20')).toBe(12000);
    expect(goalIn('סאב 3:20')).toBe(12000);
    expect(goalIn('מרתון עד 3:20')).toBe(12000);
    expect(goalIn('אימון למרתון באזור ה-3:30')).toBeNull();
    expect(goalIn('MARATHON')).toBeNull();
    expect(goalIn(null)).toBeNull();
  });
  it('a renamed pack goes by its new name, not by the goal it was created with', () => {
    expect(academyPackGoal({ name: 'סאב 3:20', marathonGoal: 'SUB 3:30' })).toBe(12000);
    expect(academyPackGoal({ name: 'A2', purpose: 'מרתון עד 3:40', marathonGoal: 'SUB 3:30' })).toBe(13200);
    expect(academyPackGoal({ name: 'דבוקה 5', purpose: 'אימון למרתון באזור ה-3:30', marathonGoal: 'SUB 3:30' })).toBe(12600);
  });
});

describe('TEAMS', () => {
  it('the fastest pack they are within, and its own coach; estimated from a shorter race', () => {
    expect(ask({ bestDistance: '10k', bestSeconds: 41 * M + 30 })).toMatchObject({
      kind: 'pack', code: 'fits_pack', packId: 'fast', packTitle: 'A', coachId: 'c1', coachName: 'Coach One', certainty: 'check', check: ['estimated'],
      reason: '10 ק״מ ב-41:30 שווה בערך למרתון 3:11, בתוך היעד של הדבוקה.',
    });
  });
  it('a marathon far from any limit is clear', () => {
    expect(ask({ bestDistance: 'marathon', bestSeconds: 3 * H + 40 * M })).toMatchObject({ packId: 'slow', certainty: 'clear', check: [] });
  });
  it('near a limit, on either side of it, asks to look again', () => {
    expect(ask({ bestDistance: 'marathon', bestSeconds: 3 * H + 19 * M })).toMatchObject({ packId: 'fast', check: ['near_limit'] });
    expect(ask({ bestDistance: 'marathon', bestSeconds: 3 * H + 21 * M })).toMatchObject({ packId: 'slow', check: ['near_limit'] });
  });
  it('a pack with no coach is still said, with no coach', () => {
    expect(ask({ bestDistance: 'marathon', bestSeconds: 3 * H }, { packs: [{ id: 'x', name: 'X', goalSec: 4 * H }] })).toMatchObject({ packId: 'x', coachId: null, coachName: null });
  });
  it('says what is missing and never guesses', () => {
    expect(ask(null)).toMatchObject({ kind: 'none', code: 'no_result', packId: null });
    expect(ask({ achievements: 'חצי מרתון 1:40' }).code).toBe('no_result');
    expect(ask({ bestDistance: 'half', bestSeconds: 6000 }, { packs: [{ id: 'free', name: 'C' }] }).code).toBe('no_pack_goals');
  });
  it('slower than every pack: nobody is put with the injured', () => {
    expect(ask({ bestDistance: 'marathon', bestSeconds: 4 * H + 30 * M })).toMatchObject({ kind: 'none', code: 'slower_than_packs' });
  });
});

describe('ONLINE, and who gets nothing', () => {
  it('the fixed coach, with no pack and no result', () => {
    expect(ask(null, { track: 'online' })).toMatchObject({ kind: 'coach', code: 'online_coach', packId: null, coachId: 'c2', coachName: 'Coach Two', certainty: 'clear' });
  });
  it('no fixed coach, or one who no longer coaches: nobody', () => {
    expect(ask(null, { track: 'online', onlineCoachId: null }).code).toBe('no_online_coach');
    expect(ask(null, { track: 'online', onlineCoachId: 'left' })).toMatchObject({ kind: 'none', coachId: null });
  });
  it('under 21, and no track', () => {
    expect(ask({ birthDate: '2007-01-03', bestDistance: 'half', bestSeconds: 6000 }).code).toBe('under_21');
    expect(ask({ bestDistance: 'half', bestSeconds: 6000 }, { track: null }).code).toBe('no_track');
  });
});

it('the fixed coach is kept in the settings; anything that is not an id is nobody', () => {
  expect(normalizeSettings({ onlineCoachId: 'c2' }).onlineCoachId).toBe('c2');
  for (const v of [undefined, '', 5, null]) expect(normalizeSettings({ onlineCoachId: v }).onlineCoachId).toBeNull();
});
