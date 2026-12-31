import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PUSH_TARGETS, matchPushTarget } from '@/lib/notifications/push-targets';
import { reviewUrl } from '@/lib/session-review/model';
import * as academy from '@/lib/academy/deep-links';
import { planPushedUrl, programWeekUrl } from '@/lib/academy/member-links';
import { REMINDER_URL } from '@/lib/academy/testReminders';
import { INBOX_PATH, coachMessageUrl } from '@/lib/notifications/coach-message-link';
import { newRecordUrl } from '@/lib/prs/new-record-alert';
import { entryQueueSignupUrl } from '@/lib/signup-queue';
import { postWorkoutPromptUrl } from '@/lib/post-workout';
import { shareUrl } from '@/lib/workout-shares/model';
import { groupChatUrl } from '@/lib/group-chat/logic';
import { editorUrl } from '@/lib/week-summary/model';
import { YOUR_WEEK_URL } from '@/lib/weekly-summary/your-week';
import { WEEK_SUMMARY_PUSH_URL } from '@/lib/weekly-summary/summary-push';
import { PODIUM_ADMIN_URL, PODIUM_URL } from '@/lib/podium/notify';
import { PENDING_REMINDER_URL } from '@/lib/onboarding/pending-reminder';
import { GARMIN_RECONNECT_URL } from '@/lib/garmin/connection-health';
import { PLAN_RUNNER_URL, PLAN_STAFF_URL } from '@/lib/plan-builder/server';

/** Every path a link helper puts on a push is in PUSH_TARGETS (and so in docs/push-targets.md). */

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => { throw new Error('no database here'); } }));

const ACADEMY: Record<string, string[]> = {
  ACADEMY_PATH: [academy.ACADEMY_PATH],
  academySetupUrl: [academy.academySetupUrl('a b')],
  academyTraineeUrl: [academy.academyTraineeUrl('a b')],
  academyThreadUrl: [
    academy.academyThreadUrl({ recipientIsStaff: false, traineeId: 't' }), academy.academyThreadUrl({ recipientIsStaff: true, traineeId: 't' }),
    academy.academyThreadUrl({ recipientIsStaff: true, traineeId: null }),
  ],
  academyTestUrl: [academy.academyTestUrl({ recipientIsStaff: true }), academy.academyTestUrl({ recipientIsStaff: false })],
  academyBoardUrl: [academy.academyBoardUrl(), academy.academyBoardUrl({ open: '2026-12-24', view: 'month' })],
  upgradeLegacyAcademyUrl: [academy.upgradeLegacyAcademyUrl('academy_message', academy.ACADEMY_PATH, { viewerIsStaff: true, actorAthleteId: 't' })],
  TRAINEE_ENTRY_URL: [academy.TRAINEE_ENTRY_URL],
  testEntryUrl: [academy.testEntryUrl({ traineeV2: true }), academy.testEntryUrl({ traineeV2: false })],
};
/** Links between pages only: no push carries them. */
const NOT_PUSHED = ['TRAINEE_PROGRESS_PATH', 'traineeProgressUrl'];

const OTHERS: Record<string, string[]> = {
  planPushedUrl: [planPushedUrl(false, '2026-12-20', [1]), planPushedUrl(true, '2026-12-20', [1]), planPushedUrl(true, '2026-12-20', [])],
  programWeekUrl: [programWeekUrl('2026-12-27')],
  REMINDER_URL: [REMINDER_URL], INBOX_PATH: [INBOX_PATH],
  coachMessageUrl: [
    coachMessageUrl({ isAcademy: true, isStaff: false }, 'c'), coachMessageUrl({ isAcademy: false, isStaff: false }, 'c'), coachMessageUrl({ isAcademy: false, isStaff: false }, null),
  ],
  newRecordUrl: [newRecordUrl('a', { bucket: '10k', activityId: 'x' })],
  entryQueueSignupUrl: [entryQueueSignupUrl(), entryQueueSignupUrl('r')],
  postWorkoutPromptUrl: [postWorkoutPromptUrl('1', 'u')],
  shareUrl: [shareUrl('s')], groupChatUrl: [groupChatUrl('g')],
  editorUrl: [editorUrl('2026-12-20')], YOUR_WEEK_URL: [YOUR_WEEK_URL], WEEK_SUMMARY_PUSH_URL: [WEEK_SUMMARY_PUSH_URL],
  PODIUM_URL: [PODIUM_URL], PODIUM_ADMIN_URL: [PODIUM_ADMIN_URL], PENDING_REMINDER_URL: [PENDING_REMINDER_URL],
  reviewUrl: [reviewUrl('session', '2026-12-22'), reviewUrl('week', '2026-12-20')],
  GARMIN_RECONNECT_URL: [GARMIN_RECONNECT_URL], PLAN_RUNNER_URL: [PLAN_RUNNER_URL], PLAN_STAFF_URL: [PLAN_STAFF_URL],
};

describe('push link helpers', () => {
  for (const [name, urls] of Object.entries({ ...ACADEMY, ...OTHERS })) {
    it(`${name} builds listed paths only`, () => { for (const u of urls) expect(matchPushTarget(u), u).not.toBeNull(); });
  }
  it('a new academy link helper has to be added above', () => {
    const helpers = Object.keys(academy).filter((k) => /(Url|_URL|_PATH)$/.test(k));
    expect(helpers.sort()).toEqual([...Object.keys(ACADEMY), ...NOT_PUSHED].sort());
  });
  it("one trainee's page is its own target, not the academy home", () => {
    expect(matchPushTarget(academy.academyTraineeUrl('t'))?.kind).toBe('academyTrainee');
  });
  it('docs/push-targets.md has a row for every path', () => {
    const doc = readFileSync('docs/push-targets.md', 'utf8');
    for (const t of PUSH_TARGETS) expect(doc).toContain(`| \`${t.pattern}\` | \`${t.kind}\` |`);
  });
});
