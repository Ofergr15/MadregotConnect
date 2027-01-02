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
    expect(goalIn('SUB 3:20')).toEqual({ goalSec: 12000 });
    expect(goalIn('סאב 3:20')).toEqual({ goalSec: 12000 });
    expect(goalIn('מרתון עד 3:20')).toEqual({ goalSec: 12000 });
    expect(goalIn('אימון למרתון באזור ה-3:30')).toBeNull();
    expect(goalIn('MARATHON')).toBeNull();
    expect(goalIn(null)).toBeNull();
  });
  it('a renamed pack goes by its new name, not by the goal it was created with', () => {
    expect(academyPackGoal({ name: 'סאב 3:20', marathonGoal: 'SUB 3:30' })).toEqual({ goalSec: 12000 });
    expect(academyPackGoal({ name: 'A2', purpose: 'מרתון עד 3:40', marathonGoal: 'SUB 3:30' })).toEqual({ goalSec: 13200 });
    expect(academyPackGoal({ name: 'דבוקה 5', purpose: 'אימון למרתון באזור ה-3:30', marathonGoal: 'SUB 3:30' })).toEqual({ goalSec: 12600 });
  });
});

describe('the packs A1 to A6, as the owner wrote them', () => {
  const ranges = ['3:05-3:10', '3:15-3:20', '3:25-3:30', '3:35-3:40', '3:45-3:50', '3:55-4:00'];
  const A = (write: (r: string, n: number) => { name: string; purpose?: string }): PlacePack[] => ranges.map((r, i) => {
    const row = write(r, i + 1);
    return { id: `A${i + 1}`, name: row.name, coachId: 'c1', ...academyPackGoal({ ...row, marathonGoal: 'SUB 3:30' }) };
  });
  const run = (h: number, m: number, s = 0, packs = A((r, n) => ({ name: `A${n}`, purpose: r }))) => ask({ bestDistance: 'marathon', bestSeconds: h * H + m * M + s }, { packs });

  it('reads the range in the name or in the line, whichever way it is typed', () => {
    for (const t of ['3:05-3:10', 'A1 (3:05-3:10)', 'מרתון 3:05–3:10', '3:10 - 3:05', 'סאב 3:05-3:10', '\u200e3:05\u200e-3:10']) expect(goalIn(t), t).toEqual({ goalSec: 11400, fromSec: 11100 });
    for (const t of ['קצב 4:30-4:45', '4:30-4:45 לק״מ', 'חצי מרתון 1:30-1:35']) expect(goalIn(t), t).toBeNull();
  });
  it('inside a range: that pack, and it is clear', () => {
    ranges.forEach((r, i) => {
      for (const t of r.split('-')) { const [h, m] = t.split(':').map(Number); expect(run(h, m), t).toMatchObject({ packId: `A${i + 1}`, certainty: 'clear', check: [] }); }
    });
    expect(run(3, 7, 0, A((r, n) => ({ name: `A${n} (${r})` })))).toMatchObject({ packId: 'A1', coachId: 'c1' });
  });
  it('between two ranges: the slower pack, and staff look again', () => {
    expect(run(3, 12)).toMatchObject({ packId: 'A2', certainty: 'check', check: ['near_limit'], reason: 'מרתון ב-3:12:00, בין שתי דבוקות, וזו האיטית מביניהן.' });
    expect(run(3, 52)).toMatchObject({ packId: 'A6', check: ['near_limit'] });
  });
  it('faster than all of them: A1. Slower than all of them: A6, and staff look again', () => {
    expect(run(2, 55)).toMatchObject({ packId: 'A1', check: [], reason: 'מרתון ב-2:55:00, מהיר מהטווח של הדבוקה.' });
    expect(run(4, 0, 1)).toMatchObject({ kind: 'pack', code: 'slowest_pack', packId: 'A6', coachId: 'c1', certainty: 'check', check: ['slower_than_packs'],
      reason: 'מרתון ב-4:00:01, איטי מהיעד של כל הדבוקות, וזו האיטית מביניהן.' });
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
    expect(ask({ bestDistance: 'marathon', bestSeconds: 4 * H + 30 * M })).toMatchObject({ code: 'slowest_pack', packId: 'slow', check: ['slower_than_packs'] });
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
