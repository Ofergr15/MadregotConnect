import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * One sender (d0112, lib/notifications/send.ts). A notification goes through sendNotification, or through the
 * transports it wraps (lib/push.ts notifyAthlete for a member, lib/notifications/staff.ts notifyStaff for a
 * routed management kind). Calling the raw push transport directly skips the shared rules — the category
 * from the kind, routing, dedup — so it is allowed only in the files listed here, each with why it still does.
 *
 * This list may only SHRINK: a new direct caller fails the first test, and a file that stopped calling the
 * transport fails the second until its row is removed. Moving one of these onto sendNotification is the
 * follow-up work, tracked in docs/notifications-sharing.md.
 */

const TRANSPORT = /\b(sendPushLocalized|sendPushToSubscriptions|sendPushDetailed|persistNotifications)\(/;

/** The module itself: the transport, and the two wrappers sendNotification delegates to. */
const CORE = new Set(['src/lib/push.ts', 'src/lib/notifications/staff.ts', 'src/lib/notifications/send.ts']);

const STRAGGLERS = new Map<string, string>([
  ['src/app/api/admin/move/route.ts', 'diagnostic: a test push to the caller\'s own devices during a server move'],
  ['src/app/api/push/test/route.ts', 'diagnostic: "send me a test push" from Settings'],
  ['src/app/api/notifications/route.ts', 'the Notification Center composer: its own scheduled_notifications row IS the broadcast record'],
  ['src/app/api/cron/notifications/route.ts', 'the scheduled-notification scanner: sends rows the composer already wrote'],
  ['src/app/api/admin/publish/message/route.ts', 'staff publish: writes its own audience row (group / all), then pushes'],
  ['src/app/api/cron/tick/route.ts', 'eight cron jobs with ledger-row idempotency (#ledger:) — move one by one onto objectId dedup'],
  ['src/app/api/cron/workout-watch/route.ts', 'ledger-row idempotency (#ledger:) — move onto objectId dedup'],
  ['src/app/api/events/route.ts', 'event published to a group / everyone: audience row'],
  ['src/app/api/events/[id]/publish/route.ts', 'event published to a group / everyone: audience row'],
  ['src/app/api/feed/posts/route.ts', 'club post push to the post\'s audience (the inbox shows the post itself)'],
  ['src/lib/academy/testReminders-server.ts', 'academy test reminders with their own ledger rows'],
  ['src/lib/day-session/server.ts', 'one-day session: RSVP audience fan-out + its own rows'],
  ['src/lib/race-live/server.ts', 'race-day milestones to followers, rate-shaped per race'],
  ['src/lib/surveys.ts', 'survey broadcast: the survey row is the audience record'],
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : files(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

const ROOT = process.cwd();
const callers = files(join(ROOT, 'src'))
  .filter((f) => TRANSPORT.test(readFileSync(f, 'utf8')))
  .map((f) => relative(ROOT, f).split('\\').join('/'));

describe('notifications: one sender', () => {
  it('no new file calls the raw push transport (use sendNotification)', () => {
    const extra = callers.filter((f) => !CORE.has(f) && !STRAGGLERS.has(f));
    expect(extra).toEqual([]);
  });

  it('the straggler list only shrinks: every listed file still calls the transport', () => {
    const gone = [...STRAGGLERS.keys()].filter((f) => !callers.includes(f));
    expect(gone).toEqual([]);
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
