import { describe, expect, it } from 'vitest';
import {
  buildCoachCards,
  coachSummaryParts,
  unpairedTrainees,
} from '@/lib/academy/coach-board';
import type { AcademyMember } from '@/lib/academy/members';

const m = (athleteId: string, coach: string | null, o: Partial<AcademyMember> = {}): AcademyMember => ({
  athleteId, name: athleteId, academyCoachId: coach, approved: true, status: 'active',
  plannedCount: 4, completedCount: 3, attention: [], avatarUrl: null, ...o,
} as unknown as AcademyMember);

describe('buildCoachCards', () => {
  const coaches = [
    { id: 'dana', name: 'Dana', avatarUrl: null, trainees: 0 },
    { id: 'avi', name: 'Avi', avatarUrl: null, trainees: 0 },
  ];
  const members = [
    m('t1', 'dana', { attention: ['inactive'] }),
    m('t2', 'dana', { attention: ['low_adherence'], completedCount: 1 }),
    m('t3', 'dana'),
    m('t4', null),
  ];

  it('counts behind and not running, and how much of the plan they ran', () => {
    const [dana, avi] = buildCoachCards(coaches, members);
    expect(dana).toMatchObject({ behind: 2, notRunning: 1 });
    expect(dana.completionRate).toBeCloseTo(7 / 12);
    expect(avi.completionRate).toBeNull();
  });

  it('there is no limit: a coach of thirty shows thirty and nothing about places', () => {
    const [dana] = buildCoachCards(coaches.slice(0, 1), Array.from({ length: 30 }, (_, i) => m(`x${i}`, 'dana')));
    expect(dana.trainees).toHaveLength(30);
    expect(dana).not.toHaveProperty('capacity');
  });
});

describe('unpairedTrainees', () => {
  it('is approved trainees with no coach', () => {
    const list = unpairedTrainees([m('a', null), m('b', 'dana'), m('c', null, { approved: false }), m('d', null, { status: 'removed' })]);
    expect(list.map(x => x.athleteId)).toEqual(['a']);
  });
});

describe('coachSummaryParts', () => {
  it('numbers apart from words, so the view can isolate them', () => {
    const [card] = buildCoachCards([{ id: 'dana', name: 'Dana', avatarUrl: null, trainees: 0 }], [
      m('t1', 'dana', { attention: ['no_runs'] }), m('t2', 'dana'),
    ]);
    expect(coachSummaryParts(card)).toEqual([
      { value: '2', label: 'מתאמנים' },
      { value: '75%', label: 'בתוכנית' },
      { value: '1', label: 'לא רץ' },
    ]);
    expect(coachSummaryParts({ trainees: [], completionRate: null, notRunning: 0 })).toEqual([{ value: null, label: 'עוד אין מתאמנים' }]);
  });
});

