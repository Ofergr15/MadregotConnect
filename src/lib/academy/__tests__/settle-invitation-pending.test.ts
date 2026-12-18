import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pendingSubmissionsByAthlete, submittedAtFor, type PendingSubmission } from '../settle-invitation-server';

type Result = { data: unknown; error: { code?: string; message?: string } | null };

function fakeDb(result: Result) {
  const calls: { in?: unknown[]; eq?: [string, unknown] } = {};
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.in = (_c: string, v: unknown[]) => { calls.in = v; return q; };
  q.eq = (c: string, v: unknown) => { calls.eq = [c, v]; return q; };
  q.order = async () => result;
  return { db: { from: vi.fn(() => q) } as never, calls };
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('pendingSubmissionsByAthlete', () => {
  it('answers empty without touching the database for no athletes', async () => {
    const { db } = fakeDb({ data: [], error: null });
    const out = await pendingSubmissionsByAthlete(db, []);
    expect(out.size).toBe(0);
    expect((db as unknown as { from: ReturnType<typeof vi.fn> }).from).not.toHaveBeenCalled();
  });

  it('asks only for pending rows of the given athletes', async () => {
    const { db, calls } = fakeDb({ data: [], error: null });
    await pendingSubmissionsByAthlete(db, ['a1', 'a2']);
    expect(calls.in).toEqual(['a1', 'a2']);
    expect(calls.eq).toEqual(['status', 'pending']);
  });

  it('keeps the latest submission per athlete (rows arrive oldest first)', async () => {
    const { db } = fakeDb({
      data: [
        { id: 't1', athlete_id: 'a1', protocol: '30min', test_date: '2026-12-01', submitted_at: '2026-12-01T08:00:00Z' },
        { id: 't2', athlete_id: 'a1', protocol: '3k', test_date: '2026-12-05T00:00:00Z', submitted_at: '2026-12-05T08:00:00Z' },
        { id: 't3', athlete_id: 'a2', protocol: '30min', test_date: '2026-12-02', submitted_at: '2026-12-02T08:00:00Z' },
      ],
      error: null,
    });
    const out = await pendingSubmissionsByAthlete(db, ['a1', 'a2']);
    expect(out.get('a1')).toEqual({ id: 't2', protocol: '3k', date: '2026-12-05', submittedAt: '2026-12-05T08:00:00Z' });
    expect(out.get('a2')?.id).toBe('t3');
  });

  it('falls back to the test day when submitted_at is missing, and to 30min when no protocol', async () => {
    const { db } = fakeDb({ data: [{ id: 't1', athlete_id: 'a1', protocol: '', test_date: '2026-12-01', submitted_at: null }], error: null });
    const out = await pendingSubmissionsByAthlete(db, ['a1']);
    expect(out.get('a1')).toEqual({ id: 't1', protocol: '30min', date: '2026-12-01', submittedAt: '2026-12-01' });
  });

  it('skips a row with no test date', async () => {
    const { db } = fakeDb({ data: [{ id: 't1', athlete_id: 'a1', protocol: '30min', test_date: null }], error: null });
    expect((await pendingSubmissionsByAthlete(db, ['a1'])).size).toBe(0);
  });

  it('degrades to none, quietly, before the migration (missing table / column)', async () => {
    for (const code of ['42P01', 'PGRST205', '42703', 'PGRST204']) {
      const { db } = fakeDb({ data: null, error: { code, message: 'status' } });
      expect((await pendingSubmissionsByAthlete(db, ['a1'])).size).toBe(0);
    }
    expect(console.error).not.toHaveBeenCalled();
  });

  it('degrades to none but logs on an unexpected error', async () => {
    const { db } = fakeDb({ data: null, error: { code: '57014', message: 'timeout' } });
    expect((await pendingSubmissionsByAthlete(db, ['a1'])).size).toBe(0);
    expect(console.error).toHaveBeenCalledOnce();
  });
});

describe('submittedAtFor', () => {
  const sub: PendingSubmission = { id: 't1', protocol: '30min', date: '2026-12-05', submittedAt: '2026-12-05T08:00:00Z' };
  const invite = { protocol: '30min', createdAt: '2026-12-03T09:00:00Z' };

  it('is null without a submission', () => {
    expect(submittedAtFor(undefined, invite)).toBeNull();
  });

  it('returns the submission time when it answers the invitation', () => {
    expect(submittedAtFor(sub, invite)).toBe('2026-12-05T08:00:00Z');
  });

  it('accepts a test on the same day the invitation was created', () => {
    expect(submittedAtFor({ ...sub, date: '2026-12-03' }, invite)).toBe(sub.submittedAt);
  });

  it('is null for another protocol', () => {
    expect(submittedAtFor({ ...sub, protocol: '3k' }, invite)).toBeNull();
  });

  it('is null for a test that predates the invitation', () => {
    expect(submittedAtFor({ ...sub, date: '2026-12-01' }, invite)).toBeNull();
  });
});
