import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { tenureOf, wholeMonths, israelDateOf } from '@/lib/lifecycle/tenure';
import { REASON_CODES, REASON_LABELS_HE, SLA_HOURS, isIsoDate, slaFor } from '@/lib/lifecycle/reasons';
import { slaOf } from '@/lib/lifecycle/server';
import { FEATURES } from '@/lib/features/flags';
import type { JourneyPerson } from '@/lib/onboarding/journey';

/**
 * Member lifecycle slice 1 (LIFECYCLE-SPEC §3, §7): tenure ("איתנו X חודשים"), the SLA colour on a request
 * waiting for a decision, the reason codes, and the flag row. Pure.
 */

const NOW = new Date('2026-12-22T10:00:00Z');

describe('tenure', () => {
  it('counts whole months between Israel dates', () => {
    expect(wholeMonths('2026-03-15', '2026-04-14')).toBe(0);
    expect(wholeMonths('2026-03-15', '2026-04-15')).toBe(1);
    expect(wholeMonths('2025-12-31', '2026-12-22')).toBe(11);
    expect(wholeMonths('2026-12-22', '2026-01-01')).toBe(0); // never negative
  });

  it('a timestamp is its Israel date: 22:30 UTC on the 31st is the 1st in Israel', () => {
    expect(israelDateOf('2026-05-31T22:30:00Z')).toBe('2026-06-01');
    expect(israelDateOf('2026-05-31')).toBe('2026-05-31');
  });

  it('club: approved_at first, else created_at; ends today while a member', () => {
    expect(tenureOf({ createdAt: '2026-01-01T08:00:00Z', approvedAt: '2026-05-20T08:00:00Z' }, NOW))
      .toEqual({ since: '2026-05-20', months: 7, basis: 'approved_at', endedAt: null });
    expect(tenureOf({ createdAt: '2026-01-01T08:00:00Z', approvedAt: null }, NOW))
      .toEqual({ since: '2026-01-01', months: 11, basis: 'created_at', endedAt: null });
  });

  it('academy: academy_joined_on when set; a club member\'s joined_on is ignored', () => {
    expect(tenureOf({ createdAt: '2025-01-01T08:00:00Z', approvedAt: '2025-01-02T08:00:00Z', isAcademy: true, academyJoinedOn: '2026-09-01' }, NOW))
      .toMatchObject({ since: '2026-09-01', months: 3, basis: 'academy_joined_on' });
    expect(tenureOf({ createdAt: '2026-09-01T08:00:00Z', isAcademy: false, academyJoinedOn: '2026-11-01' }, NOW)).toMatchObject({ basis: 'created_at' });
  });

  it('stops at removed_at for someone who left', () => {
    expect(tenureOf({ createdAt: '2026-01-10T08:00:00Z', removedAt: '2026-07-09T08:00:00Z' }, NOW))
      .toEqual({ since: '2026-01-10', months: 5, basis: 'created_at', endedAt: '2026-07-09' });
  });

  it('no date at all → null, not 0 months', () => {
    expect(tenureOf({ createdAt: null }, NOW)).toBeNull();
  });
});

describe('SLA on a request waiting for a decision', () => {
  it('green under 24h, amber from 24h, red from 72h (constants)', () => {
    expect(SLA_HOURS).toEqual({ warn: 24, late: 72 });
    expect([0, 23.9, 24, 71.9, 72, 500].map((h) => slaFor(h))).toEqual(['ok', 'ok', 'warn', 'warn', 'late', 'late']);
  });

  const person = (o: Partial<JourneyPerson>): JourneyPerson => ({
    key: 'k', lane: 'club', name: 'שם', athleteId: null, requestId: 'r', source: 'public-form', startedAt: '2026-12-01T00:00:00Z',
    at: 'approved', owner: 'staff', waitingSince: '2026-12-01T00:00:00Z', waitingHours: 30, stuck: true, reached: {}, sent: [], ...o,
  });

  it('only while staff owe the decision; null at every later step and on the academy lane', () => {
    expect(slaOf(person({}))).toBe('warn');
    expect(slaOf(person({ at: 'requested', owner: null, waitingHours: 80 }))).toBe('late');
    expect(slaOf(person({ at: 'watch', owner: 'member', waitingHours: 300 }))).toBeNull();
    expect(slaOf(person({ at: null, owner: null }))).toBeNull();
    expect(slaOf(person({ lane: 'academy' }))).toBeNull();
  });
});

describe('codes and the flag', () => {
  it('the reason codes are exactly the CHECK list of migration 458, each with a Hebrew label', () => {
    const sql = readFileSync('supabase/migrations/458_member_lifecycle.sql', 'utf8');
    const lists = [...sql.matchAll(/IN \(('moved'[^)]*)\)/g)].map((m) => m[1].split(',').map((s) => s.trim().replace(/'/g, '')));
    expect(lists.length).toBe(3);
    for (const l of lists) expect(l).toEqual([...REASON_CODES]);
    for (const c of REASON_CODES) expect(REASON_LABELS_HE[c]).toBeTruthy();
  });

  it('member_lifecycle is a flag row, default OFF', () => {
    expect(FEATURES.member_lifecycle.defaultEnabled).toBe(false);
  });

  it('effectiveOn must be a real calendar date', () => {
    expect(['2026-12-22', '2026-02-29', '2026-13-01', '22/12/2026', 5].map(isIsoDate)).toEqual([true, false, false, false, false]);
  });

  it('the history table has no FK to athletes beyond athlete_id (schemaEmbedAmbiguity)', () => {
    const sql = readFileSync('supabase/migrations/458_member_lifecycle.sql', 'utf8').replace(/--[^\n]*/g, '');
    expect((sql.match(/REFERENCES/g) ?? []).length).toBe(1);
    expect(sql).toMatch(/by_athlete_id\s+UUID,/);
  });
});
