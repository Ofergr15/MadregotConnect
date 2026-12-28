// "Is this runner an academy trainee?" could not be read: nobody but the admins may be shown the
// runner's pain or be told about it. It used to read as "a club runner". Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';

vi.mock('@/lib/notifications/routing', () => ({ rolesForKind: async () => null, recipientsForKind: async () => null }));
const { callerMaySeePain, painEyes, painRecipientIds, runnersCallerSeesAsStaff, staffWhoMaySeePain } = await import('@/lib/feedback/pain-server');
const { feedbackRecipients } = await import('@/lib/notifications/feedback-recipients');
const { commentWithNotice, PAIN_HIDDEN_NOTICE } = await import('@/lib/feedback/pain-view');

const mem = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'email', 'status', 'role', 'extra_roles', 'is_academy', 'is_super_user', 'coach_id', 'academy_coach_id'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  },
});
/** How many of the next reads of `is_academy` fail. */
let failures = 0;
const db = {
  from: (t: string) => {
    const q = (mem.client as unknown as { from: (t: string) => { select: (c: string) => unknown } }).from(t);
    return {
      ...q,
      select: (c: string) => {
        if (!c.includes('is_academy') || failures <= 0) return q.select(c);
        failures--;
        const bad = async () => ({ data: null, error: { code: '57014', message: 'timeout' } });
        return { eq: () => ({ maybeSingle: bad }), in: bad };
      },
    };
  },
} as never;

const as = (roles: string[], athleteId: string, isSuperUser = false) =>
  ({ email: 'x@x', isSuperUser, canApprove: false, isStaff: true, athleteId, role: roles[0], roles, isCoreRunner: false }) as VerifiedCaller;
const who = { coach: as(['coach'], 'cc'), manager: as(['runner', 'academy_manager'], 'am'), own: as(['academy_coach'], 'ac'), admin: as(['admin'], 'ad'), boss: as(['runner'], 'su', true) };

beforeEach(() => {
  failures = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const p = (id: string, over = {}) => ({ id, name: id, email: `${id}@x`, status: 'active', role: 'runner', extra_roles: [], is_academy: false, is_super_user: false, ...over });
  mem.tables.athletes.splice(0, 99,
    p('trainee', { is_academy: true, academy_coach_id: 'ac' }), p('club'), p('cc', { role: 'coach' }), p('ac', { role: 'academy_coach' }),
    p('am', { extra_roles: ['academy_manager'] }), p('ad', { role: 'admin' }), p('ad2', { extra_roles: ['admin'] }), p('su', { is_super_user: true }), p('gone', { role: 'admin', status: 'inactive' }));
  mem.tables.academy_trainee_coaches.splice(0, 99, { athlete_id: 'trainee', coach_id: 'ac' });
});

describe('may they see it', () => {
  it('with the read, by the rule', async () => {
    const of = (id: string) => Promise.all(Object.values(who).map((c) => callerMaySeePain(db, c, id)));
    expect(await of('trainee')).toEqual([null, 'staff', 'staff', 'staff', 'staff']);
    expect(await of('club')).toEqual(['staff', null, null, 'staff', 'staff']);
  });

  it('a failed read, and a runner who is not there: admins only', async () => {
    for (const c of [who.coach, who.manager, who.own]) {
      failures = 2;
      expect(await callerMaySeePain(db, c, 'trainee')).toBeNull();
      failures = 0;
      expect(await callerMaySeePain(db, c, 'nobody')).toBeNull();
      expect([...await runnersCallerSeesAsStaff(db, c, ['nobody'])]).toEqual([]);
    }
    failures = 99;
    for (const c of [who.admin, who.boss]) {
      expect(await callerMaySeePain(db, c, 'trainee')).toBe('staff');
      expect([...await runnersCallerSeesAsStaff(db, c, ['trainee'])]).toEqual(['trainee']);
    }
    const sees = await painEyes(db, who.coach, ['trainee', 'club']);
    expect(['trainee', 'club', 'cc'].map((id) => sees(id))).toEqual([false, false, true]);
  });

  it('one failure is read again, not refused', async () => {
    failures = 1;
    expect(await callerMaySeePain(db, who.coach, 'club')).toBe('staff');
  });
});

describe('who is told', () => {
  it('with the read: the trainee\'s side, or the club\'s', async () => {
    expect((await painRecipientIds(db, 'trainee')).ids).not.toContain('cc');
    expect((await painRecipientIds(db, 'club')).ids).toEqual(['cc']);
    expect((await feedbackRecipients(db, 'club')).ids).toEqual(['cc']);
  });

  it('without it: every active admin, and never a club coach', async () => {
    failures = 2;
    expect((await painRecipientIds(db, 'trainee')).ids.sort()).toEqual(['ad', 'ad2', 'su']);
    failures = 2;
    const f = await feedbackRecipients(db, 'trainee');
    expect(f.ids.sort()).toEqual(['ad', 'ad2', 'su']);
    expect(f.to).toBe('managers');
  });

  it('a staff alert that says "pain" goes on only to those who may see it', async () => {
    const all = ['cc', 'ac', 'am', 'ad', 'su'];
    expect((await staffWhoMaySeePain(db, all, 'trainee')).sort()).toEqual(['ac', 'ad', 'am', 'su']);
    expect((await staffWhoMaySeePain(db, all, 'club')).sort()).toEqual(['ad', 'cc', 'su']);
    failures = 2;
    expect((await staffWhoMaySeePain(db, all, 'trainee')).sort()).toEqual(['ad', 'su']);
  });
});

it('the notice is always there, and the words that came with a pain never are', () => {
  expect(commentWithNotice({ pain: true, comment: 'הברך' })).toBe(PAIN_HIDDEN_NOTICE);
  expect(commentWithNotice({ pain: false, comment: 'היה כיף' })).toBe(`היה כיף\n${PAIN_HIDDEN_NOTICE}`);
  expect(commentWithNotice(null)).toBe(PAIN_HIDDEN_NOTICE);
});
