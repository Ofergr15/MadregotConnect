import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * One sender (d0112, lib/notifications/send.ts). A notification goes through sendNotification, or through the
 * transports it wraps (lib/push.ts notifyAthlete for a member, lib/notifications/staff.ts notifyStaff for a
 * routed management kind). Calling the raw push transport directly skips the shared rules — the category
 * from the kind, routing, dedup — so nothing outside the module may do it.
 *
 * The straggler list is EMPTY (d0112 follow-up): every file outside the module now sends through
 * sendNotification. A new direct caller fails the first test.
 *
 * The 14 former stragglers still carry their pre-d0112 call for the flag-OFF branch of
 * `notif_unified_senders` (lib/notifications/unified-flag.ts), word for word, through the legacy shim
 * (lib/notifications/legacy-transport.ts `legacyPush.*`). The shim is pinned below: only the files in
 * FLAG_OFF_PATHS may use it, each of them must also call sendNotification and read the flag, and the list
 * may only shrink — it, the shim and the flag go together when the flag is retired.
 */

const TRANSPORT = /\b(sendPushLocalized|sendPushToSubscriptions|sendPushDetailed|persistNotifications)\(/;
const LEGACY = /\blegacyPush\.(localized|detailed|persist)\(/;

/** The module itself: the transport, the wrappers sendNotification delegates to, and the flag-off shim. */
const CORE = new Set([
  'src/lib/push.ts',
  'src/lib/notifications/staff.ts',
  'src/lib/notifications/send.ts',
  'src/lib/notifications/legacy-transport.ts',
  // Item 142: sends on what the module itself already built and kept (its kind, people and texts are set), and asks the owner.
  'src/lib/notifications/send-approval-run.ts',
]);

/** Direct callers still allowed. Empty: any direct sender fails. */
const STRAGGLERS = new Map<string, string>([]);

/** The flag-off branch of notif_unified_senders: the former stragglers, old call kept behind `legacyPush.*`. */
const FLAG_OFF_PATHS = new Set([
  'src/app/api/admin/move/route.ts',
  'src/app/api/push/test/route.ts',
  'src/app/api/notifications/route.ts',
  'src/app/api/cron/notifications/route.ts',
  'src/app/api/admin/publish/message/route.ts',
  'src/app/api/cron/tick/route.ts',
  'src/app/api/cron/workout-watch/route.ts',
  'src/app/api/events/route.ts',
  'src/app/api/events/[id]/publish/route.ts',
  'src/app/api/feed/posts/route.ts',
  'src/lib/academy/testReminders-server.ts',
  'src/lib/day-session/server.ts',
  'src/lib/race-live/server.ts',
  'src/lib/surveys.ts',
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : files(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

const ROOT = process.cwd();
const all = files(join(ROOT, 'src')).map((f) => ({ path: relative(ROOT, f).split('\\').join('/'), src: readFileSync(f, 'utf8') }));
const callers = all.filter((f) => TRANSPORT.test(f.src)).map((f) => f.path);
const legacyUsers = all.filter((f) => LEGACY.test(f.src) || f.src.includes("from '@/lib/notifications/legacy-transport'")).map((f) => f.path);

describe('notifications: one sender', () => {
  it('no new file calls the raw push transport (use sendNotification)', () => {
    const extra = callers.filter((f) => !CORE.has(f) && !STRAGGLERS.has(f));
    expect(extra).toEqual([]);
  });

  it('the straggler list is empty: nothing outside the module calls the transport', () => {
    expect([...STRAGGLERS.keys()]).toEqual([]);
    expect(callers.filter((f) => !CORE.has(f))).toEqual([]);
  });

  it('the legacy shim is used only by the flag-off branches of notif_unified_senders', () => {
    const extra = legacyUsers.filter((f) => !CORE.has(f) && !FLAG_OFF_PATHS.has(f));
    expect(extra).toEqual([]);
  });

  it('the flag-off list only shrinks: every listed file still has both branches', () => {
    for (const f of FLAG_OFF_PATHS) {
      const src = all.find((x) => x.path === f)?.src ?? '';
      expect(LEGACY.test(src), `${f}: no legacyPush call left — remove it from FLAG_OFF_PATHS`).toBe(true);
      expect(src, f).toContain('sendNotification(');
      expect(src, f).toContain('unifiedSendersOn(');
    }
  });

  it('the five d0112 migrations go through sendNotification', () => {
    for (const f of [
      'src/app/api/admin/cheers/route.ts',
      'src/app/api/admin/club-stories/route.ts',
      'src/app/api/admin/perks/route.ts',
      'src/app/api/photos/notify-import/route.ts',
      'src/app/api/photos/enroll-selfie/route.ts',
    ]) {
      const s = readFileSync(join(ROOT, f), 'utf8');
      expect(s, f).toContain('sendNotification(');
      expect(TRANSPORT.test(s), f).toBe(false);
    }
  });
});
