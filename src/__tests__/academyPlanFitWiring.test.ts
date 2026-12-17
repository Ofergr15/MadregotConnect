import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/**
 * How the composer uses the characterization answers, asserted by reading the source.
 *
 * No @testing-library/react in this repo, so the screen's contract is guarded the way the other
 * academy screens guard theirs. What only the component can get wrong here is BLOCKING on an
 * answer, or letting an absent answer become a default.
 */

const composer = readFileSync(join(process.cwd(), 'src/components/AcademyPlanComposer.tsx'), 'utf8');
const copy = he.academyPlanComposer;

describe('advisory, never blocking', () => {
  it('never disables a day or the push because of what the call said', () => {
    // The answers are weeks old by the second plan, and the coach knows things the table does not.
    // Every day of the week has to stay writable; the board just says so out loud first.
    const gated = /disabled=\{[^}]*(clash|fit\.|primaryInputs)/.test(composer);
    expect(gated).toBe(false);
    // The existing push guard is unchanged: empty board or no recipients, and nothing else.
    expect(composer).toContain('disabled={pushing || filledDays.length === 0 || selected.length === 0}');
  });

  it('keeps the clash on the day it is about rather than in a list at the bottom', () => {
    expect(composer).toContain('clashByDay.get(day)');
    expect(composer).toContain("t('clashOne', { name: clash[0] })");
    expect(copy.clashOne).toBe('{name}: אין אימון ביום זה');
  });
});

describe('an absent answer stays absent', () => {
  it('reads the map with an explicit null rather than defaulting a recipient', () => {
    // `planInputs[a.id] ?? null` is the whole rule: `plan-fit.ts` says nothing about a null, and
    // an empty object would have read as "trains no days" and clashed with the entire week.
    expect(composer).toContain('inputs: planInputs[a.id] ?? null');
  });

  it('renders the context strip only when there is something in it', () => {
    expect(composer).toContain('primaryInputs && primary && (');
    expect(composer).toContain('primaryInputs.availableDays.length > 0');
  });

  it('survives the fetch failing, like the book and the thresholds do', () => {
    const effect = composer.slice(composer.indexOf('/api/academy/plan-inputs'));
    expect(effect.slice(0, 400)).toContain('.catch(() => {})');
  });
});

describe('what the strip says', () => {
  it('shows the limitation verbatim and nothing derived from it', () => {
    expect(composer).toContain('{primaryInputs.limitation}');
    expect(composer).toContain("{t('limitation')} </span>{primaryInputs.limitation}");
    expect(copy.limitation).toBe('מגבלה:');
  });

  it('wraps every number in a bidi isolate, like the rest of the RTL screens', () => {
    // The isolate is the `<num>` tag in the message; `num` is what renders it.
    expect(composer).toContain('const num = (chunks: ReactNode) => <bdi dir="ltr">{chunks}</bdi>;');
    const strip = composer.slice(composer.indexOf("t('fromCall'"), composer.indexOf('{/* Day slots */}'));
    expect(strip).toContain("t.rich('currentVolume', { km: primaryInputs.weeklyKm, num })");
    expect(strip).toContain("t.rich('raceWeeks', { weeks: countdown.weeks, num })");
    for (const c of [copy, en.academyPlanComposer]) {
      expect(c.currentVolume).toContain('<num>{km}</num>');
      expect(c.raceWeeks).toContain('<num>{weeks}</num>');
    }
  });

  it('says "at least" when the week\'s total is only a floor', () => {
    expect(composer).toContain("j.partial ? t('atLeast', { km: j.plannedKm }) : j.plannedKm");
    expect(copy.atLeast).toBe('לפחות {km}');
  });
});

describe('one source for the findings', () => {
  it('derives every note from the single weekFit call', () => {
    expect(composer).toContain('const fit = useMemo(() => weekFit({');
    for (const key of ['fit.jumps', 'fit.unusedDays', 'fit.uncharacterised', 'fit.anything']) {
      expect(composer).toContain(key);
    }
    // No second opinion about who clashes: the component does not filter availableDays itself.
    expect(composer).not.toContain('availableDays.includes(day)');
  });

  it('reads a book day\'s volume from its steps and a written day\'s from its estimate', () => {
    // Two different mechanisms, which is exactly why the pure module takes numbers.
    expect(composer).toContain('getWorkoutKm(s.workout).min');
    expect(composer).toContain('entryVolume(s.entry.steps).distanceM / 1000');
    // A minutes-only session is unknown, not zero — zero would shrink the week and read as rest.
    expect(composer).toContain('km: km > 0 ? km : null');
  });
});
