import { beforeEach, describe, expect, it, vi } from 'vitest';

// Q-114: the native inbox RSVP ("אגיע" from a practice push) sends groupLabel null, because it
// does not know the group. POST /api/attendance wrote that null over the group the athlete had
// saved, so they dropped out of their group's arrivals. Now a "going" with no group leaves
// group_label out of the upsert (PostgREST merge: kept on update, null on insert), and only
// "not going" clears it.

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ rows: new Map<string, Row>(), upserts: [] as Row[] }));
const keyOf = (r: Row) => `${r.athlete_id}|${r.week_start_date}|${r.day_of_week}`;

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      // The merge-duplicates upsert supabase-js sends: only the columns in the payload change.
      upsert: async (row: Row) => {
        h.upserts.push(row);
        const prev = h.rows.get(keyOf(row));
        h.rows.set(keyOf(row), prev ? { ...prev, ...row } : { group_label: null, ...row });
        return { error: null };
      },
    }),
  }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { email: 'a@x', athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'athlete' } }),
}));

const { POST } = await import('@/app/api/attendance/route');
const post = (body: Row) =>
  POST(new Request('http://x/api/attendance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
const base = { athleteId: 'a1', weekStart: '2026-12-20', day: 2 };
const saved = () => h.rows.get('a1|2026-12-20|2');

beforeEach(() => { h.rows.clear(); h.upserts.length = 0; });

describe('POST /api/attendance keeps the saved group (Q-114)', () => {
  it('a "going" with groupLabel null (native inbox) keeps the group saved earlier', async () => {
    expect((await post({ ...base, attending: true, groupLabel: 'דבוקה 2' })).status).toBe(200);
    expect((await post({ ...base, attending: true, groupLabel: null })).status).toBe(200);
    expect(h.upserts[1]).not.toHaveProperty('group_label');
    expect(saved()).toMatchObject({ attending: true, group_label: 'דבוקה 2' });
  });

  it('a "going" with no groupLabel at all, or an empty one, keeps it too', async () => {
    await post({ ...base, attending: true, groupLabel: 'דבוקה 1' });
    await post({ ...base, attending: true });
    await post({ ...base, attending: true, groupLabel: '' });
    expect(saved()).toMatchObject({ attending: true, group_label: 'דבוקה 1' });
  });

  it('a first "going" with no group is saved with no group', async () => {
    await post({ ...base, attending: true, groupLabel: null });
    expect(saved()).toMatchObject({ attending: true, group_label: null });
  });

  it('a new group replaces the old one', async () => {
    await post({ ...base, attending: true, groupLabel: 'דבוקה 1' });
    await post({ ...base, attending: true, groupLabel: 'דבוקה 3' });
    expect(saved()).toMatchObject({ group_label: 'דבוקה 3' });
  });

  it('"not going" still clears the group', async () => {
    await post({ ...base, attending: true, groupLabel: 'דבוקה 2' });
    await post({ ...base, attending: false, groupLabel: null });
    expect(h.upserts[1]).toMatchObject({ group_label: null });
    expect(saved()).toMatchObject({ attending: false, group_label: null });
  });
});
