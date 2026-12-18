import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import {
  pendingSubmissionsByAthlete, settleInvitationForTest, submittedAtFor,
} from '@/lib/academy/settle-invitation-server';

const SCHEMA = {
  academy_tests: ['id', 'athlete_id', 'protocol', 'test_date', 'submitted_at', 'status'],
  academy_test_invitations: ['id', 'athlete_id', 'protocol', 'created_at', 'status', 'test_id', 'updated_at', 'reminder_before_id', 'reminder_after_id'],
  scheduled_notifications: ['id', 'status'],
};

let db: ReturnType<typeof createMemoryDb>;
beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('pendingSubmissionsByAthlete', () => {
  it('returns nothing without querying for an empty list', async () => {
    expect((await pendingSubmissionsByAthlete(db.client, [])).size).toBe(0);
    expect(db.log).toHaveLength(0);
  });

  it('keeps only pending rows, one per athlete — the latest test date', async () => {
    const a = uid();
    const b = uid();
    db.tables.academy_tests.push(
      { id: 't1', athlete_id: a, protocol: '30min', test_date: '2026-12-01', submitted_at: '2026-12-01T08:00:00Z', status: 'pending' },
      { id: 't2', athlete_id: a, protocol: '2000m', test_date: '2026-12-05', submitted_at: '2026-12-05T08:00:00Z', status: 'pending' },
      { id: 't3', athlete_id: a, protocol: '30min', test_date: '2026-12-09', submitted_at: null, status: 'approved' },
      { id: 't4', athlete_id: b, protocol: null, test_date: '2026-12-02T10:00:00Z', submitted_at: null, status: 'pending' },
    );
    const out = await pendingSubmissionsByAthlete(db.client, [a, b]);
    expect(out.get(a)).toEqual({ id: 't2', protocol: '2000m', date: '2026-12-05', submittedAt: '2026-12-05T08:00:00Z' });
    // No protocol → 30min; no submitted_at → the test's own day; a timestamp date is cut to the day.
    expect(out.get(b)).toEqual({ id: 't4', protocol: '30min', date: '2026-12-02', submittedAt: '2026-12-02' });
  });

  it('degrades to none when the table or a column is missing (migration not pasted)', async () => {
    const noTable = createMemoryDb({ schema: {} });
    expect((await pendingSubmissionsByAthlete(noTable.client, [uid()])).size).toBe(0);
    const noStatus = createMemoryDb({ schema: { academy_tests: ['id', 'athlete_id', 'protocol', 'test_date'] } });
    expect((await pendingSubmissionsByAthlete(noStatus.client, [uid()])).size).toBe(0);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe('submittedAtFor', () => {
  const sub = { id: 's', protocol: '30min', date: '2026-12-10', submittedAt: '2026-12-10T07:00:00Z' };

  it('is null with no submission', () => {
    expect(submittedAtFor(undefined, { protocol: '30min', createdAt: '2026-12-01T09:00:00Z' })).toBeNull();
  });
  it('answers for a submission of the same protocol that does not predate the invitation', () => {
    expect(submittedAtFor(sub, { protocol: '30min', createdAt: '2026-12-01T09:00:00Z' })).toBe(sub.submittedAt);
  });
  it('is null for another protocol or a submission older than the invitation', () => {
    expect(submittedAtFor(sub, { protocol: '2000m', createdAt: '2026-12-01T09:00:00Z' })).toBeNull();
    expect(submittedAtFor(sub, { protocol: '30min', createdAt: '2026-12-11T09:00:00Z' })).toBeNull();
  });
});

describe('settleInvitationForTest', () => {
  const athlete = uid();
  const seed = (status = 'confirmed') => {
    db.tables.academy_test_invitations.push({
      id: 'inv', athlete_id: athlete, protocol: '30min', created_at: '2026-12-01T09:00:00Z', status,
      test_id: null, updated_at: null, reminder_before_id: 'r1', reminder_after_id: 'r2',
    });
    db.tables.scheduled_notifications.push(
      { id: 'r1', status: 'scheduled' }, { id: 'r2', status: 'sent' },
    );
  };
  const test = { id: 'test1', protocol: '30min', date: '2026-12-10', approved: true };

  it('does nothing when there is no open invitation', async () => {
    expect(await settleInvitationForTest(db.client, athlete, test)).toEqual({ kind: 'none', reason: 'no_open_invitation' });
  });

  it('settles the invitation and cancels only still-scheduled reminders', async () => {
    seed();
    const r = await settleInvitationForTest(db.client, athlete, test);
    expect(r?.kind).toBe('settle');
    const inv = db.tables.academy_test_invitations[0];
    expect(inv.status).toBe('done');
    expect(inv.test_id).toBe('test1');
    expect(db.tables.scheduled_notifications.find((n) => n.id === 'r1')?.status).toBe('cancelled');
    // Never un-send: a delivered reminder stays sent.
    expect(db.tables.scheduled_notifications.find((n) => n.id === 'r2')?.status).toBe('sent');
  });

  it('holds the invitation open for an unapproved submission but silences the reminders', async () => {
    seed();
    const r = await settleInvitationForTest(db.client, athlete, { ...test, approved: false });
    expect(r?.kind).toBe('hold');
    expect(db.tables.academy_test_invitations[0].status).toBe('confirmed');
    expect(db.tables.scheduled_notifications.find((n) => n.id === 'r1')?.status).toBe('cancelled');
  });

  it('leaves an already-done invitation alone (a correction must not re-settle)', async () => {
    seed('done');
    expect(await settleInvitationForTest(db.client, athlete, test)).toEqual({ kind: 'none', reason: 'no_open_invitation' });
    expect(db.tables.scheduled_notifications.find((n) => n.id === 'r1')?.status).toBe('scheduled');
  });

  it('never throws: a missing table answers null without logging', async () => {
    const bare = createMemoryDb({ schema: {} });
    expect(await settleInvitationForTest(bare.client, athlete, test)).toBeNull();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('never throws: a thrown client is swallowed and logged', async () => {
    const boom = { from: () => { throw new Error('down'); } } as any;
    expect(await settleInvitationForTest(boom, athlete, test)).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });
});
