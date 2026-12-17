import { describe, expect, it } from 'vitest';
import {
  CORE_RUNNER_LABEL,
  CORE_RUNNER_LABEL_PLURAL,
  CORE_RUNNER_MARK,
  CORE_RUNNER_ROLE,
  isCoreRunner,
  isLegacyCoreRunner,
  type CoreRunnerLike,
} from '@/lib/core-runner';

// Synthetic subjects only. The companion file coreRunner.test.ts covers the
// basic reads; this one pins the constants, the strict-`true` semantics and the
// invariant between the two predicates.

describe('core-runner constants', () => {
  it('keeps the legacy role value the DB uses (migration 008)', () => {
    expect(CORE_RUNNER_ROLE).toBe('core_runner');
  });

  it('exposes the mark and the Hebrew labels as non-empty strings', () => {
    expect(CORE_RUNNER_MARK).toBe('🌰');
    expect(CORE_RUNNER_LABEL).toBe('רץ גרעין');
    expect(CORE_RUNNER_LABEL_PLURAL).toBe('רצי הגרעין');
  });
});

describe('isCoreRunner', () => {
  it('happy path: camel flag, snake flag, legacy role', () => {
    expect(isCoreRunner({ isCoreRunner: true })).toBe(true);
    expect(isCoreRunner({ is_core_runner: true })).toBe(true);
    expect(isCoreRunner({ role: 'core_runner' })).toBe(true);
  });

  it('a staff role with the flag is in — role and membership are orthogonal', () => {
    for (const role of ['admin', 'coach', 'academy_coach', 'runner', 'viewer']) {
      expect(isCoreRunner({ role, is_core_runner: true })).toBe(true);
      expect(isCoreRunner({ role, isCoreRunner: true })).toBe(true);
      expect(isCoreRunner({ role })).toBe(false);
    }
  });

  it('only a literal true counts as the flag (truthy values from loose JSON do not)', () => {
    const loose = [1, 'true', 'yes', {}, []] as unknown as boolean[];
    for (const v of loose) {
      expect(isCoreRunner({ isCoreRunner: v })).toBe(false);
      expect(isCoreRunner({ is_core_runner: v })).toBe(false);
    }
  });

  it('null / false / missing flags with no legacy role are out', () => {
    expect(isCoreRunner({})).toBe(false);
    expect(isCoreRunner({ isCoreRunner: null, is_core_runner: null, role: null })).toBe(false);
    expect(isCoreRunner({ isCoreRunner: false, is_core_runner: false, role: 'runner' })).toBe(false);
  });

  it('either flag is enough when the two namings disagree', () => {
    expect(isCoreRunner({ isCoreRunner: true, is_core_runner: false })).toBe(true);
    expect(isCoreRunner({ isCoreRunner: false, is_core_runner: true })).toBe(true);
  });

  it('matches the role exactly — no case folding or trimming', () => {
    expect(isCoreRunner({ role: 'Core_Runner' })).toBe(false);
    expect(isCoreRunner({ role: ' core_runner ' })).toBe(false);
    expect(isCoreRunner({ role: 'core-runner' })).toBe(false);
    expect(isCoreRunner({ role: '' })).toBe(false);
  });

  it('null and undefined subjects are out', () => {
    expect(isCoreRunner(null)).toBe(false);
    expect(isCoreRunner(undefined)).toBe(false);
  });

  it('tolerates a wider row shape (extra fields are ignored)', () => {
    const row = { id: 'a1', name: 'Synthetic Runner', role: 'runner', is_core_runner: true, group_id: 'g1' };
    expect(isCoreRunner(row)).toBe(true);
  });
});

describe('isLegacyCoreRunner', () => {
  it('happy path: role only, no flag', () => {
    expect(isLegacyCoreRunner({ role: 'core_runner' })).toBe(true);
    expect(isLegacyCoreRunner({ role: 'core_runner', isCoreRunner: null, is_core_runner: false })).toBe(true);
  });

  it('is no longer legacy once either flag is set', () => {
    expect(isLegacyCoreRunner({ role: 'core_runner', isCoreRunner: true })).toBe(false);
    expect(isLegacyCoreRunner({ role: 'core_runner', is_core_runner: true })).toBe(false);
  });

  it('a loose truthy flag does not count as converted', () => {
    const subject = { role: 'core_runner', is_core_runner: 1 as unknown as boolean };
    expect(isLegacyCoreRunner(subject)).toBe(true);
  });

  it('is false for flag-only members, other roles and empty subjects', () => {
    expect(isLegacyCoreRunner({ is_core_runner: true })).toBe(false);
    expect(isLegacyCoreRunner({ role: 'coach', isCoreRunner: true })).toBe(false);
    expect(isLegacyCoreRunner({ role: 'runner' })).toBe(false);
    expect(isLegacyCoreRunner({ role: 'CORE_RUNNER' })).toBe(false);
    expect(isLegacyCoreRunner({})).toBe(false);
    expect(isLegacyCoreRunner(null)).toBe(false);
    expect(isLegacyCoreRunner(undefined)).toBe(false);
  });
});

describe('invariant between the two predicates', () => {
  // Every combination of the three inputs.
  const flags: Array<boolean | null | undefined> = [true, false, null, undefined];
  const roles: Array<string | null | undefined> = ['core_runner', 'coach', 'runner', null, undefined];
  const subjects: CoreRunnerLike[] = [];
  for (const a of flags) for (const b of flags) for (const role of roles) {
    subjects.push({ isCoreRunner: a, is_core_runner: b, role });
  }

  it('legacy implies core runner', () => {
    for (const s of subjects) {
      if (isLegacyCoreRunner(s)) expect(isCoreRunner(s)).toBe(true);
    }
  });

  it('core runner = flagged OR legacy, and never both', () => {
    for (const s of subjects) {
      const flagged = s.isCoreRunner === true || s.is_core_runner === true;
      expect(isCoreRunner(s)).toBe(flagged || isLegacyCoreRunner(s));
      expect(flagged && isLegacyCoreRunner(s)).toBe(false);
    }
  });
});
