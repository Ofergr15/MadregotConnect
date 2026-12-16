import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { coachPainDestination } from '@/lib/feedback/coach-pain-web';
import { matchPushTarget } from '@/lib/notifications/push-targets';

/** Q-103: a staff tap on a pain-report push must land somewhere real on the PWA. */
describe('coach pain push on the web', () => {
  const A = '4e7d7c0f-3a13-4c86-a5f8-b103f1506f81';
  it('an allowed read goes to the runner profile (staff panel)', () => {
    expect(coachPainDestination(true, { report: { athleteId: A } })).toBe(`/dashboard/teammate/${A}`);
  });
  it('a refused read, a failed fetch or a malformed body goes to the inbox', () => {
    expect(coachPainDestination(false, null)).toBe('/dashboard/notifications');
    expect(coachPainDestination(true, {})).toBe('/dashboard/notifications');
    expect(coachPainDestination(true, { report: { athleteId: '../admin' } })).toBe('/dashboard/notifications');
  });
  it('the push url is a web target and the page exists', () => {
    expect(matchPushTarget('/coach/pain/abc')?.nativeOnly).toBeFalsy();
    expect(existsSync('src/app/(app)/coach/pain/[id]/page.tsx')).toBe(true);
  });
});
