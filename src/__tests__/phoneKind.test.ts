import { beforeEach, describe, expect, it, vi } from 'vitest';
import { phoneKinds } from '@/lib/onboarding/phone-kind';

/** Which phone whoever did not finish connecting has. Synthetic data only. */
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9)';
const COMPUTER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
type Answer = { data: unknown[] | null; error: unknown };
let tables: Record<string, Answer>;
let asked: string[];
const db = {
  from: (table: string) => {
    asked.push(table);
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'in', 'order', 'range']) b[m] = () => b;
    b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(tables[table] ?? { data: [], error: null }).then(res, rej);
    return b;
  },
} as never;
const none = () => false;

beforeEach(() => { tables = {}; asked = []; vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('phoneKinds', () => {
  it('the iPhone app answers by itself, with no further read', async () => {
    expect(await phoneKinds(db, ['a'], () => true)).toEqual(new Map([['a', 'iphone']]));
    expect(asked).toEqual([]);
  });

  it('the newest phone wins, a computer is never a phone', async () => {
    tables.push_subscriptions = { data: [
      { athlete_id: 'a', created_at: '2027-01-01T08:00:00Z', user_agent: ANDROID },
      { athlete_id: 'b', created_at: '2027-01-02T08:00:00Z', user_agent: COMPUTER },
      { athlete_id: 'c', created_at: '2027-01-01T08:00:00Z', user_agent: IPHONE },
    ], error: null };
    tables.onboarding_events = { data: [
      { athlete_id: 'a', created_at: '2026-12-31T08:00:00Z', device: 'iphone' },
      { athlete_id: 'c', created_at: '2027-01-02T08:00:00Z', device: 'android' },
      { athlete_id: 'd', created_at: '2027-01-02T08:00:00Z', device: 'ipad' },
    ], error: null };
    expect(Object.fromEntries((await phoneKinds(db, ['a', 'b', 'c', 'd', 'e'], none))!)).toEqual({ a: 'android', b: 'unknown', c: 'android', d: 'iphone', e: 'unknown' });
  });

  it('not read is not "unknown"; a database without the steps still answers', async () => {
    tables.push_subscriptions = { data: [{ athlete_id: 'a', created_at: '2027-01-01T08:00:00Z', user_agent: IPHONE }], error: null };
    tables.onboarding_events = { data: null, error: { code: '42P01', message: 'relation does not exist' } };
    expect(await phoneKinds(db, ['a'], none)).toEqual(new Map([['a', 'iphone']]));
    tables.onboarding_events = { data: null, error: { code: '57014', message: 'timeout' } };
    expect(await phoneKinds(db, ['a'], none)).toBeNull();
  });
});
