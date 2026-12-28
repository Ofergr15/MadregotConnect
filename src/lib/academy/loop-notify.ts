/**
 * The academy's quiet loop, made audible (launch report BL8 / N7).
 *
 * Every one of these events used to happen with no push and no inbox row: a test
 * invitation, the trainee confirming a slot, the trainee submitting a test, the coach
 * approving it, the analysis being sent, a band being set, a plan saved without a watch
 * (or a Garmin push that failed), a pace update, a coach picked at accept, a missed-week
 * rewrite. Each send below is one `notifyAthlete` call (push + inbox row) and is
 * best-effort: the event already happened, and a failed push must never turn a saved
 * test or a sent plan into an error. Callers `await` them inside a try, or chain
 * `.catch()`.
 *
 * The copy lives here rather than in copy.ts only because these ten belong together and
 * nothing else reads them; they follow copy.ts's shape (per language, a function each).
 * Hebrew addresses the trainee in the plural/neutral form the app uses where gender is
 * unknown.
 */
import { notifyAthlete, type NotifyAthleteOptions } from '@/lib/push';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { keyed, stillToTell, type Told } from '@/lib/notifications/told';
import type { PushCopy } from '@/lib/notifications/copy';
import { academyBoardUrl, academyTestUrl, academyThreadUrl, academyTraineeUrl, academySetupUrl } from './deep-links';
import { PRICING_PROTOCOLS } from './coach-baseline';
import { errorCode, swallow } from '@/lib/errors/swallowed';
import { mayTellOf } from '@/lib/plan-builder/week-told';
import { createServerClient } from '@/lib/supabase/server';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { levelName } from '@/lib/academy/bands';
import { asCoverer, coveringCopy } from './coach-cover';
import type { CoverTo } from './coach-cover-server';
import { holdMany } from '@/lib/notifications/group-ask';

type Db = { from: (table: string) => any };

const first = (name: string | null | undefined) => (name || '').trim().split(/\s+/)[0] || '';

/** The kinds this module sends. Mapped to a preference category in notifications/prefs.ts. */
export const LOOP_KINDS = {
  testInvite: 'academy_test_invite',
  testConfirmed: 'academy_test_confirmed',
  testOtherTime: 'academy_test_other_time',
  testSubmitted: 'academy_test_submitted',
  testApproved: 'academy_test_approved',
  testRejected: 'academy_test_rejected',
  goalChanged: 'academy_goal_changed',
  goalResult: 'academy_goal_result',
  testAnalysis: 'academy_test_analysis',
  bandSet: 'academy_band_set',
  planSaved: 'academy_plan_saved',
  paceUpdate: 'academy_pace_update',
  missedWeek: 'academy_missed_week',
  removed: 'academy_removed',
  traineeJoined: 'academy_trainee_joined',
  bandMissing: 'academy_band_missing',
  bandMissingNoCoach: 'academy_band_missing_no_coach',
} as const;

// ── Copy ────────────────────────────────────────────────────────────────────

export function testInviteCopy(locale: NotificationLocale, p: { coach?: string | null }): PushCopy {
  const who = first(p.coach);
  return locale === 'he'
    ? { title: '🎯 הוזמנת לטסט', body: `${who ? `ההזמנה מ־${who}. ` : ''}לחיצה פותחת את ההזמנה לבחירת מועד.` }
    : { title: '🎯 You are invited to a test', body: `${who ? `${who} invited you. ` : ''}Tap to pick a time.` };
}

export function testConfirmedCopy(locale: NotificationLocale, p: { trainee?: string | null; slot?: string | null }): PushCopy {
  const who = (p.trainee || '').trim() || (locale === 'he' ? 'מישהו מהאקדמיה' : 'A trainee');
  const slot = (p.slot || '').trim();
  return locale === 'he'
    ? { title: `🎯 מועד לטסט אושר · ${who}`, body: slot ? `${slot}. לחיצה פותחת את הטסטים.` : 'לחיצה פותחת את הטסטים.' }
    : { title: `🎯 ${who} confirmed a test time`, body: slot ? `${slot}. Tap to open the tests.` : 'Tap to open the tests.' };
}

export function testOtherTimeCopy(locale: NotificationLocale, p: { trainee?: string | null; note?: string | null }): PushCopy {
  const who = (p.trainee || '').trim() || (locale === 'he' ? 'מישהו מהאקדמיה' : 'A trainee');
  const note = (p.note || '').trim().slice(0, 120);
  return locale === 'he'
    ? { title: `🎯 בקשה לזמן אחר לטסט · ${who}`, body: note ? `״${note}״ · לחיצה פותחת את הטסטים.` : 'אף אחד מהזמנים לא מסתדר. לחיצה פותחת את הטסטים.' }
    : { title: `🎯 ${who} asked for another test time`, body: note ? `"${note}" · Tap to open the tests.` : 'None of the times work. Tap to open the tests.' };
}

export function testSubmittedCopy(locale: NotificationLocale, p: { trainee?: string | null }): PushCopy {
  const who = (p.trainee || '').trim() || (locale === 'he' ? 'מישהו מהאקדמיה' : 'A trainee');
  return locale === 'he'
    ? { title: `🎯 תוצאת טסט חדשה · ${who}`, body: 'מחכה לאישור שלך. לחיצה פותחת את הטסטים.' }
    : { title: `🎯 ${who} sent a test result`, body: 'Waiting for your approval. Tap to open the tests.' };
}

/** Does this test price workouts? The same rule the loads are priced by: 30 minutes or the coach's baseline. */
export function testPrices(protocol: string | null | undefined, excludedReason?: string | null): boolean {
  return (PRICING_PROTOCOLS as readonly string[]).includes(protocol || '') && !excludedReason;
}

/**
 * E-04: "your paces now follow it" went out for every test. A 2000 m test changes no pace, a
 * 30-minute one only those of workouts written from now on, and paces the coach set by hand win.
 */
export function testApprovedCopy(locale: NotificationLocale, p: { prices: boolean }): PushCopy {
  if (locale === 'he') {
    return {
      title: '🎯 הטסט שלך אושר',
      body: `${p.prices ? 'הקצבים באימונים חדשים ייקבעו לפיו, אלא אם נקבעו לך אחרים.' : 'התוצאה נשמרה, והקצבים שלך לא משתנים בעקבותיה.'} לחיצה פותחת את הטסטים.`,
    };
  }
  return {
    title: '🎯 Your test was approved',
    body: `${p.prices ? 'New workouts take their paces from it, unless your coach set others.' : 'The result is saved, and your paces do not change because of it.'} Tap to open your tests.`,
  };
}

/** Says what happened and what is open now. Never why: that is the coach's to say. */
export function testRejectedCopy(locale: NotificationLocale): PushCopy {
  return locale === 'he'
    ? { title: '🎯 עדכון לגבי הטסט שלך', body: 'התוצאה לא נשמרה. אפשר לשלוח תוצאה שוב או לדבר עם צוות האימון.' }
    : { title: '🎯 An update about your test', body: 'The result was not saved. You can send a result again or talk to your coach.' };
}

/** `race` null: the goal was cleared, or has no race in it. `detail`: the distance, day and target, when known. */
export function goalChangedCopy(locale: NotificationLocale, p: { race: string | null; detail: string }): PushCopy {
  const now = [p.race, p.detail].filter(Boolean).join(' · ');
  return locale === 'he'
    ? { title: '🎯 המטרה שלך עודכנה', body: `${now ? `${now}. ` : ''}לכל שאלה אפשר לפנות לצוות האימון.` }
    : { title: '🎯 Your goal was updated', body: `${now ? `${now}. ` : ''}Ask your coach with any question.` };
}

export function goalResultCopy(locale: NotificationLocale, p: { trainee: string | null; race: string | null; time: string }): PushCopy {
  const who = (p.trainee || '').trim() || (locale === 'he' ? 'מישהו מהאקדמיה' : 'A trainee');
  const race = (p.race || '').trim();
  return locale === 'he'
    ? { title: `🏁 תוצאת מרוץ · ${who}`, body: `${race ? `${race} · ` : ''}${p.time}` }
    : { title: `🏁 Race result · ${who}`, body: `${race ? `${race} · ` : ''}${p.time}` };
}

export function testAnalysisCopy(locale: NotificationLocale, p: { coach?: string | null }): PushCopy {
  const who = first(p.coach);
  return locale === 'he'
    ? { title: '🎯 ניתוח הטסט שלך מחכה', body: `${who ? `הניתוח מ־${who} נשלח` : 'הניתוח נשלח'} לשיחה שלכם. לחיצה פותחת אותה.` }
    : { title: '🎯 Your test analysis is in', body: `${who ? `${who} sent it ` : 'It was sent '}to your conversation. Tap to open it.` };
}

export function bandSetCopy(locale: NotificationLocale, p: { band?: string | null }): PushCopy {
  const band = levelName(p.band, locale);
  return locale === 'he'
    ? { title: '🎓 נקבעה לך רמה', body: `${band ? `${band}. ` : ''}הקצבים והיעד שלך מעודכנים. לחיצה פותחת את האקדמיה.` }
    : { title: '🎓 Your level is set', body: `${band ? `${band}. ` : ''}Your paces and goal are updated. Tap to open the academy.` };
}

export function planSavedCopy(locale: NotificationLocale, p: { days: number; failedWatch: boolean }): PushCopy {
  const he = p.days > 1 ? `${p.days} אימונים חדשים בתוכנית שלך` : 'אימון חדש בתוכנית שלך';
  const en = p.days > 1 ? `${p.days} new sessions in your plan` : 'A new session in your plan';
  return locale === 'he'
    ? { title: `📋 ${he}`, body: p.failedWatch ? 'לא הצלחנו לשים אותו בשעון, אבל הוא באפליקציה. לחיצה פותחת אותו.' : 'לחיצה פותחת אותו בלוח.' }
    : { title: `📋 ${en}`, body: p.failedWatch ? "It didn't reach your watch, but it's in the app. Tap to open it." : 'Tap to open it on your board.' };
}

export function paceUpdateCopy(locale: NotificationLocale, p: { faster: boolean | null }): PushCopy {
  return locale === 'he'
    ? { title: '⚡ הקצבים שלך עודכנו', body: `${p.faster === true ? 'הקצב שלך עלה. ' : p.faster === false ? 'הקצב שלך ירד. ' : ''}האימונים הבאים כבר בקצבים החדשים.` }
    : { title: '⚡ Your paces were updated', body: `${p.faster === true ? 'Your coach sped you up. ' : p.faster === false ? 'Your coach eased your paces. ' : ''}Your next sessions already use them.` };
}

export function missedWeekCopy(locale: NotificationLocale): PushCopy {
  return locale === 'he'
    ? { title: '📋 התוכנית שלך עודכנה', body: 'האימונים הבאים סודרו מחדש. לחיצה פותחת את הלוח.' }
    : { title: '📋 Your plan was updated', body: 'Your coach rearranged your next sessions. Tap to open your board.' };
}

export function removedCopy(locale: NotificationLocale): PushCopy {
  return locale === 'he'
    ? { title: '🎓 סיימת את האקדמיה', body: 'החשבון שלך במועדון נשאר כמו שהוא. לכל שאלה אפשר לפנות לצוות האימון.' }
    : { title: '🎓 Your academy membership ended', body: 'Your club account stays as it is. Ask your coach with any question.' };
}

// ── Recipients ──────────────────────────────────────────────────────────────

/** The trainee's coaches (all equal since 135), or the academy managers when they have none. */
export async function coachesOrManagers(supabase: Db, athleteId: string): Promise<string[]> {
  const { coachIdsOf } = await import('./trainee-coaches');
  let ids = (await coachIdsOf(supabase as never, athleteId).catch(() => [] as string[])).filter((id) => id !== athleteId);
  if (!ids.length) {
    const { academyManagerIds } = await import('@/lib/notifications/staff');
    ids = (await academyManagerIds()).filter((id) => id !== athleteId);
  }
  return [...new Set(ids)];
}

/** Whoever covers for one of their coaches today (`coach_cover`), and not among `told` already. Never throws. */
async function covering(supabase: Db, athleteId: string, told: string[]): Promise<CoverTo> {
  const { coverersOf } = await import('./coach-cover-server');
  return new Map([...await coverersOf(supabase as never, athleteId)].filter(([id]) => !told.includes(id)));
}
const byCover = (cover: CoverTo, id: string) => (cover.has(id) ? { coverTo: cover.get(id) } : {});

async function nameOf(supabase: Db, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  try {
    const { data } = await supabase.from('athletes').select('name').eq('id', id).maybeSingle();
    return (data as { name?: string } | null)?.name ?? null;
  } catch {
    return null;
  }
}

/** Everybody, or for an action sent again whoever has not been told of it. */
const toTell = async (kind: string, ids: string[], told?: Told) => (told?.again ? stillToTell(kind, told, ids) : ids);
const keyOf = (kind: string, told: Told | undefined, id: string) => (told ? keyed(kind, told.objectId, id) : {});

function quiet(p: Promise<unknown>, what: string): Promise<void> {
  return p.then(() => undefined, (err) => { console.error(`academy loop push (${what}) failed:`, errorCode(err)); });
}

// ── Sends: to the coaches ───────────────────────────────────────────────────

/** The stable tag of the "no band yet" push — one per trainee, so a resend replaces, never stacks. */
export const bandMissingTag = (athleteId: string) => `academy-band-missing-${athleteId}`;

/**
 * An academy trainee opened the app for the first time, signed in (/api/auth/me's
 * first_seen_at stamp — the one signal that means the app really opened for them, which
 * on the email's link is after installing). Fires once per trainee: only the request that
 * wins the `first_seen_at is null` update calls this.
 *
 * - Coaches, band set: "installed and signed in" (academyTraineeJoinedCopy), the card.
 * - Coaches, no band: the SAME one push, saying the band is missing and opening the
 *   "טופס התאמה" (`&setup=1`), where the coach sets it. Never a second push.
 * - No coach, band set: the managers hear "joined", as before.
 * - No coach, no band: the managers (notifyStaff + academy managers) are told to assign a
 *   coach. Nothing here picks a coach or a band, and nothing writes academy_band_id.
 *
 * The open task itself is not stored: the academy home derives "לשבץ דבוקה" from the
 * roster (lib/academy/band-task.ts), so a saved band closes it. Never throws.
 */
export function notifyTraineeJoined(supabase: Db, athleteId: string): Promise<void> {
  return quiet((async () => {
    const { data } = await supabase.from('athletes').select('name, is_academy, academy_band_id').eq('id', athleteId).maybeSingle();
    const row = data as { name?: string | null; is_academy?: boolean | null; academy_band_id?: string | null } | null;
    if (!row?.is_academy) return;
    const { academyTraineeJoinedCopy, academyTraineeJoinedNoBandCopy, academyBandNoCoachCopy } = await import('@/lib/notifications/copy');
    const name = (row.name || '').trim();
    // Only an explicit null is "no band": a read that did not return the column says nothing.
    const noBand = row.academy_band_id === null;
    const { coachIdsOf } = await import('./trainee-coaches');
    // Not read is not "no coach": the managers then hear that the trainee joined, not that somebody has to be assigned.
    let unread = false;
    const known = await coachIdsOf(supabase as never, athleteId, undefined, { orThrow: true })
      .catch(() => { unread = true; return coachIdsOf(supabase as never, athleteId).catch(() => [] as string[]); });
    const coaches = [...new Set(known.filter((id) => id !== athleteId))];
    const card = academyThreadUrl({ recipientIsStaff: true, traineeId: athleteId });

    if (coaches.length) {
      await Promise.all(coaches.map((coachId) => notifyAthlete({
        athleteId: coachId, kind: noBand ? LOOP_KINDS.bandMissing : LOOP_KINDS.traineeJoined, actorAthleteId: athleteId,
        url: noBand ? academySetupUrl(athleteId) : card,
        tag: noBand ? bandMissingTag(athleteId) : `academy-joined-${athleteId}`, category: 'coach',
        copy: (locale) => noBand ? academyTraineeJoinedNoBandCopy(locale, { name }) : academyTraineeJoinedCopy(locale, { name }),
      })));
      const cover = await covering(supabase, athleteId, coaches);
      await Promise.all([...cover.keys()].map((id) => notifyAthlete({
        athleteId: id, kind: LOOP_KINDS.traineeJoined, actorAthleteId: athleteId, ...byCover(cover, id),
        url: card, tag: `academy-joined-${athleteId}`, category: 'coach',
        copy: (locale) => coveringCopy(locale, academyTraineeJoinedCopy(locale, { name }).title),
      })));
      return;
    }

    const { academyManagerIds, notifyStaff } = await import('@/lib/notifications/staff');
    const managers = (await academyManagerIds()).filter((id) => id !== athleteId);
    if (noBand && !unread) {
      await notifyStaff({
        kind: LOOP_KINDS.bandMissingNoCoach, url: '/dashboard/academy?tab=coaches',
        tag: bandMissingTag(athleteId), category: 'management', actorAthleteId: athleteId,
        extraRecipientIds: managers,
        copy: (locale) => academyBandNoCoachCopy(locale, { name }),
      });
      return;
    }
    await Promise.all(managers.map((id) => notifyAthlete({
      athleteId: id, kind: LOOP_KINDS.traineeJoined, actorAthleteId: athleteId,
      url: card, tag: `academy-joined-${athleteId}`, category: 'coach',
      copy: (locale) => academyTraineeJoinedCopy(locale, { name }),
    })));
  })(), 'trainee joined');
}

// ── Sends: to the trainee ───────────────────────────────────────────────────

export function notifyTestInvited(supabase: Db, p: { athleteId: string; actorId: string | null; told?: Told }): Promise<void> {
  return quiet((async () => {
    if (!(await toTell(LOOP_KINDS.testInvite, [p.athleteId], p.told)).length) return;
    const coach = await nameOf(supabase, p.actorId);
    await notifyAthlete({ ...testInviteMessage({ ...p, coach }), ...keyOf(LOOP_KINDS.testInvite, p.told, p.athleteId) });
  })(), 'test invite');
}

const testInviteMessage = (p: { athleteId: string; actorId: string | null; coach: string | null }): NotifyAthleteOptions => ({
  athleteId: p.athleteId, kind: LOOP_KINDS.testInvite, actorAthleteId: p.actorId,
  url: academyTestUrl({ recipientIsStaff: false }), tag: `academy-test-${p.athleteId}`, category: 'coach',
  copy: (l) => testInviteCopy(l, { coach: p.coach }),
});

/** Item 142: a round of invitations, while the switch is on: the invitations are open, and the messages wait together for the owner's yes. */
export async function holdTestInvites(supabase: Db, p: { athleteIds: string[]; actorId: string | null }): Promise<Awaited<ReturnType<typeof holdMany>>> {
  const coach = await nameOf(supabase, p.actorId), by = new Date().toISOString();
  return holdMany(p.athleteIds.map((athleteId): NotifyAthleteOptions => ({ ...testInviteMessage({ athleteId, actorId: p.actorId, coach }), still: { of: 'test_invite', by } })), {
    key: `academy-test-round:${p.actorId ?? ''}`,
    askAs: {
      kind: LOOP_KINDS.testInvite,
      copy: (l) => (l === 'he'
        ? { title: '🎯 הזמנה לטסט למתאמני האקדמיה', body: 'ההזמנות כבר פתוחות באפליקציה. ההודעה אומרת שיש הזמנה לטסט, ולחיצה עליה פותחת את בחירת המועד.' }
        : { title: '🎯 A test invitation for academy trainees', body: 'The invitations are already open in the app. The message says that there is an invitation to a test, and a tap opens the choice of a time.' }),
    },
  });
}

export function notifyTestApproved(p: { athleteId: string; actorId: string | null; prices: boolean; told?: Told }): Promise<void> {
  return quiet((async () => {
    if (!(await toTell(LOOP_KINDS.testApproved, [p.athleteId], p.told)).length) return;
    await notifyAthlete({
      athleteId: p.athleteId, kind: LOOP_KINDS.testApproved, actorAthleteId: p.actorId, ...keyOf(LOOP_KINDS.testApproved, p.told, p.athleteId),
      url: academyTestUrl({ recipientIsStaff: false }), tag: `academy-test-${p.athleteId}`, category: 'coach',
      copy: (l) => testApprovedCopy(l, { prices: p.prices }),
    });
  })(), 'test approved');
}

export function notifyTestRejected(p: { athleteId: string; actorId: string | null }): Promise<void> {
  return quiet(notifyAthlete({
    athleteId: p.athleteId, kind: LOOP_KINDS.testRejected, actorAthleteId: p.actorId,
    url: academyTestUrl({ recipientIsStaff: false }), tag: `academy-test-${p.athleteId}`, category: 'coach',
    copy: (l) => testRejectedCopy(l),
  }), 'test rejected');
}

/** The other way round of `academy_goal_set`: the coach or the manager changed it, the trainee hears. */
export function notifyGoalChanged(p: { athleteId: string; actorId: string | null; race: string | null; detail: (locale: NotificationLocale) => string }): Promise<void> {
  return quiet(notifyAthlete({
    athleteId: p.athleteId, kind: LOOP_KINDS.goalChanged, actorAthleteId: p.actorId,
    url: '/dashboard', tag: `academy-goal-${p.athleteId}`, category: 'coach',
    copy: (l) => goalChangedCopy(l, { race: p.race, detail: p.detail(l) }),
  }), 'goal changed');
}

export function notifyTestAnalysis(supabase: Db, p: { athleteId: string; actorId: string | null; told?: Told }): Promise<void> {
  return quiet((async () => {
    if (!(await toTell(LOOP_KINDS.testAnalysis, [p.athleteId], p.told)).length) return;
    const coach = await nameOf(supabase, p.actorId);
    await notifyAthlete({
      athleteId: p.athleteId, kind: LOOP_KINDS.testAnalysis, actorAthleteId: p.actorId, ...keyOf(LOOP_KINDS.testAnalysis, p.told, p.athleteId),
      url: academyThreadUrl({ recipientIsStaff: false, traineeId: p.athleteId }), tag: `academy-thread-${p.athleteId}`, category: 'coach',
      copy: (l) => testAnalysisCopy(l, { coach }),
    });
  })(), 'test analysis');
}

export const bandSetMessage = (p: { athleteId: string; actorId: string | null; band?: string | null }): NotifyAthleteOptions => ({
  athleteId: p.athleteId, kind: LOOP_KINDS.bandSet, actorAthleteId: p.actorId,
  url: academyBoardUrl(), tag: `academy-band-${p.athleteId}`, category: 'coach',
  copy: (l) => bandSetCopy(l, { band: p.band ?? null }),
});
export function notifyBandSet(p: Parameters<typeof bandSetMessage>[0]): Promise<void> {
  return quiet(notifyAthlete(bandSetMessage(p)), 'band set');
}

/** Item 142: one workout to many trainees waits for an approval, and each has words of their own. What the owner is asked with: who, which day, and nobody's workout. */
export const academyDayAsk = (date: string): NonNullable<NotifyAthleteOptions['askAs']> => {
  const [, m, d] = date.split('-').map(Number);
  return {
    kind: LOOP_KINDS.planSaved,
    copy: (l) => (l === 'he'
      ? { title: '🎓 אימון למתאמני האקדמיה', body: `לתאריך ${d}.${m}. לכל אחד הודעה משלו: האימון בשעון, או בתוכנית.` }
      : { title: '🎓 A workout for academy trainees', body: `For ${d}.${m}. Each gets a message of their own: the workout is on the watch, or in the plan.` }),
  };
};

/** The same for a week copied to many trainees. `weeks`: their first days. */
export const academyWeekAsk = (weeks: string[]): NonNullable<NotifyAthleteOptions['askAs']> => {
  const days = weeks.map((w) => w.split('-').map(Number)).map(([, m, d]) => `${d}.${m}`).join(', ');
  return {
    kind: LOOP_KINDS.planSaved,
    copy: (l) => (l === 'he'
      ? { title: '🎓 תוכנית שבועית למתאמני האקדמיה', body: `שבועות שמתחילים בתאריכים: ${days}. לכל אחד הודעה משלו: האימונים בשעון, או בתוכנית.` }
      : { title: '🎓 A weekly plan for academy trainees', body: `Weeks from ${days}. Each gets a message of their own: the workouts are on the watch, or in the plan.` }),
  };
};

interface PlanSaved { athleteId: string; actorId: string | null; date: string | null; days: number; failedWatch: boolean;
  /** The plan weeks saved, for a save that names no day. */ weeks?: string[] }
/** The message of notifyPlanSaved. */
export const planSavedMessage = (p: PlanSaved): NotifyAthleteOptions => ({
  athleteId: p.athleteId, kind: LOOP_KINDS.planSaved, actorAthleteId: p.actorId,
  url: academyBoardUrl({ open: p.date }), tag: `academy-plan-${p.athleteId}`, category: 'program',
  copy: (l) => planSavedCopy(l, { days: Math.max(1, p.days), failedWatch: p.failedWatch }),
});

/**
 * A plan reached the trainee's APP but no watch told them: no Garmin at all, or a Garmin
 * push that failed (a successful one sends `plan_pushed` from push-week). `date` = the
 * first day sent, which the board opens on.
 */
export function notifyPlanSaved(p: PlanSaved): Promise<void> {
  return quiet((async () => {
    const weeks = p.weeks ?? (p.date ? [planWeekStartOf(p.date)] : []);
    const may = await Promise.all(weeks.map((w) => mayTellOf(createServerClient(), w, p.athleteId, 'day-plan', { today: israelToday(), news: p.failedWatch, plan: 'own' })));
    if (!may.length || may.some(Boolean)) await notifyAthlete(planSavedMessage(p));
  })(), 'plan saved');
}

export function notifyPaceUpdate(p: { athleteId: string; actorId: string | null; faster: boolean | null }): Promise<void> {
  return quiet(notifyAthlete({
    athleteId: p.athleteId, kind: LOOP_KINDS.paceUpdate, actorAthleteId: p.actorId,
    url: academyBoardUrl(), tag: `academy-pace-${p.athleteId}`, category: 'coach',
    copy: (l) => paceUpdateCopy(l, { faster: p.faster }),
  }), 'pace update');
}

export function notifyMissedWeek(p: { athleteId: string; actorId: string | null; date: string | null }): Promise<void> {
  return quiet(notifyAthlete({
    athleteId: p.athleteId, kind: LOOP_KINDS.missedWeek, actorAthleteId: p.actorId,
    url: academyBoardUrl({ open: p.date }), tag: `academy-plan-${p.athleteId}`, category: 'program',
    copy: (l) => missedWeekCopy(l),
  }), 'missed week');
}

export const removedMessage = (p: { athleteId: string; actorId: string | null }): NotifyAthleteOptions => ({
  athleteId: p.athleteId, kind: LOOP_KINDS.removed, actorAthleteId: p.actorId,
  url: '/dashboard', tag: 'academy-coach', category: 'coach',
  copy: (l) => removedCopy(l),
});
export function notifyRemoved(p: Parameters<typeof removedMessage>[0]): Promise<void> {
  return quiet(notifyAthlete(removedMessage(p)), 'removed');
}

// ── Sends: to the coaches ───────────────────────────────────────────────────

export function notifyTestConfirmed(supabase: Db, p: { athleteId: string; slot?: string | null; told?: Told }): Promise<void> {
  return quiet((async () => {
    const [all, trainee] = await Promise.all([coachesOrManagers(supabase, p.athleteId), nameOf(supabase, p.athleteId)]);
    const cover = await covering(supabase, p.athleteId, all);
    const to = await toTell(LOOP_KINDS.testConfirmed, [...all, ...cover.keys()], p.told);
    await Promise.all(to.map((id) => notifyAthlete({
      athleteId: id, kind: LOOP_KINDS.testConfirmed, actorAthleteId: p.athleteId, ...byCover(cover, id), ...keyOf(LOOP_KINDS.testConfirmed, p.told, id),
      url: cover.has(id) ? academyThreadUrl({ recipientIsStaff: true, traineeId: p.athleteId }) : academyTestUrl({ recipientIsStaff: true, traineeId: p.athleteId }), tag: `academy-test-${p.athleteId}`, category: 'coach',
      copy: (l) => (cover.has(id) ? coveringCopy(l, testConfirmedCopy(l, { trainee, slot: p.slot ?? null }).title, p.slot) : testConfirmedCopy(l, { trainee, slot: p.slot ?? null })),
    }).catch(swallow('academy.loop-notify'))));
  })(), 'test confirmed');
}

/** The trainee answered "none of these times work" — until now nobody heard it (academy E2E). */
export function notifyTestOtherTime(supabase: Db, p: { athleteId: string; note?: string | null; told?: Told }): Promise<void> {
  return quiet((async () => {
    const [all, trainee] = await Promise.all([coachesOrManagers(supabase, p.athleteId), nameOf(supabase, p.athleteId)]);
    const cover = await covering(supabase, p.athleteId, all);
    const to = await toTell(LOOP_KINDS.testOtherTime, [...all, ...cover.keys()], p.told);
    await Promise.all(to.map((id) => notifyAthlete({
      athleteId: id, kind: LOOP_KINDS.testOtherTime, actorAthleteId: p.athleteId, ...byCover(cover, id), ...keyOf(LOOP_KINDS.testOtherTime, p.told, id),
      url: cover.has(id) ? academyThreadUrl({ recipientIsStaff: true, traineeId: p.athleteId }) : academyTestUrl({ recipientIsStaff: true, traineeId: p.athleteId }), tag: `academy-test-${p.athleteId}`, category: 'coach',
      copy: (l) => (cover.has(id) ? coveringCopy(l, testOtherTimeCopy(l, { trainee, note: p.note ?? null }).title, p.note?.trim().slice(0, 120)) : testOtherTimeCopy(l, { trainee, note: p.note ?? null })),
    }).catch(swallow('academy.loop-notify'))));
  })(), 'test other time');
}

export function notifyTestSubmitted(supabase: Db, p: { athleteId: string; told?: Told }): Promise<void> {
  return quiet((async () => {
    const [all, trainee] = await Promise.all([coachesOrManagers(supabase, p.athleteId), nameOf(supabase, p.athleteId)]);
    const cover = await covering(supabase, p.athleteId, all);
    const to = await toTell(LOOP_KINDS.testSubmitted, [...all, ...cover.keys()], p.told);
    await Promise.all(to.map((id) => notifyAthlete({
      athleteId: id, kind: LOOP_KINDS.testSubmitted, actorAthleteId: p.athleteId, ...byCover(cover, id), ...keyOf(LOOP_KINDS.testSubmitted, p.told, id),
      url: cover.has(id) ? academyThreadUrl({ recipientIsStaff: true, traineeId: p.athleteId }) : academyTestUrl({ recipientIsStaff: true, traineeId: p.athleteId }), tag: `academy-test-${p.athleteId}`, category: 'coach',
      copy: (l) => (cover.has(id) ? coveringCopy(l, testSubmittedCopy(l, { trainee }).title) : testSubmittedCopy(l, { trainee })),
    }).catch(swallow('academy.loop-notify'))));
  })(), 'test submitted');
}

/** The time a trainee typed after their goal race (R23-01), to their own coaches only: no coach, nobody is told. */
export function notifyGoalResult(supabase: Db, p: { athleteId: string; race: string | null; time: string }): Promise<void> {
  return quiet((async () => {
    const { coachIdsOf } = await import('./trainee-coaches');
    const [coaches, trainee] = await Promise.all([coachIdsOf(supabase as never, p.athleteId), nameOf(supabase, p.athleteId)]);
    const own = [...new Set(coaches)].filter((id) => id && id !== p.athleteId);
    const cover = await covering(supabase, p.athleteId, own);
    const to = [...own, ...cover.keys()];
    if (!to.length) return;
    // The caller has asked about the trainee (changeMessagesOn); a coach's own link to somebody under 21 is no reason to write to them.
    const young = await (await import('./u21')).u21Among(supabase as never, to);
    await Promise.all(to.filter((id) => !young.has(id)).map((id) => notifyAthlete({
      athleteId: id, kind: LOOP_KINDS.goalResult, actorAthleteId: p.athleteId, ...byCover(cover, id),
      url: cover.has(id) ? academyThreadUrl({ recipientIsStaff: true, traineeId: p.athleteId }) : academyTraineeUrl(p.athleteId), tag: `academy-goal-result-${p.athleteId}`, category: 'coach',
      copy: (l) => asCoverer(l, cover.has(id), goalResultCopy(l, { trainee, race: p.race, time: p.time })),
    }).catch(swallow('academy.loop-notify'))));
  })(), 'goal result');
}
