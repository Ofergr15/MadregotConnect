// "No push is shown at all" errs towards sending, and is still one mail a day. Resend is played by its key. Synthetic only.
import { beforeEach, expect, it, vi } from 'vitest';

type Mail = { idempotencyKey?: string; subject: string };
const h = vi.hoisted(() => ({ accepted: new Map<string, string>(), refuse: false, asked: 0 }));
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: Mail) => {
  h.asked++;
  if (h.refuse) return { ok: false, status: 'refused', code: 'daily_quota_exceeded' };
  const had = h.accepted.get(m.idempotencyKey!);
  if (had !== undefined && had !== m.subject) return { ok: false, status: 'refused', code: 'invalid_idempotent_request' };
  h.accepted.set(m.idempotencyKey!, m.subject);
  return { ok: true, status: 'sent' };
} }));
const { runPushDownAlarm } = await import('@/lib/push-down-alarm');

let rows: Set<string>, readable: boolean, writable: boolean, pushes: boolean[], failed: string[], accepted: number;
/** One tick; every tick has other numbers, as in life. */
const tick = () => runPushDownAlarm({
  day: '2026-10-19', to: 'owner@example.test', counts: { sent: 40, accepted: accepted++, shown: 0, minutes: 30 },
  inLedger: async (t) => (readable ? rows.has(t) : null),
  claimFired: async (t) => { if (writable) rows.add(t); return writable; },
  push: async (_t, mailed) => { pushes.push(mailed); },
  fail: (e) => { failed.push(e.message); },
});
beforeEach(() => { h.accepted.clear(); h.refuse = false; h.asked = 0; rows = new Set(); readable = writable = true; pushes = []; failed = []; accepted = 20; });

it('two ticks: one mail, one push, nothing to report', async () => {
  expect(await tick()).toContain('+ mail');
  expect(await tick()).toBeNull();
  expect([h.asked, pushes, failed]).toEqual([1, [true], []]);
});

it.each([['read', () => { readable = false; }], ['written', () => { writable = false; }]])('a ledger that cannot be %s: it still goes, once, and is reported', async (what, breakIt) => {
  breakIt();
  await tick(); await tick();
  expect([h.accepted.size, pushes]).toEqual([1, [true]]);
  expect(failed[0]).toContain(`ledger not ${what}`);
});

it('a refused mail is reported and tried again by the next tick, with one push meanwhile', async () => {
  h.refuse = true;
  await tick(); await tick();
  expect(failed).toEqual(Array(2).fill('push-down mail not sent: daily_quota_exceeded'));
  expect(pushes).toEqual([false]);
  h.refuse = false;
  expect(await tick()).toContain('+ mail');
  expect(await tick()).toBeNull();
  expect([h.accepted.size, pushes]).toEqual([1, [false]]);
});

it('a tick cut after the mail, before the ledger: the next one closes the day without a second mail', async () => {
  await tick(); rows.clear();
  expect(await tick()).toBeNull();
  expect(rows.has('pushHealthDown:2026-10-19')).toBe(true);
  expect([h.accepted.size, pushes, failed]).toEqual([1, [true], []]);
});
