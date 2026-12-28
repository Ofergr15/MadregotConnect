import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { levelName } from '@/lib/academy/bands';
import { BAND_PACE_NOTE, OLD_BAND_PACE_NOTE, withBandNote, withoutBandNote } from '@/lib/academy/day-send';
import { bandSetCopy } from '@/lib/academy/loop-notify';
import { renderAcademyNewApplicant } from '@/lib/email/academy-new-applicant';

/** The academy's word is "רמה" (level). "דבוקה" is a club pace pack, and the stored names keep it. */
describe('the academy says level, not pack', () => {
  it('shows a stored band name and a stored form answer as a level', () => {
    expect(levelName('דבוקה 7')).toBe('רמה 7');
    expect(levelName(' דבוקה 7 הכנה לחצי מרתון')).toBe('רמה 7 הכנה לחצי מרתון');
    expect(levelName('דבוקה 4', 'en')).toBe('Level 4');
  });

  it('leaves any other name as written, and nothing as nothing', () => {
    for (const s of ['מתחילים', 'דבוקה', 'רמה 5', 'הדבוקה 4']) expect(levelName(s)).toBe(s);
    expect(levelName(null)).toBe('');
    expect(levelName(undefined)).toBe('');
  });

  it('the push and the staff mail', () => {
    expect(bandSetCopy('he', { band: 'דבוקה 4' })).toEqual({ title: '🎓 נקבעה לך רמה', body: 'רמה 4. הקצבים והיעד שלך מעודכנים. לחיצה פותחת את האקדמיה.' });
    expect(bandSetCopy('en', { band: 'דבוקה 4' })).toEqual({ title: '🎓 Your level is set', body: 'Level 4. Your paces and goal are updated. Tap to open the academy.' });
    const mail = renderAcademyNewApplicant({ name: 'Test Runner', email: 'a@example.com', phone: null, intake: { group: 'דבוקה 7 הכנה לחצי מרתון' } } as never);
    expect(mail).toContain('רמה 7 הכנה לחצי מרתון');
    expect(mail).not.toContain('דבוקה');
  });

  it('the pace line: a session saved with the old line gets the new one, never both', () => {
    expect(withBandNote(`${OLD_BAND_PACE_NOTE}\nקל`)).toBe(`${BAND_PACE_NOTE}\nקל`);
    expect(withBandNote(OLD_BAND_PACE_NOTE)).toBe(BAND_PACE_NOTE);
    expect(withoutBandNote(`${OLD_BAND_PACE_NOTE}\nקל`)).toBe('קל');
    expect(withoutBandNote(OLD_BAND_PACE_NOTE)).toBeNull();
  });

  it('the button under the level list says the name as the list does', () => {
    const src = readFileSync('src/components/academy/ManageMembersSheets.tsx', 'utf8');
    expect(src).toContain("t('placeInBand', { name: levelName(picked.name) })");
  });

  it('no text of the academy screens says pack, in both languages', () => {
    const own = ['academy', 'academyAdmin', 'academyBookList', 'academyImportFlow', 'academyMembers', 'academyMyView', 'academyOverview', 'academyPayments',
      'academyPlanComposer', 'academyQuickSheets', 'academyRegistrations', 'academyTestRegistry', 'actionCards', 'completion', 'manageMembersSheets',
      'testAnalysisSheet', 'traineeHeader', 'traineeSetup'] as const;
    const texts = (v: unknown): string[] => (typeof v === 'string' ? [v] : Object.values(v as object).flatMap(texts));
    // The name of a track, as the owner chose it (25.12, lib/academy/online.ts): only that name, whole, in that one place.
    expect([he.traineeSetup.track_frontal, en.traineeSetup.track_frontal]).toEqual(['אקדמיה בדבוקות', 'Academy in the packs']);
    // Bringing in a day of the CLUB's week asks for one of the club's three paces, and those are packs (763c5749e).
    expect([he.academyPlanComposer.groupLane, en.academyPlanComposer.groupLane]).toEqual(['{mark} דבוקה {lane}', '{mark} Pack {lane}']);
    const without = (all: typeof he) => ({ ...all, traineeSetup: { ...all.traineeSetup, track_frontal: '' }, academyPlanComposer: { ...all.academyPlanComposer, groupLane: '' } });
    const heOwn = without(he), enOwn = without(en as unknown as typeof he);
    for (const ns of own) {
      expect(texts(heOwn[ns]).filter((s) => s.includes('דבוק')), ns).toEqual([]);
      expect(texts(enOwn[ns]).filter((s) => /\bpacks?\b/i.test(s)), ns).toEqual([]);
    }
  });
});
