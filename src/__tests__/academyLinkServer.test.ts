import { describe, it, expect } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import {
  clubMatchesFor, clubMembers, likelyClubMember, readRosterForMatching, type RosterRow,
} from '@/lib/academy/link-server';

/**
 * The server side of the candidate ↔ club-member matcher (src/lib/academy/link-server.ts):
 * the roster read (with its pre-phone fallback), who counts as a member, the board's per-card
 * "already in the club" row, and the staff mail's best guess that never throws.
 */

const FULL = ['id', 'name', 'email', 'phone', 'approved', 'status', 'onboarding_status', 'is_academy', 'created_at', 'strava_auth', 'coach_id'];
const OLD = FULL.filter(c => c !== 'phone' && c !== 'strava_auth');
const makeDb = (cols = FULL) => createMemoryDb({ schema: { athletes: cols } });

const row = (over: Partial<RosterRow>): RosterRow => ({
  id: uid(), name: 'Someone', email: null, phone: null, approved: true, status: 'active',
  onboardingStatus: null, isAcademy: false, createdAt: null, hasStrava: false, ...over,
});

describe('readRosterForMatching', () => {
  it('maps every column of the club roster', async () => {
    const db = makeDb();
    const A = uid();
    db.tables.athletes.push(
      { id: A, name: 'Avi Barak', email: 'avi@x.com', phone: '050-1234567', approved: true, status: 'active', onboarding_status: 'done', is_academy: 1, created_at: '2026-01-01', strava_auth: { t: 1 }, coach_id: COACH_ID },
      { id: uid(), name: 'Other club', coach_id: uid() },
    );
    expect(await readRosterForMatching(db.client)).toEqual([{
      id: A, name: 'Avi Barak', email: 'avi@x.com', phone: '050-1234567', approved: true, status: 'active',
      onboardingStatus: 'done', isAcademy: true, createdAt: '2026-01-01', hasStrava: true,
    }]);
  });

  it('normalises missing and wrong-typed values', async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: 42, name: null, email: 5, phone: 7, approved: 'yes', coach_id: COACH_ID });
    const [r] = await readRosterForMatching(db.client);
    expect(r).toEqual({
      id: '42', name: '', email: null, phone: null, approved: false, status: null,
      onboardingStatus: null, isAcademy: false, createdAt: null, hasStrava: false,
    });
  });

  it('falls back to the older columns when phone / has_strava are not there yet', async () => {
    const db = makeDb(OLD);
    db.tables.athletes.push({ id: uid(), name: 'Dana', email: 'd@x.com', approved: true, coach_id: COACH_ID });
    const rows = await readRosterForMatching(db.client);
    expect(db.log).toHaveLength(2);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Dana', phone: null, hasStrava: false });
  });

  it('is an empty roster when both reads fail', async () => {
    const db = createMemoryDb({ schema: {} });
    expect(await readRosterForMatching(db.client)).toEqual([]);
    expect(db.log).toHaveLength(2);
  });
});

describe('clubMembers', () => {
  it('keeps approved rows that were not removed', () => {
    const keep = row({ name: 'keep' });
    const rows = [keep, row({ approved: false }), row({ status: 'removed' }), row({ status: null, name: 'null status' })];
    expect(clubMembers(rows).map(r => r.name)).toEqual(['keep', 'null status']);
  });
});

describe('clubMatchesFor', () => {
  const avi = row({ id: 'm-avi', name: 'Avi Barak', email: 'avi@x.com', phone: '0501234567', hasStrava: true });
  const dana = row({ id: 'm-dana', name: 'Dana Levi', email: 'dana@x.com' });

  it('offers the one member with the same email, exact', () => {
    const out = clubMatchesFor([{ id: 'c1', name: 'אבי', email: 'AVI@x.com' }], [avi, dana]);
    expect(out.c1).toEqual({
      linkedFromForm: false,
      clubMatch: { athleteId: 'm-avi', name: 'Avi Barak', confidence: 'exact', text: 'אותה כתובת אימייל', hasStrava: true },
    });
  });

  it('matches on phone written another way', () => {
    const out = clubMatchesFor([{ id: 'c1', name: 'x', phone: '+972-50-123-4567' }], [avi, dana]);
    expect(out.c1.clubMatch).toMatchObject({ athleteId: 'm-avi', confidence: 'exact' });
  });

  it('no match when nothing lines up', () => {
    expect(clubMatchesFor([{ id: 'c1', name: 'Nobody Here', email: 'n@x.com' }], [avi, dana]).c1)
      .toEqual({ linkedFromForm: false, clubMatch: null });
  });

  it('an archived card gets no suggestion', () => {
    const out = clubMatchesFor([{ id: 'c1', name: 'x', email: 'avi@x.com', archived_at: '2026-12-01' }], [avi]);
    expect(out.c1).toEqual({ linkedFromForm: false, clubMatch: null });
  });

  it('a card already linked to a real member gets no suggestion', () => {
    const out = clubMatchesFor([{ id: 'c1', name: 'x', email: 'dana@x.com', athlete_id: 'm-avi' }], [avi, dana]);
    expect(out.c1).toEqual({ linkedFromForm: false, clubMatch: null });
  });

  it('a card on the account the form opened is flagged and still matched', () => {
    const formRow = row({ id: 'f1', name: 'Avi B', approved: false, onboardingStatus: 'academy_pending' });
    const out = clubMatchesFor([{ id: 'c1', name: 'x', email: 'avi@x.com', athlete_id: 'f1' }], [avi, formRow]);
    expect(out.c1.linkedFromForm).toBe(true);
    expect(out.c1.clubMatch).toMatchObject({ athleteId: 'm-avi' });
  });

  it('does not offer a member another card already holds', () => {
    const out = clubMatchesFor([
      { id: 'c1', name: 'x', athlete_id: 'm-avi' },
      { id: 'c2', name: 'y', email: 'avi@x.com' },
    ], [avi]);
    expect(out.c2.clubMatch).toBeNull();
  });

  it('removed or unapproved rows are never offered', () => {
    const gone = row({ id: 'gone', email: 'g@x.com', status: 'removed' });
    const pending = row({ id: 'pend', email: 'p@x.com', approved: false });
    const out = clubMatchesFor([{ id: 'c1', name: 'a', email: 'g@x.com' }, { id: 'c2', name: 'b', email: 'p@x.com' }], [gone, pending]);
    expect(out.c1.clubMatch).toBeNull();
    expect(out.c2.clubMatch).toBeNull();
  });

  it('two members sharing an email is a question, not a suggestion', () => {
    const twin = row({ id: 'm-twin', name: 'Avi Twin', email: 'avi@x.com' });
    expect(clubMatchesFor([{ id: 'c1', name: 'x', email: 'avi@x.com' }], [avi, twin]).c1.clubMatch).toBeNull();
  });

  it('returns an entry per card, keyed by string id', () => {
    const out = clubMatchesFor([{ id: 1 as unknown as string, name: 'a' }, { id: 'b', name: 'b' }], []);
    expect(Object.keys(out).sort()).toEqual(['1', 'b']);
  });
});

describe('likelyClubMember', () => {
  it("names the one member the applicant probably is", async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: uid(), name: 'Avi Barak', email: 'avi@x.com', approved: true, status: 'active', coach_id: COACH_ID });
    expect(await likelyClubMember(db.client, { name: 'אבי ברק', email: 'avi@x.com' })).toBe('Avi Barak');
  });

  it('null when no member matches', async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: uid(), name: 'Avi Barak', email: 'avi@x.com', approved: true, coach_id: COACH_ID });
    expect(await likelyClubMember(db.client, { name: 'Zed', email: 'z@x.com' })).toBeNull();
  });

  it('ignores the applicant\'s own not-yet-approved row', async () => {
    const db = makeDb();
    db.tables.athletes.push({ id: uid(), name: 'New Person', email: 'new@x.com', approved: false, onboarding_status: 'academy_pending', coach_id: COACH_ID });
    expect(await likelyClubMember(db.client, { name: 'New Person', email: 'new@x.com' })).toBeNull();
  });

  it('null, never a throw, when the read throws', async () => {
    const broken = { from: () => { throw new Error('down'); } };
    await expect(likelyClubMember(broken as never, { name: 'x' })).resolves.toBeNull();
  });

  it('null when the roster cannot be read', async () => {
    const db = createMemoryDb({ schema: {} });
    expect(await likelyClubMember(db.client, { name: 'x', email: 'x@x.com' })).toBeNull();
  });
});
