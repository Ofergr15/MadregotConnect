import { describe, it, expect } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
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

const ATHLETE_COLS = ['id', 'name', 'coach_id', 'is_academy', 'academy_coach_id', 'academy_band_id', 'academy_joined_on'];
function makeDb(withBands = true) {
  return createMemoryDb({
    schema: {
      athletes: ATHLETE_COLS,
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

  it('an athletes read error is an empty roster', async () => {
    const db = createMemoryDb({ schema: { academy_bands: ['id', 'band_number'] } });
    expect(await loadRoster(db.client)).toEqual([]);
  });

  it('a nameless row reads as an empty name', async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: uid(), name: null, coach_id: COACH_ID, is_academy: true });
    const [r] = await loadRoster(db.client);
    expect(r.name).toBe('');
  });
});
