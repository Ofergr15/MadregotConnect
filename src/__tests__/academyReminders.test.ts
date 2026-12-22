import { describe, expect, it } from 'vitest';
import {
  coachesToRemind, isReminderKind, promiseBroken, reminderCopy, reminderObjectId, REMINDER_KINDS,
} from '@/lib/academy/reminders';
import { countPromises } from '@/lib/academy/service-promises';
import { KIND_CATEGORY } from '@/lib/notifications/prefs';

const row = (athleteId: string, coachIds: string[], p: Partial<{ plan: 'ready' | 'open' | 'late'; replyLate: boolean; contactLate: boolean }> = {}) =>
  ({ athleteId, coachIds, plan: p.plan ?? 'ready', replyLate: p.replyLate ?? false, contactLate: p.contactLate ?? false });

describe('academy reminders (Q-167 B4)', () => {
  it('knows exactly the three promise kinds', () => {
    expect([...REMINDER_KINDS]).toEqual(['plan', 'reply', 'contact']);
    expect(isReminderKind('plan')).toBe(true);
    expect(isReminderKind('pain')).toBe(false);
    expect(isReminderKind(undefined)).toBe(false);
  });

  it('a plan promise is broken when it is open or late, the same rule countPromises counts', () => {
    expect(promiseBroken(row('a', [], { plan: 'open' }), 'plan')).toBe(true);
    expect(promiseBroken(row('a', [], { plan: 'late' }), 'plan')).toBe(true);
    expect(promiseBroken(row('a', []), 'plan')).toBe(false);
    expect(promiseBroken(row('a', [], { replyLate: true }), 'reply')).toBe(true);
    expect(promiseBroken(row('a', [], { contactLate: true }), 'contact')).toBe(true);
  });

  it('counts per coach, a shared trainee for each, and agrees with countPromises for a single kind', () => {
    const rows = [row('t1', ['c1'], { plan: 'late' }), row('t2', ['c1', 'c2'], { plan: 'open' }), row('t3', ['c3'])];
    const m = coachesToRemind(rows, 'plan');
    expect(Object.fromEntries(m)).toEqual({ c1: 2, c2: 1 });
    expect(Object.fromEntries(m)).toEqual(countPromises(rows).byCoach);
  });

  it('`only` narrows and never adds a coach with nothing broken', () => {
    const rows = [row('t1', ['c1'], { replyLate: true }), row('t2', ['c2'])];
    expect(Object.fromEntries(coachesToRemind(rows, 'reply', new Set(['c1', 'c2', 'cX'])))).toEqual({ c1: 1 });
    expect(coachesToRemind(rows, 'reply', new Set(['c2'])).size).toBe(0);
  });

  it('keys the object on kind and plan week', () => {
    expect(reminderObjectId('contact', '2026-12-13')).toBe('contact:2026-12-13');
  });

  it('has copy for every kind in he and en, with the count', () => {
    for (const k of REMINDER_KINDS) {
      for (const l of ['he', 'en'] as const) {
        const c = reminderCopy(k, 3, l);
        expect(c.title.length).toBeGreaterThan(0);
        expect(c.body).toContain('3');
      }
    }
  });

  it('is a management notification (the coach can turn it down in settings)', () => {
    expect(KIND_CATEGORY.academy_service_reminder).toBe('management');
  });
});
