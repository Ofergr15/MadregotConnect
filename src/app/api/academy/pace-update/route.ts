import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { apiError } from '@/lib/api-error';
import { buildCoachTools } from '@/lib/academy/coach-tools-build';
import { activeAdjust, addAdjust, adjustFor } from '@/lib/academy/coach-tools';
import { recordDecision, recordDecisionOnce, reresolveFuturePlans } from '@/lib/academy/coach-tools-server';
import { ranUnclearText, stayedAnswer } from '@/lib/watch/old-stays';
import {
  claimPaceWork, isRunning, loadOpenPaceUpdates, onlyWatchLeft, savePaceWork, startWork, type PaceWork,
} from '@/lib/academy/pace-update-work';
import type { PaceAdjust } from '@/lib/academy/coach-tools';
import type { PaceUpdateResponse } from '@/lib/academy/coach-tools-payload';
import { classifyDeliveryFailure } from '@/lib/garmin/delivery-failure';
import { notifyPaceUpdate } from '@/lib/academy/loop-notify';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
// Re-sending the planned weeks that are already on the watch: a few Garmin calls per week.
export const maxDuration = 120;

/**
 * POST /api/academy/pace-update { athleteId, action: 'apply' | 'half' | 'snooze' }
 * — the three buttons of the pace suggestion (mockup phone 2).
 *
 *   apply   "לעדכן את הקצבים": the proposed change, per kind that moved.
 *   half    "חצי מזה": half of it, toward zero.
 *   snooze  "לא עכשיו": quiet for 14 days (until a new test, which resets everything).
 *
 * The suggestion is RECOMPUTED here from the same reads the home used, and the change is
 * taken from that — never from numbers in the body. An update takes effect from next
 * week: every stored plan week from then on is re-resolved (idempotent, see
 * `applyPaceAdjust`) and the sessions already on the watch are sent again. The decision is
 * recorded (migration 141) with its evidence, which is what the trainee's card prints.
 *
 * A week that could not be saved, or whose watch could not be reached, is said: 422,
 * `error: 'unfinished'`, with the words in `message`. The same button again finishes that
 * update (never a second change on top of it); so does a call after one that stopped.
 * When only the watch is left, `snooze` closes it: the plan keeps the new paces, nothing more is sent.
 *
 * What it stands on could not be read: 503, `code: 'unavailable'`, and nothing was saved. A 500 may come after a write.
 *
 * WHO: `requireTraineeAccess` — the manager, or one of the trainee's own coaches.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const athleteId = typeof body?.athleteId === 'string' ? body.athleteId.trim() : '';
    const action = body?.action;
    if (!athleteId || !['apply', 'half', 'snooze'].includes(action)) {
      return NextResponse.json({ error: 'athleteId and action (apply | half | snooze) are required' }, { status: 400 });
    }
    const { denied, caller } = await requireTraineeAccess(request, athleteId);
    if (denied) return denied;

    const supabase = createServerClient();
    const tools = await buildCoachTools(supabase, [athleteId], { withMissedKm: false }).catch(unread);
    if (!tools) return nothingSaved();
    const sug = tools.pace.find(p => p.athleteId === athleteId);
    const basis = tools.context.basis[athleteId];
    const today = israelToday();
    const nextWeek = addDaysToDateStr(planWeekStartOf(today), 7);

    const opens = basis ? await loadOpenPaceUpdates(supabase, [athleteId], { orThrow: true }).catch(unread) : [];
    if (!opens) return nothingSaved();
    const open = basis ? opens.find(o => o.basisTestDate === basis.testDate) : undefined;
    const snooze = (testDate: string) => recordDecision(supabase, {
      athleteId, coachId: caller.athleteId, kind: 'pace', action: 'snooze',
      basisTestDate: testDate, weekStart: null,
    });
    if (open && basis) {
      // An expired watch sign-in fails every send for as long as it lasts, and used to hold back any other pace change.
      if (action === 'snooze' && onlyWatchLeft(open.work) && !isRunning(open.work, Date.now())) {
        if (!await claimPaceWork(supabase, open, null)) return unfinished(action, { message: STILL_RUNNING });
        if (!await snooze(basis.testDate)) return notStored(action);
        return NextResponse.json({ ok: true, stored: true, action } satisfies PaceUpdateResponse);
      }
      if (open.action !== action) return unfinished(action, { message: OTHER_ACTION[open.action] });
      if (isRunning(open.work, Date.now())) return unfinished(action, { message: STILL_RUNNING });
      // Without the open decision itself in what was read, the target would take the update back.
      const decisions = tools.context.decisions.filter(d => d.athleteId === athleteId);
      if (!decisions.some(d => d.createdAt === open.createdAt)) { unread('the open decision'); return nothingSaved(); }
      const work: PaceWork = { ...startWork(), owed: open.work.owed, told: open.work.told };
      if (!await claimPaceWork(supabase, open, work)) return unfinished(action, { message: STILL_RUNNING });
      return carryOut(supabase, {
        id: open.id, athleteId, actorId: caller.athleteId, action, changes: open.changes, evidence: open.evidence, work,
        // Days already behind us keep what was planned for them.
        fromWeek: open.fromWeek, priceFrom: open.fromWeek > today ? open.fromWeek : nextWeek,
        target: activeAdjust(decisions, basis.testDate).adjust, thresholdSec: basis.thresholdSec, today,
      });
    }

    // Listed as unfinished, and open no more: another press finished it after it was read. Going on would add its change again.
    if (sug?.unfinished) {
      return NextResponse.json({ ok: false, stored: tools.stored, action, error: 'no-suggestion' } satisfies PaceUpdateResponse, { status: 409 });
    }

    // The runs, the readiness, the tests or the past decisions were not read: "no suggestion" is not known, and the screen closes on it as if it were done.
    if (!sug && tools.missing?.includes('weeks')) return nothingSaved();
    if (!sug || !basis) {
      return NextResponse.json({ ok: false, stored: tools.stored, action, error: 'no-suggestion' } satisfies PaceUpdateResponse, { status: 409 });
    }

    if (action === 'snooze') {
      const stored = await snooze(basis.testDate);
      if (!stored) return notStored(action);
      return NextResponse.json({ ok: true, stored, action } satisfies PaceUpdateResponse);
    }

    const changes = adjustFor(sug, action);
    const active = activeAdjust(tools.context.decisions.filter(d => d.athleteId === athleteId), basis.testDate);
    const target = addAdjust(active.adjust, changes);
    const fromWeek = nextWeek;

    const lead = sug.kinds[0];
    const evidence = {
      direction: lead.direction,
      moved: lead.moved,
      of: lead.sessions.length,
      kinds: sug.kinds.map(k => ({
        kind: k.kind,
        fromSec: sug.current[k.kind] ?? k.currentSec,
        toSec: (sug.current[k.kind] ?? k.currentSec) + (changes[k.kind] ?? 0),
        moved: k.moved,
        of: k.sessions.length,
        hr: k.hr,
        sessions: k.sessions,
      })),
    };
    const id = approvalId(athleteId, basis.testDate, active.last?.createdAt ?? null);
    const work = startWork();
    const stored = await recordDecisionOnce(supabase, {
      id,
      athleteId,
      coachId: caller.athleteId,
      kind: 'pace',
      action,
      basisTestDate: basis.testDate,
      weekStart: fromWeek,
      changes,
      evidence: { ...evidence, work },
    });

    // Two presses that both read before either wrote: the other one is carrying it out.
    if (stored === 'exists') return unfinished(action, { message: STILL_RUNNING });

    // Not recorded = the decisions table (migration 141) is missing. The coach used to see
    // `ok:true` while nothing reached the trainee (launch N26): the card, the paces and every
    // later re-price read the decision row. Say so, and change nothing.
    if (stored === 'failed') return notStored(action);

    return carryOut(supabase, {
      id, athleteId, actorId: caller.athleteId, action, changes, evidence, work,
      fromWeek, priceFrom: fromWeek, target, thresholdSec: basis.thresholdSec, today,
    });
  } catch (error) {
    console.error('pace-update error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to update the paces' }, { status: 500 });
  }
}

/** The written weeks, the watch and the trainee's notification, for a decision already recorded. Never throws. */
async function carryOut(supabase: SupabaseClient, u: {
  id: string;
  athleteId: string;
  actorId: string | null;
  action: 'apply' | 'half';
  changes: PaceAdjust;
  evidence: Record<string, unknown>;
  work: PaceWork;
  fromWeek: string;
  priceFrom: string;
  target: PaceAdjust;
  thresholdSec: number;
  today: string;
}) {
  const work: PaceWork = { ...u.work };
  const resolved = await reresolveFuturePlans(supabase, {
    athleteId: u.athleteId, fromWeek: u.priceFrom, thresholdSec: u.thresholdSec, target: u.target, today: u.today, cleanDayOnce: true,
    owed: work.owed,
    // Noted before the send: a call that stops in the middle of it still knows what the watch is owed.
    onSend: async (week) => {
      work.at = new Date().toISOString();
      work.owed = [...work.owed.filter(o => o.weekStart !== week.weekStart), week];
      await savePaceWork(supabase, u.id, u.evidence, work);
    },
  }).catch((err) => { console.error('pace-update weeks failed:', errorCode(err)); return null; });

  const left = resolved?.unfinished ?? [];
  const unsaved = left.filter(w => w.stage === 'save').length;
  if (resolved && !unsaved && !work.told) {
    // The trainee hears about it (launch BL8), not just a `plan_pushed` for the weeks re-sent.
    // Once, and only when their plan really has the new paces.
    await notifyPaceUpdate({ athleteId: u.athleteId, actorId: u.actorId, faster: u.evidence.direction ? u.evidence.direction === 'faster' : null });
    work.told = true;
  }
  if (resolved && !left.length) {
    await savePaceWork(supabase, u.id, u.evidence, null);
    return NextResponse.json({
      ok: true, stored: true, action: u.action, changes: u.changes, fromWeek: u.fromWeek, weeks: resolved.weeks, sent: resolved.sent,
      ...stayedAnswer({ ranUnclear: resolved.asIs, sentDates: resolved.asIsSent }),
    } satisfies PaceUpdateResponse);
  }
  await savePaceWork(supabase, u.id, u.evidence, {
    ...work, state: 'failed', at: new Date().toISOString(),
    owed: resolved ? left.filter(w => w.days.length).map(({ weekStart, days }) => ({ weekStart, days })) : work.owed,
  });
  const lost = new Set(left.filter(w => w.stage === 'save').map(w => w.weekStart));
  // Sending again helps only after the trainee connects the watch again.
  const watchExpired = !!resolved && !unsaved && left.every(w => classifyDeliveryFailure(w.detail) === 'reconnect');
  return unfinished(u.action, {
    changes: u.changes, fromWeek: u.fromWeek, weeks: (resolved?.weeks ?? []).filter(w => !lost.has(w)), sent: resolved?.sent ?? 0,
    ...(resolved ? { failed: left.length } : {}),
    message: (!resolved ? 'הקצבים החדשים נרשמו, אבל לא הצלחנו לעדכן את השבועות שכבר כתובים. אישור נוסף ישלים את העדכון.'
      : unsaved === 1 ? 'הקצבים החדשים נרשמו, אבל שבוע אחד שכבר כתוב לא עודכן. אישור נוסף ישלים את העדכון.'
      : unsaved ? `הקצבים החדשים נרשמו, אבל ${unsaved} שבועות שכבר כתובים לא עודכנו. אישור נוסף ישלים את העדכון.`
      : watchExpired ? 'הקצבים עודכנו בתוכנית, אבל לא בשעון: החיבור ל-Garmin פג, וצריך לחבר את השעון מחדש באפליקציה, בטלפון של מי שהשעון שלו. אחרי החיבור, אישור נוסף ישלח שוב.'
      : 'הקצבים עודכנו בתוכנית, אבל השליחה לשעון לא הושלמה. אישור נוסף ישלח שוב.') + (resolved?.asIs?.length ? ` ${ranUnclearText(resolved.asIs, resolved.asIsSent)}.` : ''),
  });
}

/**
 * The row id of the next approval on this test: the same until one is recorded, so the table takes one suggestion
 * once, whichever button or coach was first.
 */
function approvalId(athleteId: string, testDate: string, lastApproval: string | null): string {
  const h = createHash('sha256').update(`pace-update:${athleteId}:${testDate}:${lastApproval ?? ''}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const STILL_RUNNING = 'העדכון הקודם עוד רץ. אפשר לנסות שוב בעוד כמה דקות.';
const OTHER_ACTION = {
  apply: 'עדכון קודם, של כל השינוי, עוד לא הושלם. קודם מאשרים אותו שוב כדי להשלים.',
  half: 'עדכון קודם, של חצי מהשינוי, עוד לא הושלם. קודם מאשרים אותו שוב כדי להשלים.',
};

const unread = (err: unknown) => { console.error('pace-update: not read, nothing saved:', errorCode(err)); return null; };

/** Only before the first write of this press: 503 `unavailable` is the server's "not now, nothing was done". */
const nothingSaved = () => apiError(503, 'Could not read what the suggestion stands on. Nothing was saved.');

/** 422: the app prints `message` for it (409, 503 and 5xx have their own words there). */
function unfinished(action: PaceUpdateResponse['action'], more: Partial<PaceUpdateResponse>) {
  return NextResponse.json({ ok: false, stored: true, action, error: 'unfinished', ...more } satisfies PaceUpdateResponse, { status: 422 });
}

function notStored(action: PaceUpdateResponse['action']) {
  return NextResponse.json(
    { ok: false, stored: false, action, error: 'not-stored' } satisfies PaceUpdateResponse,
    { status: 503 },
  );
}
