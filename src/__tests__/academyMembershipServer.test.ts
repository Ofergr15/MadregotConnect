import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * What flipping `athletes.is_academy` carries (src/lib/academy/membership-server.ts): the first
 * join date on the way in; on the way out the leaving coach recorded in the trail, every pairing
 * ended, and open test invitations with their reminders cancelled. Errors are logged, never thrown.
 */

const TODAY = '2026-12-18';
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => TODAY }));

const { applyAcademyMembership, cancelOpenInvitations } = await import('@/lib/academy/membership-server');

const SCHEMA = {
  athletes: ['id', 'academy_joined_on', 'academy_coach_id'],
  academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on', 'reason', 'created_at'],
  academy_slots: ['id', 'athlete_id', 'active_to'],
  academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  academy_test_invitations: ['id', 'athlete_id', 'status', 'reminder_before_id', 'reminder_after_id', 'updated_at'],
  scheduled_notifications: ['id', 'status'],
};
const makeDb = (schema: Record<string, string[]> = SCHEMA) => createMemoryDb({ schema });

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => warn.mockRestore());

describe('applyAcademyMembership — joining', () => {
  it('stamps the join date the first time', async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: 'a1', academy_joined_on: null });
    await applyAcademyMembership(db.client, 'a1', true);
    expect(db.tables.athletes[0].academy_joined_on).toBe(TODAY);
  });

  it('never restarts the history of someone re-added', async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: 'a1', academy_joined_on: '2025-03-01' });
    await applyAcademyMembership(db.client, 'a1', true);
    expect(db.tables.athletes[0].academy_joined_on).toBe('2025-03-01');
  });

  it('touches nothing but the join date', async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: 'a1', academy_joined_on: null, academy_coach_id: 'c1' });
    db.tables.academy_test_invitations.push({ id: 'i1', athlete_id: 'a1', status: 'proposed' });
    await applyAcademyMembership(db.client, 'a1', true);
    expect(db.log.map(l => `${l.table}:${l.op}`)).toEqual(['athletes:update']);
    expect(db.tables.athletes[0].academy_coach_id).toBe('c1');
  });

  it('logs, does not throw, before the column exists (pre-077)', async () => {
    const db = makeDb({ ...SCHEMA, athletes: ['id'] });
    await expect(applyAcademyMembership(db.client, 'a1', true)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('academy_joined_on not set:', expect.stringContaining('academy_joined_on'));
  });
});

describe('applyAcademyMembership — leaving', () => {
  function seeded() {
    const db = makeDb();
    db.tables.athletes.push({ id: 'a1', academy_joined_on: '2026-01-01', academy_coach_id: 'lead' }, { id: 'a2', academy_coach_id: 'lead' });
    db.tables.academy_slots.push({ id: 's1', athlete_id: 'a1', active_to: null }, { id: 's0', athlete_id: 'a1', active_to: '2026-05-01' }, { id: 's2', athlete_id: 'a2', active_to: null });
    db.tables.academy_trainee_coaches.push({ athlete_id: 'a1', coach_id: 'lead' }, { athlete_id: 'a1', coach_id: 'second' }, { athlete_id: 'a2', coach_id: 'lead' });
    return db;
  }

  it('records the lead coach they leave with, then closes it with the rest', async () => {
    const db = seeded();
    await applyAcademyMembership(db.client, 'a1', false);
    const hist = db.tables.academy_coach_history.filter(h => h.athlete_id === 'a1');
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ coach_id: 'lead', started_on: TODAY, ended_on: TODAY, reason: 'הוסר מהאקדמיה' });
  });

  it('does not add a second row when the lead coach already has an open one', async () => {
    const db = seeded();
    db.tables.academy_coach_history.push({ id: 'h1', athlete_id: 'a1', coach_id: 'lead', started_on: '2026-02-01', ended_on: null });
    await applyAcademyMembership(db.client, 'a1', false);
    expect(db.tables.academy_coach_history).toEqual([
      { id: 'h1', athlete_id: 'a1', coach_id: 'lead', started_on: '2026-02-01', ended_on: TODAY },
    ]);
  });

  it('closes an open row for another coach before opening the lead coach\'s', async () => {
    const db = seeded();
    db.tables.academy_coach_history.push({ id: 'h1', athlete_id: 'a1', coach_id: 'old', started_on: '2026-02-01', ended_on: null });
    await applyAcademyMembership(db.client, 'a1', false);
    const rows = db.tables.academy_coach_history;
    expect(rows.find(r => r.id === 'h1')!.ended_on).toBe(TODAY);
    expect(rows.find(r => r.coach_id === 'lead')).toMatchObject({ started_on: TODAY, ended_on: TODAY });
  });

  it('no lead coach: nothing written to the trail', async () => {
    const db = seeded();
    db.tables.athletes[0].academy_coach_id = null;
    await applyAcademyMembership(db.client, 'a1', false);
    expect(db.tables.academy_coach_history).toEqual([]);
  });

  it('ends open slots, unpairs, and deletes every coach link — for this trainee only', async () => {
    const db = seeded();
    await applyAcademyMembership(db.client, 'a1', false);
    expect(db.tables.academy_slots).toEqual([
      { id: 's1', athlete_id: 'a1', active_to: TODAY },
      { id: 's0', athlete_id: 'a1', active_to: '2026-05-01' },
      { id: 's2', athlete_id: 'a2', active_to: null },
    ]);
    expect(db.tables.athletes.find(a => a.id === 'a1')!.academy_coach_id).toBeNull();
    expect(db.tables.athletes.find(a => a.id === 'a2')!.academy_coach_id).toBe('lead');
    expect(db.tables.academy_trainee_coaches).toEqual([{ athlete_id: 'a2', coach_id: 'lead' }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaving keeps the join date, so re-enrolment keeps the history', async () => {
    const db = seeded();
    await applyAcademyMembership(db.client, 'a1', false);
    expect(db.tables.athletes[0].academy_joined_on).toBe('2026-01-01');
  });

  it('cancels open test invitations on the way out', async () => {
    const db = seeded();
    db.tables.academy_test_invitations.push({ id: 'i1', athlete_id: 'a1', status: 'confirmed', reminder_before_id: 'n1', reminder_after_id: null });
    db.tables.scheduled_notifications.push({ id: 'n1', status: 'scheduled' });
    await applyAcademyMembership(db.client, 'a1', false);
    expect(db.tables.academy_test_invitations[0].status).toBe('cancelled');
    expect(db.tables.scheduled_notifications[0].status).toBe('cancelled');
  });

  it('a missing academy_trainee_coaches table (pre-135) is not a failure', async () => {
    const { academy_trainee_coaches: _x, ...rest } = SCHEMA;
    const db = makeDb(rest);
    db.tables.athletes.push({ id: 'a1', academy_coach_id: null });
    await applyAcademyMembership(db.client, 'a1', false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a failing step is logged and the rest still run', async () => {
    const { academy_slots: _s, ...rest } = SCHEMA;
    const db = makeDb(rest);
    db.tables.athletes.push({ id: 'a1', academy_coach_id: 'lead' });
    db.tables.academy_test_invitations.push({ id: 'i1', athlete_id: 'a1', status: 'proposed' });
    await applyAcademyMembership(db.client, 'a1', false);
    expect(warn).toHaveBeenCalledWith('academy pairing not cleared:', expect.any(String));
    expect(db.tables.athletes[0].academy_coach_id).toBeNull();
    expect(db.tables.academy_test_invitations[0].status).toBe('cancelled');
  });

  it('a history insert error is logged, not thrown', async () => {
    const db = makeDb({ ...SCHEMA, academy_coach_history: ['id', 'athlete_id', 'coach_id', 'ended_on'] });
    db.tables.athletes.push({ id: 'a1', academy_coach_id: 'lead' });
    await expect(applyAcademyMembership(db.client, 'a1', false)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('academy coach history not recorded:', expect.any(String));
    expect(db.tables.athletes[0].academy_coach_id).toBeNull();
  });

  it('a throw while recording the trail is caught and the removal still completes', async () => {
    const db = seeded();
    let thrown = false;
    // The trail's first touch of academy_coach_history throws; every later call is the real table.
    const client = {
      from: (t: string) => {
        if (t === 'academy_coach_history' && !thrown) { thrown = true; throw new Error('boom'); }
        return db.client.from(t);
      },
    };
    await applyAcademyMembership(client as never, 'a1', false);
    expect(thrown).toBe(true);
    expect(warn).toHaveBeenCalledWith('academy coach history not recorded:', expect.any(Error));
    expect(db.tables.athletes[0].academy_coach_id).toBeNull();
    expect(db.tables.academy_trainee_coaches.filter(l => l.athlete_id === 'a1')).toEqual([]);
  });
});

describe('cancelOpenInvitations', () => {
  it('cancels proposed, confirmed and other invitations and their scheduled reminders', async () => {
    const db = makeDb();
    db.tables.academy_test_invitations.push(
      { id: 'i1', athlete_id: 'a1', status: 'proposed', reminder_before_id: 'n1', reminder_after_id: 'n2' },
      { id: 'i2', athlete_id: 'a1', status: 'other', reminder_before_id: null, reminder_after_id: null },
      { id: 'i3', athlete_id: 'a1', status: 'done', reminder_before_id: 'n3', reminder_after_id: null },
      { id: 'i4', athlete_id: 'a2', status: 'proposed', reminder_before_id: 'n4', reminder_after_id: null },
    );
    db.tables.scheduled_notifications.push(
      { id: 'n1', status: 'scheduled' }, { id: 'n2', status: 'sent' }, { id: 'n3', status: 'scheduled' }, { id: 'n4', status: 'scheduled' },
    );
    expect(await cancelOpenInvitations(db.client, 'a1')).toBe(2);
    expect(db.tables.academy_test_invitations.map(i => i.status)).toEqual(['cancelled', 'cancelled', 'done', 'proposed']);
    expect(typeof db.tables.academy_test_invitations[0].updated_at).toBe('string');
    // A reminder that already went out stays as it was.
    expect(db.tables.scheduled_notifications.map(n => n.status)).toEqual(['cancelled', 'sent', 'scheduled', 'scheduled']);
  });

  it('no reminders armed: no notifications write', async () => {
    const db = makeDb();
    db.tables.academy_test_invitations.push({ id: 'i1', athlete_id: 'a1', status: 'proposed', reminder_before_id: null, reminder_after_id: null });
    expect(await cancelOpenInvitations(db.client, 'a1')).toBe(1);
    expect(db.log.some(l => l.table === 'scheduled_notifications')).toBe(false);
  });

  it('0 when there is nothing open', async () => {
    const db = makeDb();
    expect(await cancelOpenInvitations(db.client, 'a1')).toBe(0);
    expect(db.log).toHaveLength(1);
  });

  it('0 when the table is not there', async () => {
    const { academy_test_invitations: _i, ...rest } = SCHEMA;
    expect(await cancelOpenInvitations(makeDb(rest).client, 'a1')).toBe(0);
  });

  it('0 and a log line, never a throw, when the client throws', async () => {
    const broken = { from: () => { throw new Error('down'); } };
    expect(await cancelOpenInvitations(broken as never, 'a1')).toBe(0);
    expect(warn).toHaveBeenCalledWith('academy invitations not cancelled:', expect.any(Error));
  });
});
