import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { requireTraineeAccess, visibleTraineeIds } from '@/lib/academy/pairing-server';
import { allAcademyTraineeIds, loadSeniorSeed, loadTrainees, loadTraineeWeeks } from '@/lib/academy/book-server';
import {
  PROGRESSIONS, activeAdjust, copyWeek, targetWeeks, type Progression,
} from '@/lib/academy/coach-tools';
import {
  daysFrom, loadDecisions, loadTestBasis, recordDecision, weekAlreadyThere, weekCounts, writeWeek, type WeekWriteResult,
} from '@/lib/academy/coach-tools-server';
import { notifyPlanSaved } from '@/lib/academy/loop-notify';
import type { CopyWeekResponse } from '@/lib/academy/coach-tools-payload';
import { markBandPriced, resolveThreshold, type PaceBasis } from '@/lib/academy/day-send';
import { isCalendarDate } from '@/lib/calendar-date';
import { apiError } from '@/lib/api-error';
import { PACE_GROUPS_UNCLEAR_ANSWER, PaceGroupsUnclearError } from '@/lib/plans/pace-group';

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

/** A week that was not written. */
const notWritten = (athleteId: string, weekStart: string, detail: string): WeekWriteResult =>
  ({ athleteId, weekStart, status: 'failed', stage: 'save', detail });

/** One copy writes the weeks of at most this many trainees; the rest are named in the answer as not saved. */
const MOST_PER_COPY = 30;
/** More than this is no list of trainees: refused before anybody is looked up. */
const MOST_ASKED = 300;

/**
 * Copying a week (mockup phones 4 and 5): "מהשבוע של מתאמן: להעתיק".
 *
 *   GET  /api/academy/copy-week?athleteId=<source>&weekStart=YYYY-MM-DD
 *        → the source week (as stored, with the source's threshold), the trainees it may go
 *          to (the caller's own, the source included) with their thresholds, pace updates
 *          and how many workouts each already has in the next four weeks. The phone builds
 *          the preview from these with the same pure `copyWeek` this route uses to write.
 *
 *   POST /api/academy/copy-week
 *        { sourceAthleteId, sourceWeek, weeks: 1-4, recipients: [ids], mode, send }
 *        → each recipient's own copy (their threshold — or their band's own pace, marked —
 *          and their pace update; neither = no paces), REPLACING the target weeks, saved, and sent to the watch when `send`.
 *
 * One copy takes at most 30 recipients. Whoever is past that is in `results` as failed, reason `too-many`: nothing was
 * saved or sent for them, and the same request with them alone copies it. Whoever is not an active trainee is there the
 * same way, reason `not-active`.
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
    const visible = await visibleTraineeIds(caller);
    const roster = visible === null ? await allAcademyTraineeIds(supabase) : [...visible];
    const ids = [...new Set([athleteId, ...roster])];

    const [trainees, basis, decisions, counts, source] = await Promise.all([
      loadTrainees(supabase, ids),
      loadTestBasis(supabase, ids),
      loadDecisions(supabase, ids),
      weekCounts(supabase, ids, weeks),
      loadTraineeWeeks(supabase, [athleteId], sourceWeek),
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
        existing: counts[t.id] ?? {},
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
    };
    return NextResponse.json(body);
  } catch (error) {
    console.error('copy-week GET error:', error);
    return NextResponse.json({ error: 'Failed to load the week' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const startedAt = Date.now();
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
    type Row = WeekWriteResult & { name: string; paced: boolean; paceBasis?: PaceBasis; reason?: 'too-many' | 'not-active' };
    // Nothing is written for this person: a row for each week like all the others, by name. Stage 'save' is what the
    // phones read as "not saved".
    const leftOut = (id: string, reason: 'too-many' | 'not-active'): Row[] =>
      weeks.map(weekStart => ({ athleteId: id, weekStart, status: 'failed', stage: 'save', detail: null, reason, name: byId.get(id)?.name ?? '', paced: false }));
    /** Weeks found as this copy left them: nothing new to tell. */
    const asBefore = new Set<string>();
    const copyTo = async (id: string): Promise<Row[]> => {
      const out: Row[] = [];
      const t = byId.get(id);
      if (!t || (id !== sourceId && !(t.isAcademy && t.active))) return leftOut(id, 'not-active');
      const target = priced(id);
      const adjust = activeAdjust(decisions.rows.filter(d => d.athleteId === id), basis[id]?.testDate ?? null).adjust;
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
          targetAdjust: adjust,
          sameTrainee: id === sourceId,
          mode,
          times: mode === 'plus5' || mode === 'plus10' ? k + 1 : 1,
        });
        const open = new Set(daysFrom(weekStart, today));
        const week = {
          athleteId: id,
          weekStart,
          // Band-priced (no test yet): every paced session says so.
          workouts: markBandPriced(copied, target.basis),
          pushDays: send ? copied.map(c => c.workout.dayOfWeek).filter(d => open.has(d)) : [],
        };
        let res: WeekWriteResult;
        try {
          const there = await weekAlreadyThere(supabase, week);
          if (there) asBefore.add(`${id}|${weekStart}`);
          res = there ? { athleteId: id, weekStart, status: there }
            : await writeWeek(supabase, { ...week, enteredBy: caller.athleteId ?? null }, { cleanDayOnce: true });
        } catch (error) {
          // The others are being written at the same time: one that throws must not take their answers along.
          console.error('copy-week: a week could not be written:', error);
          res = notWritten(id, weekStart, 'write-failed');
        }
        out.push({ ...res, name: t.name, paced: copied.every(c => c.paced), ...(target.basis === 'band' ? { paceBasis: 'band' as const } : {}) });
      }
      return out;
    };
    const rows = new Map<string, Row[]>();
    const queue = [...recipients];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) rows.set(id, await copyTo(id));
    }));
    const results = [...recipients.flatMap(id => rows.get(id) ?? []), ...over.flatMap(id => leftOut(id, 'too-many'))];
    // A trainee whose new weeks no watch announced (no Garmin, or the push failed) is told
    // by the app (launch BL8): once per trainee, opening the board.
    const unannounced = new Map<string, number>();
    for (const r of results) {
      if (asBefore.has(`${r.athleteId}|${r.weekStart}`)) continue;
      if (r.status === 'saved' || (r.status === 'failed' && r.stage === 'push')) {
        unannounced.set(r.athleteId, (unannounced.get(r.athleteId) ?? 0) + workouts.length);
      }
    }
    await Promise.all([...unannounced].map(([athleteId, days]) => notifyPlanSaved({
      athleteId, actorId: caller.athleteId, date: null, days,
      failedWatch: results.some(r => r.athleteId === athleteId && r.status === 'failed' && r.stage === 'push'),
    })));
    await recordDecision(supabase, {
      athleteId: sourceId, coachId: caller.athleteId, kind: 'copy', action: mode,
      basisTestDate: basis[sourceId]?.testDate ?? null, weekStart: sourceWeek,
      evidence: { weeks, recipients, send },
    });
    return NextResponse.json({ ok: true, weeks, results });
  } catch (error) {
    // Only the club's week asks about the packs, and it does so before it writes.
    if (error instanceof PaceGroupsUnclearError) return NextResponse.json(PACE_GROUPS_UNCLEAR_ANSWER, { status: 400 });
    console.error('copy-week POST error:', error);
    return NextResponse.json({ error: 'Failed to copy the week' }, { status: 500 });
  }
}

/**
 * "שבוע שלם מהקבוצה" (Ofer, 2026-10-20): the club's week for this trainee's lane, restated to
 * THEIR threshold (loadSeniorSeed — the same seed a single day uses), with their pace update and
 * manual zones on top, written as their own week. The coach then edits single days.
 *   POST { fromClub: true, athleteId, weekStart, send }
 *
 * The version and its paces go by the packs' marathon goals. Packs that are not clear answer 400
 * (pace-groups-unclear), and a read that fails answers 500: both before anything is written or sent.
 */
async function copyClubWeek(request: Request, body: { athleteId?: unknown; weekStart?: unknown; send?: unknown }) {
  const athleteId = typeof body.athleteId === 'string' ? body.athleteId.trim() : '';
  const weekStart = typeof body.weekStart === 'string' && isCalendarDate(body.weekStart) ? planWeekStartOf(body.weekStart) : '';
  if (!athleteId || !weekStart) return NextResponse.json({ error: 'athleteId and weekStart are required' }, { status: 400 });
  const { denied, caller } = await requireTraineeAccess(request, athleteId);
  if (denied) return denied;
  const supabase = createServerClient();
  const [trainees, basis, decisions] = await Promise.all([
    loadTrainees(supabase, [athleteId], { orThrow: true }),
    loadTestBasis(supabase, [athleteId], { orThrow: true }),
    loadDecisions(supabase, [athleteId], { orThrow: true }),
  ]);
  const target = resolveThreshold(basis[athleteId]?.thresholdSec, trainees[0]?.bandThresholdSec, basis[athleteId]?.source);
  const seed = await loadSeniorSeed(supabase, athleteId, weekStart, target.sec, { orThrow: true, clearPacks: true });
  if (!seed.length) return NextResponse.json({ error: 'no-club-week' }, { status: 409 });
  const adjust = activeAdjust(decisions.rows, basis[athleteId]?.testDate ?? null).adjust;
  const copied = copyWeek({ workouts: seed, sourceThresholdSec: target.sec, targetThresholdSec: target.sec, targetAdjust: adjust, sameTrainee: false, mode: 'same' });
  const open = new Set(daysFrom(weekStart, israelToday()));
  const res = await writeWeek(supabase, {
    athleteId,
    weekStart,
    workouts: markBandPriced(copied, target.basis),
    pushDays: body.send !== false ? copied.map(c => c.workout.dayOfWeek).filter(d => open.has(d)) : [],
    enteredBy: caller.athleteId ?? null,
  }, { cleanDayOnce: true });
  return NextResponse.json({ results: [{ ...res, name: trainees[0]?.name ?? '', paced: copied.every(c => c.paced), ...(target.basis === 'band' || target.basis === 'coach' ? { paceBasis: target.basis } : {}) }] });
}
