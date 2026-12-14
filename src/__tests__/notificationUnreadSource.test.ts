import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { IOS_CONTRACT } from './helpers/ios-contract';

/**
 * One unread number for the bell and the inbox (d0112, confirmed — not a new route).
 *
 * The bell and the inbox both count from ONE read: GET /api/notifications/inbox, with the same
 * `visibleUnread` rule (lib/notifications/history.ts) on the PWA, and the same InboxStore on native (its
 * bell reads `InboxStore.unread`, never a second request). GET /api/notifications/unread is a different
 * number on purpose — the OS app-icon badge (raw rows + chat), set by push and by the foreground self-heal.
 * This pins both halves so a third source can't creep back in.
 */
const src = (p: string) => readFileSync(p, 'utf8');
const INBOX_KEY = '`/api/notifications/inbox?athleteId=${encodeURIComponent(athleteId)}`';

describe('unread: one source for the bell and the inbox', () => {
  it('the PWA bell reads the inbox and counts visibleUnread', () => {
    const header = src('src/components/Header.tsx');
    expect(header).toContain(INBOX_KEY);
    expect(header).toContain('visibleUnread(');
    // (a comment there still names the old source; no request does)
    expect(header).not.toMatch(/(useApi|fetch|useSWR)[^\n]*\/api\/notifications\/unread/);
  });

  it('the PWA inbox page reads the same key', () => {
    expect(src('src/app/(app)/dashboard/notifications/page.tsx')).toContain(INBOX_KEY);
  });

  it('the inbox route answers its unread total over the rows it returns', () => {
    expect(src('src/app/api/notifications/inbox/route.ts')).toContain('unread: items.filter((i) => i.unread).length');
  });

  it('both routes are in the iOS contract: inbox { items, unread }, badge { count }', () => {
    expect(IOS_CONTRACT.routes['notifications.inbox'].response.required).toEqual(expect.arrayContaining(['items', 'unread']));
    expect(IOS_CONTRACT.routes['notifications.unread'].response.required).toEqual(['count']);
  });

  it('the badge route stays the OS badge (unreadCountForAthlete)', () => {
    expect(src('src/app/api/notifications/unread/route.ts')).toContain('unreadCountForAthlete(');
  });
});
