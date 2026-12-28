import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';

// Every notification has to open the exact place it is about (2026-10-06 audit):
// these used to land on a landing screen, a disabled page, or the reader's own
// profile. Pinned at the source, since the URL is a string in each sender.
const src = (p: string) => readFileSync(p, 'utf8');

describe('notification links open the exact place', () => {
  it('watch not on the watch → the data-source screen with the reconnect button', () => {
    // The immediate "disconnected" push became the one 20:00 reminder (lib/watch/evening-reminder.ts).
    expect(src('src/lib/watch/evening-reminder.ts')).toContain("url: '/dashboard/profile?tab=datasource'");
  });
  it('shoe limit → the profile, where the shoes are', () => {
    expect(src('src/lib/shoes.ts')).not.toContain("url: '/dashboard/settings'");
  });
  it('a new perk opens that perk', () => {
    expect(src('src/app/api/admin/perks/route.ts')).toContain('/dashboard/benefits?perk=${data.id}');
  });
  it('a follow opens the follower, not your own profile', () => {
    expect(src('src/app/api/athletes/follow/route.ts')).toContain('teammateHref(followerId)');
  });
  it('photo pushes open the photos page, now live (10-27; it was /feed while the page was off)', () => {
    expect(src('src/app/api/photos/notify-import/route.ts')).toContain("GALLERY = '/dashboard/photos'");
    expect(src('src/app/api/photos/enroll-selfie/route.ts')).toContain("url: '/dashboard/photos'");
  });
  it('a push about a member names that member (22.12: these opened the bare home screen)', () => {
    expect(src('src/app/api/athletes/[id]/availability/route.ts')).toContain("url: teammateHref(id) ?? '/dashboard'");
    expect(src('src/app/api/pain-reports/route.ts')).toContain("url: teammateHref(caller.athleteId) ?? '/dashboard'");
    expect(src('src/app/api/academy/threads/messages/route.ts')).toContain("url: teammateHref(trainee.id) ?? '/dashboard'");
    expect(src('src/lib/academy/ask-coach-unhandled-server.ts')).toContain(": teammateHref(only?.athleteId) ?? '/dashboard'");
  });
  it('a youth gets the bare home url (their own thread); only staff get the thread id', () => {
    expect(src('src/lib/youth/messages-server.ts')).toContain("url: toStaff ? `/dashboard?youth=${encodeURIComponent(p.youthId)}` : '/dashboard'");
  });
  it('a coach message is written to the inbox too, not only pushed', () => {
    const s = src('src/app/api/workout-feedback/[id]/messages/route.ts');
    // notifyOnce is notifyAthlete, once per saved message.
    expect(s).toContain('notifyOnce(');
    expect(src('src/lib/notifications/once.ts')).toContain('return notifyAthlete(');
    expect(s).not.toContain('sendPushLocalized(');
  });
});
