import { describe, it, expect } from 'vitest';
import { mutedAmong, mutedGroupsOf, setMuted, isMissingTable } from '@/lib/group-chat/mutes';

/** A chainable stand-in for the few supabase-js calls mutes.ts makes. */
function fakeDb(answer: { data?: unknown; error?: { code?: string; message?: string } | null } | 'throw') {
  const calls: Array<[string, unknown[]]> = [];
  const chain: Record<string, unknown> = {};
  for (const m of ['from', 'select', 'eq', 'in', 'upsert', 'delete', 'maybeSingle']) {
    chain[m] = (...args: unknown[]) => { calls.push([m, args]); if (answer === 'throw' && m === 'select') throw new Error('boom'); return chain; };
  }
  chain.then = (res: (v: unknown) => unknown) => res(answer === 'throw' ? { data: null, error: null } : { data: answer.data ?? null, error: answer.error ?? null });
  return { db: chain as never, calls };
}

describe('group chat mutes (370)', () => {
  it('reads who muted, among the recipients only', async () => {
    const { db, calls } = fakeDb({ data: [{ athlete_id: 'b' }] });
    expect([...await mutedAmong(db, 'g', ['a', 'b'])]).toEqual(['b']);
    expect(calls).toContainEqual(['in', ['athlete_id', ['a', 'b']]]);
  });
  it('fails OPEN: missing table, error or throw = nobody muted (a broken read never silences a chat)', async () => {
    expect((await mutedAmong(fakeDb({ error: { code: '42P01' } }).db, 'g', ['a'])).size).toBe(0);
    expect((await mutedAmong(fakeDb({ error: { message: 'x' } }).db, 'g', ['a'])).size).toBe(0);
    expect((await mutedAmong(fakeDb('throw').db, 'g', ['a'])).size).toBe(0);
    expect((await mutedGroupsOf(fakeDb({ error: { code: 'PGRST205' } }).db, 'me')).size).toBe(0);
    expect((await mutedGroupsOf(fakeDb({ data: [] }).db, null)).size).toBe(0);
  });
  it('no recipients = no query', async () => {
    const { db, calls } = fakeDb({ data: [] });
    expect((await mutedAmong(db, 'g', [])).size).toBe(0);
    expect(calls).toHaveLength(0);
  });
  it('lists the groups the caller muted', async () => {
    expect([...await mutedGroupsOf(fakeDb({ data: [{ group_id: 'g1' }, { group_id: 'g2' }] }).db, 'me')]).toEqual(['g1', 'g2']);
  });
  it('writes: ok, unavailable while 370 is unapplied, failed otherwise', async () => {
    expect(await setMuted(fakeDb({}).db, 'me', 'g', true)).toBe('ok');
    const off = fakeDb({});
    expect(await setMuted(off.db, 'me', 'g', false)).toBe('ok');
    expect(off.calls.map((c) => c[0])).toContain('delete');
    expect(await setMuted(fakeDb({ error: { code: '42P01' } }).db, 'me', 'g', true)).toBe('unavailable');
    expect(await setMuted(fakeDb({ error: { code: '23505', message: 'dup' } }).db, 'me', 'g', true)).toBe('failed');
  });
  it('on 370 alone (385 columns missing) the on/off mute falls back to "row = muted"', async () => {
    const on = fakeDb({ error: { code: '42703', message: 'column group_chat_mutes.muted does not exist' } });
    // The fallback upsert answers the same error in this fake, which is "failed", not "unavailable":
    // a missing COLUMN is never mistaken for a missing table.
    expect(await setMuted(on.db, 'me', 'g', true)).toBe('failed');
    expect(on.calls.filter((c) => c[0] === 'upsert').at(-1)?.[1][0]).toEqual({ athlete_id: 'me', group_id: 'g' });
    const off = fakeDb({ error: { code: '42703', message: 'column group_chat_mutes.muted does not exist' } });
    await setMuted(off.db, 'me', 'g', false);
    expect(off.calls.map((c) => c[0])).toContain('delete');
  });
  it('recognises a missing table by code or message', () => {
    expect(isMissingTable({ code: '42P01' })).toBe(true);
    expect(isMissingTable({ message: 'Could not find the table public.group_chat_mutes in the schema cache' })).toBe(true);
    expect(isMissingTable({ message: 'relation "athletes" does not exist' })).toBe(false);
    expect(isMissingTable(null)).toBe(false);
    expect(isMissingTable({ code: '42703', message: 'column group_chat_mutes.muted does not exist' })).toBe(false);
  });
});
