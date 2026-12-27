import { describe, expect, it } from 'vitest';
import { painFollowupCopy, painNoCheckinCopy, painReplyCopy, painReportCopy } from '@/lib/notifications/copy';

/**
 * A push shows on a lock screen and stays in the notification history. About pain it says that there is
 * something to open and whose it is: never where it hurts, how much, or what anybody wrote.
 */
const DETAIL = /ברך|knee|\d+\/10|קרח|ice/i;
// What the senders hold, handed over as they did before.
const held = { athleteName: 'דנה', coachName: 'נועה', area: 'ברך', severity: 8, severe: false, text: 'לשים קרח על הברך' };

describe('pushes about pain carry no detail', () => {
  it.each([
    ['a new report', painReportCopy],
    ['the question to the runner', painFollowupCopy],
    ['two weeks without an update', painNoCheckinCopy],
    ["the coach's answer", painReplyCopy],
  ] as const)('%s', (_n, copy) => {
    for (const locale of ['he', 'en'] as const) {
      const { title, body } = (copy as (l: 'he' | 'en', p: typeof held) => { title: string; body: string })(locale, held);
      expect(`${title} ${body}`).not.toMatch(DETAIL);
      expect(title && body).toBeTruthy();
    }
  });

  it('still says who, and that a severe report is severe', () => {
    expect(painReportCopy('he', { athleteName: 'דנה', severe: true })).toEqual({ title: '🩹 דיווח כאב — חמור', body: 'דנה · לחיצה פותחת את הדיווח' });
    expect(painReportCopy('he', { athleteName: 'דנה', severe: false }).title).toBe('🩹 דיווח כאב');
    expect(painNoCheckinCopy('he', { athleteName: 'דנה' }).body).toContain('דנה');
    expect(painReplyCopy('he', { coachName: 'נועה' }).title).toContain('נועה');
  });
});
