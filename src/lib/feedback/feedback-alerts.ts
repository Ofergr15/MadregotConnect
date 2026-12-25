import type { SupabaseClient } from '@supabase/supabase-js';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { academyThreadUrl } from '@/lib/academy/deep-links';
import { neutralPainWords } from '@/lib/feedback/pain-relations';
import { staffWhoMaySeePain } from '@/lib/feedback/pain-server';
import { painAlertTold, releasePainAlert, restObjectId, settlePainAlert, type PainAlertClaim, type PainTo } from '@/lib/feedback/pain-alert-ledger';
import { feedbackReason, nameOr, type FeedbackAlertReason } from '@/lib/notifications/catalog';
import { feedbackAlertCopy, neutralReportCopy } from '@/lib/notifications/copy';
import { dedupKey } from '@/lib/notifications/dedup';
import { feedbackRecipients } from '@/lib/notifications/feedback-recipients';
import { notifyStaff } from '@/lib/notifications/staff';
import { notifyAthlete } from '@/lib/push';

type Db = SupabaseClient;

/** The super user's athlete row — the club's head coach (lib/constants SUPER_USER_EMAIL). */
async function headCoachIds(supabase: Db, onFailedRead?: () => void): Promise<string[]> {
  const { data, error } = await supabase.from('athletes').select('id').eq('email', SUPER_USER_EMAIL).maybeSingle();
  if (error) onFailedRead?.();
  return data?.id ? [String(data.id)] : [];
}

/**
 * Where a feedback_alert opens: the list, with `?feedback=<id>` so it opens on that runner's answer. The id alone:
 * who may read it, and their pain, is decided when it is read. No run, or a read that failed: the list, as before.
 */
async function feedbackListUrl(supabase: Db, athleteId: string, garminActivityId: number | null): Promise<string> {
  const list = '/dashboard/workout-feedback';
  if (garminActivityId == null) return list;
  try {
    const { data } = await supabase.from('workout_feedback').select('id')
      .eq('athlete_id', athleteId).eq('garmin_activity_id', garminActivityId).maybeSingle();
    const id = (data as { id?: string } | null)?.id;
    return id ? `${list}?feedback=${encodeURIComponent(id)}` : list;
  } catch { return list; }
}

/**
 * The staff alert for one saved answer: pain, a very hard run, or a request for an answer. One place for the save
 * (POST /api/workout-feedback) and for the tick that finishes an open pain alert (pain-alert-job.ts), so both reach
 * the same people with the same words. `claim`: the alert this caller took; it is settled or given back here.
 * With a claim, whoever already has this alert is skipped, and `missed` says that somebody may not have it.
 */
export async function sendFeedbackAlerts(supabase: Db, a: {
  athleteId: string; garminActivityId: number | null; painNew: boolean; hardNew: boolean; askNew: boolean; claim: PainAlertClaim | null;
}): Promise<{ painTo: PainTo; missed: boolean }> {
  const { athleteId, garminActivityId, painNew, hardNew, askNew, claim } = a;
  // Who a pain report reaches: the trainee's own coaches, or — a trainee with no coach —
  // the academy's managers. Said back to the screen, never a silent { success: true }.
  let painTo: PainTo = null;
  // Somebody may not have heard (a read or a write failed on the way).
  let missed = false;
  try {
    // Same row already loaded for the alert's name — widen to avatar_url too
    // (no new join/table) so the coach's push shows the flagging athlete's
    // own photo, the same "who is this about" treatment as the coach-reply push.
    const { data: athlete } = await supabase
      .from('athletes')
      .select('name, avatar_url')
      .eq('id', athleteId)
      .maybeSingle();
    const rowName = athlete?.name;
    // The trigger that FIRED this alert, not the current answers: a pain reported on an
    // earlier save is still `pain: true`, and named every later hard/ask alert "pain".
    // Pain first when one save brings two.
    const reason: FeedbackAlertReason = painNew ? 'pain' : hardNew ? 'hard' : 'ask';
    // Was a hand-rolled fan-out over APPROVER_EMAILS that sent a push and
    // persisted NOTHING — so a coach whose phone was off never found out an
    // athlete had reported pain, and the club's own admin (synthetic Strava
    // address, on no email allowlist) was never told at all. notifyStaff
    // resolves by flag and role too, and writes the inbox row.
    const heads = await headCoachIds(supabase, () => { missed = true; });
    // The two lists keep their own keys: a person on both hears it from both, as before.
    const staffKey = claim?.objectId ?? null;
    const coachKey = claim ? `${claim.objectId}:coach` : null;
    // Its own key: having heard "very hard" must not keep the pain from somebody.
    // Without a pain it is what a pain taken back had told already: nobody hears that a second time, on either list.
    const restKey = claim && garminActivityId != null && (claim.rest.length || !painNew) ? restObjectId(athleteId, garminActivityId, claim) : null;
    const told = staffKey && coachKey ? await painAlertTold(supabase, [staffKey, coachKey, ...(restKey ? [restKey] : [])]) : new Set<string>();
    const saidBefore = (id: string) => !painNew && heard(restKey, id);
    const heard = (object: string | null, id: string) => told.has(dedupKey('feedback_alert', object, id) ?? '');
    const listUrl = await feedbackListUrl(supabase, athleteId, garminActivityId);
    const tellStaff = (why: FeedbackAlertReason, narrow?: (ids: string[]) => Promise<string[]>, objectId?: string | null, neutral = false) => notifyStaff({
      kind: 'feedback_alert',
      // The workout-feedback triage list, not /dashboard/review (the bug-report form) —
      // launch N22. It names the feedback by its id only; the text says nothing more.
      url: listUrl,
      tag: `feedback-alert-${athleteId}`,
      category: 'management',
      actorAthleteId: athleteId,
      ...(neutral ? { hideActor: true } : {}),
      icon: neutral ? undefined : athlete?.avatar_url?.trim() || undefined,
      copy: (locale) => neutral ? neutralReportCopy(locale)
        : feedbackAlertCopy(locale, { athleteName: nameOr(locale, rowName, 'fallback.clubMember'), reason: feedbackReason(locale, why) }),
      // The club's head coach is a `runner` by role, so the role routing never reached
      // him: all 16 alerts of 09-07..10-19 went to the club account alone (Ofer, 10-19).
      extraRecipientIds: heads,
      ...(narrow ? { narrow } : {}),
      ...(objectId ? { objectId } : {}),
    });
    // "Pain", with a name on it, only to those of them who may see this runner's pain. The
    // others still hear the rest of the same save: a very hard run, or a request for an answer.
    if (painNew) {
      const mayHear = (ids: string[]) => staffWhoMaySeePain(supabase, ids, athleteId, () => { missed = true; });
      // Who reads this pain by relation only hears that there is a report: no name and no "pain" on a lock screen (pain-relations.ts).
      let neutral = new Set<string>();
      const staff = await tellStaff('pain', async (ids) => {
        const hearing = (await mayHear(ids)).filter((id) => !heard(staffKey, id));
        neutral = await neutralPainWords(supabase, hearing, athleteId);
        return hearing.filter((id) => !neutral.has(id));
      }, staffKey);
      if (staff?.failed) missed = true;
      if (neutral.size) {
        const quiet = await tellStaff('pain', async (ids) => ids.filter((id) => neutral.has(id)), staffKey, true);
        if (quiet?.failed) missed = true;
      }
      if (hardNew || askNew) {
        const others = await tellStaff(hardNew ? 'hard' : 'ask', async (ids) => {
          const hearing = new Set(await mayHear(ids));
          return ids.filter((id) => !hearing.has(id) && !heard(restKey, id));
        }, restKey);
        if (restKey && others?.failed) missed = true;
      }
    } else if (claim) {
      const staff = await tellStaff(reason, async (ids) => ids.filter((id) => !heard(staffKey, id) && !saidBefore(id)), staffKey);
      if (staff?.failed) missed = true;
    } else await tellStaff(reason);
    // The runner's own coach hears it too — every flag, not only pain (2026-10-19):
    // the routed list above reached the operator account alone, so the club's coach
    // never saw a single alert or reply request. An academy trainee's coaches and the
    // managers; a club runner's club coaches (lib/notifications/feedback-recipients.ts).
    // Best-effort: a lookup that fails costs only this — but an alert with a claim then stays owed (`missed`).
    try {
      const to = await feedbackRecipients(supabase, athleteId);
      if (painNew) painTo = to.to;
      if (to.incomplete) missed = true;
      const telling = to.ids.filter((id) => !heard(coachKey, id) && !saidBefore(id));
      const neutral = painNew ? await neutralPainWords(supabase, telling, athleteId) : new Set<string>();
      const results = await Promise.all(telling.map(coachId => notifyAthlete({
        athleteId: coachId,
        kind: 'feedback_alert',
        url: to.academy ? academyThreadUrl({ recipientIsStaff: true, traineeId: athleteId }) : listUrl,
        tag: `feedback-alert-${athleteId}`,
        category: 'coach',
        actorAthleteId: athleteId,
        ...(neutral.has(coachId) ? { hideActor: true } : {}),
        icon: neutral.has(coachId) ? undefined : athlete?.avatar_url?.trim() || undefined,
        ...(coachKey ? { objectId: coachKey, dedupKey: dedupKey('feedback_alert', coachKey, coachId) } : {}),
        copy: (locale) => neutral.has(coachId) ? neutralReportCopy(locale)
          : feedbackAlertCopy(locale, { athleteName: nameOr(locale, rowName, 'fallback.clubMember'), reason: feedbackReason(locale, reason) }),
      }).catch(() => ({ lost: true }))));
      if (results.some((r) => r?.lost)) missed = true;
    } catch { missed = true; /* best-effort */ }
    if (claim) await (missed ? releasePainAlert(supabase, claim) : settlePainAlert(supabase, claim, painTo));
  } catch (err) {
    if (claim) await releasePainAlert(supabase, claim);
    throw err;
  }
  return { painTo, missed };
}
