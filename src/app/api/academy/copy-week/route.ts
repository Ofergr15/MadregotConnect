import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { requireTraineeAccess, visibleTraineeIds } from '@/lib/academy/pairing-server';
import { allAcademyTraineeIds, clubVersionOf, loadSeniorSeed, loadTrainees, loadTraineeWeeks } from '@/lib/academy/book-server';
import {
  PROGRESSIONS, activeAdjust, adjustInWeek, copyWeek, targetWeeks, type Progression,
} from '@/lib/academy/coach-tools';
import {
  daysFrom, loadDecisions, loadTestBasis, recordDecision, weekAlreadyThere, weekCounts, writeWeek, type WeekWriteResult,
} from '@/lib/academy/coach-tools-server';
import { academyWeekAsk, notifyPlanSaved, planSavedMessage } from '@/lib/academy/loop-notify';
import { watchMessageHeld } from '@/lib/notifications/send-approval';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { askForMany, type Handed } from '@/lib/watch/group-message';
import { alertAcademyWatchFailed } from '@/lib/academy/watch-failed-alert';
import type { CopyWeekResponse } from '@/lib/academy/coach-tools-payload';
import { markBandPriced, resolveThreshold, type PaceBasis } from '@/lib/academy/day-send';
import { isCalendarDate } from '@/lib/calendar-date';
import { apiError } from '@/lib/api-error';
import { PACE_GROUPS_UNCLEAR_ANSWER, PaceGroupsUnclearError } from '@/lib/plans/pace-group';
import { noClubWeekIds } from '@/lib/plans/scope-server';
import { publishedClubWeek } from '@/lib/plans/published-week';
import { clubWeekOffered } from '@/lib/academy/club-week-copy';
import { partsFreed } from '@/lib/plan-builder/server';
import { changedDays, weekVersionOf } from '@/lib/plan-builder/week-version';
import type { ParsedWorkout } from '@/lib/ai/types';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
// Up to 4 weeks × a handful of trainees, each week a Garmin round trip.
export const maxDuration = 300;
/**
 * No week is begun after this long. The app waits 60 seconds for the answer: past that the coach is told nothing, while
 * the copy goes on or is cut. Stopping first, every week has a row that says whether it was copied, the trainees who got
 * one are told, and sending the same copy again goes on from there (weekAlreadyThere).
 */
const STOP_AFTER_MS = 40_000;
/** Trainees at once; each one's weeks one after the other, to one watch. */
const AT_ONCE = 3;

/** One copy writes the weeks of at most this many trainees; the rest are named in the answer as not saved. */
const MOST_PER_COPY = 30;
/** More than this is no list of trainees: refused before anybody is looked up. */
const MOST_ASKED = 300;

/** What a copy may write into a week, or why it may not. */
type Target = { week: ParsedWorkout[]; /** The week it was built from; absent = the copy asked for no check and replaces all of it. */ from?: ParsedWorkout[]; /** They have a week of their own; one that was taken back is none (B-04). */ hadWeek?: boolean } | { stop: 'no-days-left' } | { changed: number[]; weekVersion: string };

/**
 * The target week as it will be stored. In the week that is running, the days before today stay exactly what the trainee
 * had (R3-17): a run they already did is not graded against a workout nobody gave them, and a day that was free does not
 * become a missed one. With no row of their own that was the club's week for a club member (`club`, when the caller has
 * read it), and nothing for whoever follows none.
 *
 * `seen`, the `weekVersion` the coach's screen had: a day the copy replaces that holds something else by now stops this
 * week (`changed`), also where the copy has nothing for it. Without it nothing is compared, as before.
 *
 * A copied workout takes no part number that this trainee's week already used for another one (lib/plan-builder/copied-parts).
 *
 * Throws when what they have cannot be read: saving without it would erase those days, or call them unchanged.
 */
async function targetWeek(
  supabase: ReturnType<typeof createServerClient>,
  target: { athleteId: string; weekStart: string; thresholdSec: number | null; open: Set<number>; club?: ParsedWorkout[]; seen?: string },
  fresh: ParsedWorkout[],
): Promise<Target> {
  const { athleteId, weekStart, thresholdSec, open, seen } = target;
  const free = async (workouts: ParsedWorkout[]) => (await partsFreed(supabase, weekStart, { workouts }, athleteId))?.workouts ?? workouts;
  if (open.size === 7 && seen === undefined) return { week: await free(fresh) };
  const ahead = fresh.filter(w => open.has(w.dayOfWeek));
  if (!ahead.length) return { stop: 'no-days-left' };
  const own = (await loadTraineeWeeks(supabase, [athleteId], weekStart, { orThrow: true, skipTakenBack: true }))[athleteId];
  const hadWeek = !!own?.planId;
  if (seen !== undefined) {
    const now = own?.workouts ?? [];
    const changed = changedDays(seen, now, ahead, open);
    if (changed.length) return { changed, weekVersion: weekVersionOf(now) };
  }
  if (open.size === 7) return { week: await free(fresh), from: own?.workouts ?? [], hadWeek };
  const had = own?.planId
    ? own.workouts
    : (await noClubWeekIds(supabase, [athleteId])).has(athleteId)
      ? []
      : target.club ?? await loadSeniorSeed(supabase, athleteId, weekStart, thresholdSec, { orThrow: true, clearPacks: true });
  const passed = had.filter(w => !open.has(w.dayOfWeek));
  return { week: [...passed, ...await free(ahead)].sort((a, b) => a.dayOfWeek - b.dayOfWeek), from: own?.planId ? own.workouts : passed, hadWeek };
}

/** One week's answer. `days`: dates (what the watch still has), or with `week_changed` the days somebody else changed, 0 = Sunday. */
type WeekAnswer = Omit<WeekWriteResult, 'code' | 'days'> & { code?: string; days?: number[] | string[] };
/** A week that was not written: nothing stored, nothing sent. */
const notWritten = (athleteId: string, weekStart: string, detail: string): WeekAnswer => ({ athleteId, weekStart, status: 'failed', stage: 'save', detail });
/** The same, because somebody else changed `days` (0 = Sunday) since the coach's screen read the week. */
const WEEK_CHANGED = { code: 'week_changed', detail: 'The week changed since it was read' } as const;
const weekChanged = (athleteId: string, weekStart: string, days: number[]) => ({ ...notWritten(athleteId, weekStart, WEEK_CHANGED.detail), code: WEEK_CHANGED.code, days });

/** `weekVersions` as the GET gave them: { [trainee]: { [week]: version } }. */
const isVersions = (v: unknown): v is Record<string, Record<string, string>> => {
  const isMap = (m: unknown): m is Record<string, unknown> => !!m && typeof m === 'object' && !Array.isArray(m);
  return isMap(v) && Object.values(v).every(per => isMap(per) && Object.values(per).every(x => typeof x === 'string'));
};
const whyNotRead = (error: unknown) => (error instanceof PaceGroupsUnclearError ? 'pace-groups-unclear' : 'read-failed');

/**
 * Copying a week (mockup phones 4 and 5): "מהשבוע של מתאמן: להעתיק".
 *
 *   GET  /api/academy/copy-week?athleteId=<source>&weekStart=YYYY-MM-DD
 *        → the source week (as stored, with the source's threshold), the trainees it may go
 *          to (the caller's own, the source included) with their thresholds, pace updates
 *          and how many workouts each already has in the next four weeks. The phone builds
 *          the preview from these with the same pure `copyWeek` this route uses to write.
 *          `candidates[].weekVersions`: which week each of those four is ('' = none), to send back with the copy.
 *          `keepsPassedDays: true`: a copy into the week that is running writes nothing on its passed days.
 *
 *   POST /api/academy/copy-week
 *        { sourceAthleteId, sourceWeek, weeks: 1-4, recipients: [ids], mode, send, weekVersions? }
 *        → each recipient's own copy (their threshold — or their band's own pace, marked —
 *          and their pace update; neither = no paces), REPLACING the target weeks (from today on in the week that
 *          is running: its passed days stay), saved, and sent to the watch when `send`. A week with no day left to
 *          copy into is in `results` as failed, detail `no-days-left`.
 *
 * `weekVersions` { [trainee]: { [week]: version } }, as GET gave them: a week with a day that somebody changed since (of
 * those the copy replaces) is not written. Its row is failed, `code: 'week_changed'`, `days`; the others go on. 409 with
 * the rows when that was all of them. A trainee or a week that is not in it, or no `weekVersions`: not checked, as before.
 *
 * One copy takes at most 30 recipients. Whoever is past that is in `results` as failed, reason `too-many`: nothing was
 * saved or sent for them, and the same request with them alone copies it. Whoever is not an active trainee is there the
 * same way, reason `not-active`.
 *
 * While `send_approval_gate` is on, a copy to more than one trainee (or with `partOfMany: true`, a part of one) tells nobody by itself:
 * the weeks are saved and on the watches at once, and the messages wait for the owner's yes, all of them as one question. On a row:
 * `messageWaits: true` = this trainee's waits, `messageLost: true` = it could not be put to the owner and is not sent. GET says
 * `messageApproval`: 'needed', or 'unread' when the switch was not read; not there = the switch is off. As in day-plan.
 *
 * WHO: the manager, or the coach of the source AND of every recipient — checked per
 * trainee before anything is written.
 * A week there was no time for is a row too: `failed`, `stage: 'save'`, `detail: 'no-time-left'`. A week that is already
 * exactly this copy is answered as it stands, and is neither written nor sent again.
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const athleteId = (url.searchParams.get('athleteId') || '').trim();
    const asked = url.searchParams.get('weekStart') || '';
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });
    const { denied, caller } = await requireTraineeAccess(request, athleteId);
    if (denied) return denied;

    const supabase = createServerClient();
    const today = israelToday();
    const sourceWeek = planWeekStartOf(isCalendarDate(asked) ? asked : today);
    const weeks = targetWeeks(sourceWeek, 4);
    const visible = await visibleTraineeIds(caller, undefined, { orThrow: true });
    const roster = visible === null ? await allAcademyTraineeIds(supabase) : [...visible];
    const ids = [...new Set([athleteId, ...roster])];

    // What was not read is an error: a full week would look empty, and its version would say so to the copy.
    const versions: Record<string, Record<string, string>> = {};
    const [trainees, basis, decisions, counts, source] = await Promise.all([
      loadTrainees(supabase, ids, { orThrow: true }),
      loadTestBasis(supabase, ids, { orThrow: true }),
      loadDecisions(supabase, ids, { orThrow: true }),
      weekCounts(supabase, ids, weeks, versions),
      loadTraineeWeeks(supabase, [athleteId], sourceWeek, { orThrow: true }),
    ]);
    const me = trainees.find(t => t.id === athleteId);
    // The test, else the band's own pace (day-send.ts) — the same rule day-plan prices by.
    const priced = (t: { id: string; bandThresholdSec: number | null } | undefined, id: string) =>
      resolveThreshold(basis[id]?.thresholdSec, t?.bandThresholdSec, basis[id]?.source);
    const candidates = trainees
      .filter(t => t.id === athleteId || (t.isAcademy && t.active))
      .map(t => ({
        id: t.id,
        name: t.name,
        thresholdSec: priced(t, t.id).sec,
        paceBasis: priced(t, t.id).basis,
        adjust: activeAdjust(decisions.rows.filter(d => d.athleteId === t.id), basis[t.id]?.testDate ?? null).adjust,
        // What the copy writes in each of these weeks: an update counts from its own week.
        weekAdjusts: Object.fromEntries(weeks.map(w => [w, adjustInWeek(decisions.rows.filter(d => d.athleteId === t.id), basis[t.id]?.testDate ?? null, w)])),
        existing: counts[t.id] ?? {},
        weekVersions: versions[t.id],
        hasGarmin: t.hasGarmin,
      }))
      // The source first (the mockup lists them first), then by name.
      .sort((a, b) => (a.id === athleteId ? -1 : b.id === athleteId ? 1 : a.name.localeCompare(b.name)));

    const body: CopyWeekResponse = {
      source: {
        id: athleteId,
        name: me?.name ?? '',
        weekStart: sourceWeek,
        thresholdSec: priced(me, athleteId).sec,
        workouts: source[athleteId]?.workouts ?? [],
      },
      candidates,
      weeks,
      today,
      // The app offers "last week into this week" only where this is said. It must stay true of POST (targetWeek).
      keepsPassedDays: true,
      ...(await messageApproval(false)),
    };
    return NextResponse.json(body);
  } catch (error) {
    console.error('copy-week GET error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the week' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const startedAt = Date.now();
  /** Item 142: puts what the trainees would have been told to the owner, also when the copy breaks in the middle (as in day-plan). */
  let ask: (() => Promise<{ waits: Set<string>; lost: Set<string> }>) | null = null;
  try {
    const body = await request.json().catch(() => ({}));
    if (body?.fromClub === true) return await copyClubWeek(request, body);
    const sourceId = typeof body?.sourceAthleteId === 'string' ? body.sourceAthleteId.trim() : '';
    const sourceWeek = typeof body?.sourceWeek === 'string' && isCalendarDate(body.sourceWeek) ? planWeekStartOf(body.sourceWeek) : '';
    const n = Math.max(1, Math.min(4, Number(body?.weeks) || 1));
    const mode = body?.mode as Progression;
    const send = body?.send !== false;
    const asked: string[] = Array.isArray(body?.recipients)
      ? [...new Set((body.recipients as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()))]
      : [];
    const recipients = asked.slice(0, MOST_PER_COPY);
    const over = asked.slice(MOST_PER_COPY);
    if (!sourceId || !sourceWeek || !recipients.length || !PROGRESSIONS.includes(mode)) {
      return NextResponse.json({ error: 'sourceAthleteId, sourceWeek, recipients and mode are required' }, { status: 400 });
    }

    // Refused rather than ignored: a copy that asked for the check never goes out without it.
    const seen: Record<string, Record<string, string>> | undefined = body?.weekVersions;
    if (seen !== undefined && !isVersions(seen)) return apiError(400, 'weekVersions must be the versions of each trainee\'s weeks');
    // Refused rather than read as "no": its messages would go without a yes.
    if (body?.partOfMany !== undefined && typeof body.partOfMany !== 'boolean') return apiError(400, 'partOfMany must be true or false', undefined, { reason: 'bad-part-of-many' });
    if (asked.length > MOST_ASKED) {
      return apiError(400, `At most ${MOST_PER_COPY} trainees in one copy`, undefined, { reason: 'too-many' });
    }

    const source = await requireTraineeAccess(request, sourceId);
    if (source.denied) return source.denied;
    const access = await Promise.all(asked.map(id => requireTraineeAccess(request, id)));
    // Whose trainee somebody is was not read: that is not "not yours", and nothing is written.
    const unread = access.find(a => a.denied && a.denied.status >= 500)?.denied;
    if (unread) return unread;
    const denied = asked.filter((_, i) => access[i].denied);
    if (denied.length) {
      return NextResponse.json({ error: 'not-yours', recipients: denied }, { status: 403 });
    }
    const caller = source.caller;

    const supabase = createServerClient();
    const today = israelToday();
    const weeks = targetWeeks(sourceWeek, n);
    const ids = [...new Set([sourceId, ...asked])];
    // A read that failed stops here, before anything is written: it would copy to nobody and say ok, write weeks
    // without paces, or call a full week empty.
    const [trainees, basis, decisions, src] = await Promise.all([
      loadTrainees(supabase, ids, { orThrow: true }),
      loadTestBasis(supabase, ids, { orThrow: true }),
      loadDecisions(supabase, ids, { orThrow: true }),
      loadTraineeWeeks(supabase, [sourceId], sourceWeek, { orThrow: true }),
    ]);
    const workouts = src[sourceId]?.workouts ?? [];
    if (!workouts.length) return NextResponse.json({ error: 'empty-source' }, { status: 409 });
    const byId = new Map(trainees.map(t => [t.id, t]));

    const priced = (id: string) => resolveThreshold(basis[id]?.thresholdSec, byId.get(id)?.bandThresholdSec, basis[id]?.source);
    /** How many workouts of a week are new to the trainee: what they are told about. */
    const newDays = new Map<string, number>();
    type Row = WeekAnswer & { name: string; paced: boolean; paceBasis?: PaceBasis; reason?: 'too-many' | 'not-active'; messageWaits?: true; messageLost?: true };
    // Nothing is written for this person: a row for each week like all the others, by name. Stage 'save' is what the
    // phones read as "not saved".
    const leftOut = (id: string, reason: 'too-many' | 'not-active'): Row[] =>
      weeks.map(weekStart => ({ athleteId: id, weekStart, status: 'failed', stage: 'save', detail: null, reason, name: byId.get(id)?.name ?? '', paced: false }));
    /** Weeks found as this copy left them: nothing new to tell. */
    const asBefore = new Set<string>();
    const goesTo = (id: string) => { const t = byId.get(id); return !!t && (id === sourceId || (t.isAcademy && t.active)); };
    // Item 142: to more than one trainee it is a group message, which waits for the owner's yes. Not known = it waits too.
    const unsaid = (body?.partOfMany === true || recipients.filter(goesTo).length > 1) && await watchMessageHeld();
    const handed: Handed[] = [];
    if (unsaid) ask = async () => {
      ask = null;
      return handed.length ? askForMany(supabase, handed, { packKey: `academy-week:${weeks.join()}:${caller.athleteId ?? ''}`, askAs: academyWeekAsk(weeks), own: { today } }) : { waits: new Set(), lost: new Set() };
    };
    const copyTo = async (id: string): Promise<Row[]> => {
      const out: Row[] = [];
      const t = byId.get(id);
      if (!t || !goesTo(id)) return leftOut(id, 'not-active');
      const target = priced(id);
      const theirs = decisions.rows.filter(d => d.athleteId === id);
      for (let k = 0; k < weeks.length; k++) {
        const weekStart = weeks[k];
        if (Date.now() - startedAt >= STOP_AFTER_MS) {
          out.push({ ...notWritten(id, weekStart, 'no-time-left'), name: t.name, paced: false });
          continue;
        }
        const copied = copyWeek({
          workouts,
          sourceThresholdSec: priced(sourceId).sec,
          targetThresholdSec: target.sec,
          targetAdjust: adjustInWeek(theirs, basis[id]?.testDate ?? null, weekStart),
          sameTrainee: id === sourceId,
          mode,
          times: mode === 'plus5' || mode === 'plus10' ? k + 1 : 1,
        });
        const open = new Set(daysFrom(weekStart, today));
        const days = copied.map(c => c.workout.dayOfWeek).filter(d => open.has(d));
        newDays.set(`${id}|${weekStart}`, days.length);
        let into: Target | { stop: string };
        try {
          // Band-priced (no test yet): every paced session says so.
          into = await targetWeek(supabase, { athleteId: id, weekStart, thresholdSec: target.sec, open, seen: seen?.[id]?.[weekStart] }, markBandPriced(copied, target.basis));
        } catch (error) {
          console.error('copy-week: the week it goes into could not be read:', errorCode(error));
          into = { stop: whyNotRead(error) };
        }
        let res: WeekAnswer;
        if ('stop' in into) res = notWritten(id, weekStart, into.stop);
        else if ('changed' in into) res = weekChanged(id, weekStart, into.changed);
        else {
          const week = { athleteId: id, weekStart, workouts: into.week, from: into.from, pushDays: send ? days : [], takenBackIsEmpty: { hadWeek: !!into.hadWeek } };
          try {
            const there = await weekAlreadyThere(supabase, week);
            if (there) asBefore.add(`${id}|${weekStart}`);
            res = there ? { athleteId: id, weekStart, status: there }
              : await writeWeek(supabase, { ...week, enteredBy: caller.athleteId ?? null }, { cleanDayOnce: true, onWatchFailed: () => { watchFailed += 1; },
                ...(unsaid ? { hand: (message: Handed['message'], updated: boolean) => { handed.push({ message, updated, weeks: [weekStart] }); } } : {}) });
            // Changed between the check above and the write: the same answer.
            if (res.changed) res = weekChanged(id, weekStart, res.changed);
          } catch (error) {
            // The others are being written at the same time: one that throws must not take their answers along.
            console.error('copy-week: a week could not be written:', errorCode(error));
            res = notWritten(id, weekStart, 'write-failed');
          }
        }
        out.push({ ...res, name: t.name, paced: copied.every(c => c.paced), ...(target.basis === 'band' ? { paceBasis: 'band' as const } : {}) });
      }
      return out;
    };
    let watchFailed = 0;
    const rows = new Map<string, Row[]>();
    const queue = [...recipients];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) rows.set(id, await copyTo(id));
    }));
    const results = [...recipients.flatMap(id => rows.get(id) ?? []), ...over.flatMap(id => leftOut(id, 'too-many'))];
    // One alert for the whole copy, as day-plan does: not one for each trainee and week.
    await alertAcademyWatchFailed({ about: sourceWeek, failed: watchFailed, total: watchFailed + results.filter(r => r.status === 'sent' && !asBefore.has(`${r.athleteId}|${r.weekStart}`)).length });
    // Nothing was written for anybody.
    if (results.length && results.every(r => r.code === WEEK_CHANGED.code)) {
      return NextResponse.json({ error: WEEK_CHANGED.detail, code: WEEK_CHANGED.code, weeks, results }, { status: 409 });
    }
    // A trainee whose new weeks no watch announced (no Garmin, or the push failed) is told
    // by the app (launch BL8): once per trainee, opening the board.
    const unannounced = new Map<string, number>();
    for (const r of results) {
      if (asBefore.has(`${r.athleteId}|${r.weekStart}`)) continue;
      if (r.status === 'saved' || (r.status === 'failed' && r.stage === 'push')) {
        unannounced.set(r.athleteId, (unannounced.get(r.athleteId) ?? 0) + (newDays.get(`${r.athleteId}|${r.weekStart}`) ?? 0));
      }
    }
    const saved = [...unannounced].map(([athleteId, days]) => ({
      athleteId, actorId: caller.athleteId, date: null, days,
      weeks: [...new Set(results.filter((r) => r.athleteId === athleteId && !asBefore.has(`${r.athleteId}|${r.weekStart}`)).map((r) => r.weekStart))],
      failedWatch: results.some(r => r.athleteId === athleteId && r.status === 'failed' && r.stage === 'push'),
    }));
    if (unsaid) {
      handed.push(...saved.map((s) => ({ message: planSavedMessage(s), updated: s.failedWatch, weeks: s.weeks })));
      const told = new Set(handed.map((h) => h.message.athleteId)), { waits, lost } = await ask!();
      for (const r of results) {
        // A week that was not written, or was there before, is not in a message.
        if (!told.has(r.athleteId) || r.stage === 'save' || asBefore.has(`${r.athleteId}|${r.weekStart}`)) continue;
        if (waits.has(r.athleteId)) r.messageWaits = true; else if (lost.has(r.athleteId)) r.messageLost = true;
      }
    } else await Promise.all(saved.map((s) => notifyPlanSaved(s)));
    await recordDecision(supabase, {
      athleteId: sourceId, coachId: caller.athleteId, kind: 'copy', action: mode,
      basisTestDate: basis[sourceId]?.testDate ?? null, weekStart: sourceWeek,
      evidence: { weeks, recipients, send },
    });
    return NextResponse.json({ ok: true, weeks, results });
  } catch (error) {
    await ask?.();
    // Only the club's week asks about the packs, and it does so before it writes.
    if (error instanceof PaceGroupsUnclearError) return NextResponse.json(PACE_GROUPS_UNCLEAR_ANSWER, { status: 400 });
    console.error('copy-week POST error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to copy the week' }, { status: 500 });
  }
}

/**
 * "שבוע שלם מהקבוצה" (Ofer, 2026-10-20): the club's week for this trainee's lane, restated to
 * THEIR threshold (loadSeniorSeed — the same seed a single day uses), with their pace update and
 * manual zones on top, written as their own week. The coach then edits single days.
 * In the week that is running the passed days stay (targetWeek); none left: 409 `no-days-left`.
 *   POST { fromClub: true, athleteId, weekStart, send, weekVersion?, clubVersion? }
 * `weekVersion`, as the week board's GET gave it: a day somebody changed since is not written over. 409
 * `code: 'week_changed'` with `days` and the week's `weekVersion` now. Without it: not checked, as before.
 *
 * `clubVersion`, as the week board gave it (`clubWeek.version`): copies the version that was shown. No longer the published
 * one: 409 `club_week_changed`. A trainee it is not offered to (`clubWeekCopy: false`, switch `club_week_copy_checked`): 409 `club_week_not_offered`. Nothing
 * is written in either. Without it: the newest club week, as before.
 *
 * The version and its paces go by the packs' marathon goals. Packs that are not clear answer 400
 * (pace-groups-unclear), and a read that fails answers 500: both before anything is written or sent.
 */
async function copyClubWeek(request: Request, body: { athleteId?: unknown; weekStart?: unknown; send?: unknown; weekVersion?: unknown; clubVersion?: unknown }) {
  const athleteId = typeof body.athleteId === 'string' ? body.athleteId.trim() : '';
  const weekStart = typeof body.weekStart === 'string' && isCalendarDate(body.weekStart) ? planWeekStartOf(body.weekStart) : '';
  if (!athleteId || !weekStart) return NextResponse.json({ error: 'athleteId and weekStart are required' }, { status: 400 });
  const seen = typeof body.weekVersion === 'string' ? body.weekVersion : undefined;
  if (seen === undefined && body.weekVersion !== undefined) return apiError(400, 'weekVersion must be a text');
  const shown = typeof body.clubVersion === 'string' && body.clubVersion ? body.clubVersion : undefined;
  if (shown === undefined && body.clubVersion !== undefined) return apiError(400, 'clubVersion must be a text');
  const { denied, caller } = await requireTraineeAccess(request, athleteId);
  if (denied) return denied;
  const supabase = createServerClient();
  let club: unknown;
  if (shown !== undefined) {
    if (!(await clubWeekOffered(supabase, athleteId))) {
      return NextResponse.json({ error: 'The club week is not offered for this trainee', code: 'club_week_not_offered' }, { status: 409 });
    }
    club = (await publishedClubWeek(supabase, weekStart))?.parsed;
    if (!club || clubVersionOf(club) !== shown) {
      return NextResponse.json({ error: 'The club week changed since it was shown', code: 'club_week_changed' }, { status: 409 });
    }
  }
  const [trainees, basis, decisions] = await Promise.all([
    loadTrainees(supabase, [athleteId], { orThrow: true }),
    loadTestBasis(supabase, [athleteId], { orThrow: true }),
    loadDecisions(supabase, [athleteId], { orThrow: true }),
  ]);
  const target = resolveThreshold(basis[athleteId]?.thresholdSec, trainees[0]?.bandThresholdSec, basis[athleteId]?.source);
  const seed = await loadSeniorSeed(supabase, athleteId, weekStart, target.sec, { orThrow: true, clearPacks: true, club });
  if (!seed.length) return NextResponse.json({ error: 'no-club-week' }, { status: 409 });
  const adjust = adjustInWeek(decisions.rows, basis[athleteId]?.testDate ?? null, weekStart);
  const copied = copyWeek({ workouts: seed, sourceThresholdSec: target.sec, targetThresholdSec: target.sec, targetAdjust: adjust, sameTrainee: false, mode: 'same' });
  const open = new Set(daysFrom(weekStart, israelToday()));
  let into: Target | { unread: string };
  try {
    into = await targetWeek(supabase, { athleteId, weekStart, thresholdSec: target.sec, open, club: seed, seen }, markBandPriced(copied, target.basis));
  } catch (error) {
    console.error('copy-week: the week it goes into could not be read:', errorCode(error));
    into = { unread: whyNotRead(error) };
  }
  if ('stop' in into) return apiError(409, into.stop);
  if ('changed' in into) {
    return NextResponse.json({ error: WEEK_CHANGED.detail, code: WEEK_CHANGED.code, days: into.changed, weekVersion: into.weekVersion }, { status: 409 });
  }
  const res = 'unread' in into ? notWritten(athleteId, weekStart, into.unread) : await writeWeek(supabase, {
    athleteId,
    weekStart,
    workouts: into.week,
    from: into.from,
    pushDays: body.send !== false ? copied.map(c => c.workout.dayOfWeek).filter(d => open.has(d)) : [],
    enteredBy: caller.athleteId ?? null,
    takenBackIsEmpty: { hadWeek: !!into.hadWeek },
  }, { cleanDayOnce: true });
  if (res.changed) {
    return NextResponse.json({ error: WEEK_CHANGED.detail, code: WEEK_CHANGED.code, days: res.changed, weekVersion: res.weekVersion }, { status: 409 });
  }
  return NextResponse.json({ results: [{ ...res, name: trainees[0]?.name ?? '', paced: copied.every(c => c.paced), ...(target.basis === 'band' || target.basis === 'coach' ? { paceBasis: target.basis } : {}) }] });
}
