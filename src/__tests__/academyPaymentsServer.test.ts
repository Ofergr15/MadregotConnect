import { describe, it, expect, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { failingReads, filtersBy } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';
import { BILLING_COLUMNS, loadRoster, toBilling } from '@/lib/academy/payments-server';

/**
 * The academy payments reads (src/lib/academy/payments-server.ts), shared by the payments route
 * and the finance screen: the billing row mapper and the roster read (band number + mentor name).
 */

describe('toBilling', () => {
  it('maps every column of a full row', () => {
    expect(toBilling({
      athlete_id: 'a1', status: 'active', monthly_amount_ils: '250', link_sent_at: '2026-12-01T10:00:00Z',
      activated_at: '2026-12-02T10:00:00Z', failed_at: null, cancelled_at: null, note: 'הנחה',
    })).toEqual({
      athleteId: 'a1', status: 'active', monthlyAmountIls: 250, linkSentAt: '2026-12-01T10:00:00Z',
      activatedAt: '2026-12-02T10:00:00Z', failedAt: null, cancelledAt: null, note: 'הנחה',
    });
  });

  it("defaults a missing or empty status to 'none' and missing dates to null", () => {
    const b = toBilling({ athlete_id: 7 });
    expect(b).toEqual({
      athleteId: '7', status: 'none', monthlyAmountIls: null, linkSentAt: null,
      activatedAt: null, failedAt: null, cancelledAt: null, note: null,
    });
    expect(toBilling({ athlete_id: 'a', status: '' }).status).toBe('none');
  });

  it('keeps a stored 0 amount as 0, not null', () => {
    expect(toBilling({ athlete_id: 'a', monthly_amount_ils: 0 }).monthlyAmountIls).toBe(0);
    expect(toBilling({ athlete_id: 'a', monthly_amount_ils: null }).monthlyAmountIls).toBeNull();
  });

  it('BILLING_COLUMNS names every column toBilling reads', () => {
    const cols = BILLING_COLUMNS.split(',').map(c => c.trim());
    expect(cols).toEqual(['athlete_id', 'status', 'monthly_amount_ils', 'link_sent_at', 'activated_at', 'failed_at', 'cancelled_at', 'note']);
  });
});

const ATHLETE_COLS = ['id', 'name', 'status', 'removed_at', 'coach_id', 'is_academy', 'academy_coach_id', 'academy_band_id', 'academy_joined_on'];
const HISTORY_COLS = ['athlete_id', 'coach_id', 'started_on', 'ended_on', 'created_at'];
function makeDb(withBands = true) {
  return createMemoryDb({
    schema: {
      athletes: ATHLETE_COLS, academy_coach_history: HISTORY_COLS,
      ...(withBands ? { academy_bands: ['id', 'band_number'] } : {}),
    },
  });
}

describe('loadRoster', () => {
  it('reads academy athletes of this club with band number and mentor name', async () => {
    const db = makeDb();
    const BAND = uid(), MENTOR = uid(), T1 = uid(), T2 = uid();
    db.tables.academy_bands.push({ id: BAND, band_number: 3 });
    db.tables.athletes.push(
      { id: MENTOR, name: 'מאמנת', coach_id: COACH_ID, is_academy: false },
      { id: T1, name: 'דנה', coach_id: COACH_ID, is_academy: true, academy_coach_id: MENTOR, academy_band_id: BAND, academy_joined_on: '2026-09-01' },
      { id: T2, name: 'יוסי', coach_id: COACH_ID, is_academy: true },
      // Not academy, and another club: neither is on the roster.
      { id: uid(), name: 'רץ', coach_id: COACH_ID, is_academy: false },
      { id: uid(), name: 'זר', coach_id: uid(), is_academy: true },
    );
    const rows = await loadRoster(db.client);
    expect(rows).toEqual([
      { athleteId: T1, name: 'דנה', bandNumber: 3, coachId: MENTOR, coachName: 'מאמנת', academySince: '2026-09-01' },
      { athleteId: T2, name: 'יוסי', bandNumber: null, coachId: null, coachName: null, academySince: null },
    ]);
  });

  // R34-03
  it('somebody who left the club is not on it, except in a month they paid for; somebody not let in yet is', async () => {
    const db = makeDb();
    const person = (name: string, status: string | null) => { const id = uid(); db.tables.athletes.push({ id, name, status, coach_id: COACH_ID, is_academy: true }); return id; };
    person('active', 'active'); person('paused', 'inactive'); person('waiting', 'invited'); person('old row', null);
    const gone = person('removed', 'removed'); person('left', 'disconnected');
    expect((await loadRoster(db.client)).map((r) => r.name)).toEqual(['active', 'paused', 'waiting', 'old row']);
    expect((await loadRoster(db.client, { period: '2026-12-01', paidIds: new Set([gone]) })).map((r) => r.name)).toEqual(['active', 'paused', 'waiting', 'old row', 'removed']);
  });

  it('whoever left is on it through the month they left, by the Israel calendar, and not after; with no date, not at all', async () => {
    const db = makeDb();
    const left = (name: string, removed_at: string | null) => db.tables.athletes.push({ id: uid(), name, status: 'removed', removed_at, coach_id: COACH_ID, is_academy: true });
    left('28.12', '2026-12-28T10:00:00Z'); left('1.1 at 01:00', '2026-12-31T23:00:00Z'); left('no date', null);
    const names = async (period: string) => (await loadRoster(db.client, { period, paidIds: new Set() })).map((r) => r.name);
    expect(await names('2026-11-01')).toEqual(['28.12', '1.1 at 01:00']);
    expect(await names('2026-12-01')).toEqual(['28.12', '1.1 at 01:00']);
    expect(await names('2027-01-01')).toEqual(['1.1 at 01:00']);
    expect(await names('2027-02-01')).toEqual([]);
    expect(await loadRoster(db.client)).toEqual([]); // the reminder: never to somebody who left
  });

  // R37-01
  describe('somebody who left only the academy', () => {
    const world = () => {
      const db = makeDb();
      const [OLD, COACH] = [uid(), uid()];
      db.tables.athletes.push({ id: OLD, name: 'first coach', coach_id: COACH_ID, is_academy: false }, { id: COACH, name: 'last coach', coach_id: COACH_ID, is_academy: false });
      const person = (name: string, more: Record<string, unknown> = {}) => {
        const id = uid();
        db.tables.athletes.push({ id, name, status: 'active', coach_id: COACH_ID, is_academy: false, academy_coach_id: null, academy_joined_on: '2026-03-01', ...more });
        return id;
      };
      const pair = (athlete_id: string, coach_id: string, started_on: string, ended_on: string | null) =>
        db.tables.academy_coach_history.push({ athlete_id, coach_id, started_on, ended_on, created_at: `${started_on}T08:00:00Z` });
      const board = (period: string, paid: string[] = []) => loadRoster(db.client, { period, paidIds: new Set(paid) });
      return { db, OLD, COACH, person, pair, board };
    };

    it('is on it through the month they left, with the last coach they had, and not after', async () => {
      const w = world();
      const id = w.person('left 10.12');
      w.pair(id, w.COACH, '2026-08-01', '2026-12-10'); w.pair(id, w.OLD, '2026-03-01', '2026-08-01');
      for (const period of ['2026-11-01', '2026-12-01']) {
        expect(await w.board(period)).toEqual([{ athleteId: id, name: 'left 10.12', bandNumber: null, coachId: w.COACH, coachName: 'last coach', academySince: '2026-03-01' }]);
      }
      expect(await w.board('2027-01-01')).toEqual([]);
      expect(await loadRoster(w.db.client)).toEqual([]); // the reminder: never to somebody who left
    });

    it('a day is enough: the first of the month still counts for it', async () => {
      const w = world();
      w.pair(w.person('left 1.12'), w.COACH, '2026-08-01', '2026-12-01');
      expect(await w.board('2026-12-01')).toHaveLength(1);
    });

    it('is on a later month they paid for, and with no date only there', async () => {
      const w = world();
      const dated = w.person('dated'); w.pair(dated, w.COACH, '2026-08-01', '2026-10-31');
      const bare = w.person('no coach when they left');
      expect(await w.board('2026-12-01')).toEqual([]);
      expect((await w.board('2026-12-01', [dated, bare])).map((r) => [r.name, r.coachName])).toEqual([['dated', 'last coach'], ['no coach when they left', null]]);
    });

    it('adds nobody else: a change of coach, somebody back in, somebody who left the club, another club', async () => {
      const w = world();
      const still = w.person('still in', { is_academy: true, academy_coach_id: w.COACH });
      w.pair(still, w.OLD, '2026-03-01', '2026-12-05'); w.pair(still, w.COACH, '2026-12-05', null);
      const gone = w.person('left the club in November', { is_academy: true, status: 'removed', removed_at: '2026-11-03T10:00:00Z' });
      w.pair(gone, w.COACH, '2026-03-01', '2026-12-05');
      w.pair(w.person('elsewhere', { coach_id: uid() }), w.COACH, '2026-03-01', '2026-12-05');
      expect((await w.board('2026-12-01', [still])).map((r) => [r.name, r.coachName])).toEqual([['still in', 'last coach']]);
    });

    it('a leaving date that cannot be read stops the board; before migration 077 it does not', async () => {
      const w = world();
      w.person('in', { is_academy: true });
      const from = w.db.client.from.bind(w.db.client);
      const broken = { gte: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) };
      const client = { from: (t: string) => (t === 'academy_coach_history' ? { select: () => broken } : from(t)) } as unknown as typeof w.db.client;
      await expect(loadRoster(client, { period: '2026-12-01', paidIds: new Set() })).rejects.toThrow('academy_coach_history');
      const old = createMemoryDb({ schema: { athletes: ATHLETE_COLS, academy_bands: ['id', 'band_number'] } });
      old.tables.athletes.push({ id: uid(), name: 'in', status: 'active', coach_id: COACH_ID, is_academy: true });
      expect(await loadRoster(old.client, { period: '2026-12-01', paidIds: new Set() })).toHaveLength(1);
    });
  });

  it('before migration 209 whoever left is not on it, and the rest are', async () => {
    const db = createMemoryDb({ schema: { athletes: ATHLETE_COLS.filter((c) => c !== 'removed_at'), academy_bands: ['id', 'band_number'] } });
    db.tables.athletes.push({ id: uid(), name: 'in', status: 'active', coach_id: COACH_ID, is_academy: true }, { id: uid(), name: 'out', status: 'removed', coach_id: COACH_ID, is_academy: true });
    expect((await loadRoster(db.client, { period: '2026-12-01', paidIds: new Set() })).map((r) => r.name)).toEqual(['in']);
  });

  it('skips the mentor lookup when nobody has a mentor', async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: uid(), name: 'a', coach_id: COACH_ID, is_academy: true });
    await loadRoster(db.client);
    expect(db.log.filter(l => l.table === 'athletes')).toHaveLength(1);
  });

  it('looks each mentor up once, however many trainees they hold', async () => {
    const db = makeDb();
    const M = uid();
    db.tables.athletes.push(
      { id: M, name: 'M', coach_id: COACH_ID },
      { id: uid(), name: 'a', coach_id: COACH_ID, is_academy: true, academy_coach_id: M },
      { id: uid(), name: 'b', coach_id: COACH_ID, is_academy: true, academy_coach_id: M },
    );
    await loadRoster(db.client);
    const mentorRead = db.log.filter(l => l.table === 'athletes')[1];
    expect(mentorRead.filters).toEqual([`id=in.(${M})`]);
  });

  it('a band or mentor that no longer exists reads as null, not as a crash', async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: uid(), name: 'a', coach_id: COACH_ID, is_academy: true, academy_coach_id: uid(), academy_band_id: uid() });
    const [r] = await loadRoster(db.client);
    expect(r.bandNumber).toBeNull();
    expect(r.coachName).toBeNull();
    expect(r.coachId).not.toBeNull();
  });

  it('still returns the roster when academy_bands is missing', async () => {
    const db = makeDb(false);
    db.tables.athletes.push({ id: uid(), name: 'a', coach_id: COACH_ID, is_academy: true, academy_band_id: uid() });
    const rows = await loadRoster(db.client);
    expect(rows).toHaveLength(1);
    expect(rows[0].bandNumber).toBeNull();
  });

  it('an athletes read error is an error, not an empty roster (nobody owes anything)', async () => {
    const db = createMemoryDb({ schema: { academy_bands: ['id', 'band_number'] } });
    await expect(loadRoster(db.client)).rejects.toBeTruthy();
  });

  it('bands or mentor names not read: the roster stays, without them', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = makeDb();
    const M = uid();
    db.tables.athletes.push({ id: uid(), name: 'a', coach_id: COACH_ID, is_academy: true, academy_coach_id: M, academy_band_id: uid() });
    const client = failingReads(db.client, (table, calls) => table === 'academy_bands' || filtersBy(calls, 'in', 'id'));
    expect(await loadRoster(client)).toEqual([expect.objectContaining({ name: 'a', coachId: M, bandNumber: null, coachName: null })]);
  });

  it('a nameless row reads as an empty name', async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: uid(), name: null, coach_id: COACH_ID, is_academy: true });
    const [r] = await loadRoster(db.client);
    expect(r.name).toBe('');
  });
});
