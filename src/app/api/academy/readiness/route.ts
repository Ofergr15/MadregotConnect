import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { requireCallerForAthlete, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { callerMaySeePainAnswer, daysAgo } from '@/lib/feedback/pain-answer-readers';
import { mayCoach, visibleTraineeIds } from '@/lib/academy/pairing-server';
import { allAcademyTraineeIds } from '@/lib/academy/book-server';
import { buildCoachTools } from '@/lib/academy/coach-tools-build';
import { thresholdOn } from '@/lib/academy/load';
import { loadTestsFor, plannedLoads } from '@/lib/academy/load-server';
import { sortReadiness } from '@/lib/academy/readiness';
import { loadReadinessInputs, loadWeekCounts } from '@/lib/academy/readiness-server';
import {
  inputsWithoutBody, inputsWithoutPain, projectionOf, readinessAlert, readinessRows, weeklySeries,
  type ReadinessDetailResponse, type ReadinessInputs, type ReadinessListResponse,
} from '@/lib/academy/readiness-board';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/academy/readiness[?scope=coach]            C1: every trainee's readiness
 * GET /api/academy/readiness?athleteId=…              C2: one trainee
 * (mockup trainee-experience-v2, the coach's phones C1 and C2)
 *
 * C1 — STAFF ONLY, scoped exactly like /api/academy/coach-tools: the manager sees the
 * academy, a coach their own trainees, `?scope=coach` narrows a manager to theirs. One row
 * per trainee (form and its word, the 7-week fitness spark, the ONE fact that stands out)
 * and the one alert: the most severe trainee the gate pauses for being very tired and/or a
 * resting HR above the range.
 *
 * C2 — staff on the academy's 1:1 line (`mayCoach`: the manager or one of the trainee's own
 * coaches; the trainee themself is not staff and gets 403 — this is the coach's view). The
 * three numbers, 8 weeks of fitness and fatigue, and the projection: what is left of this
 * week and the trainee's next week as planned, priced with the planned-load formula (E2)
 * and run forward to next Saturday. Then feel / effort / pain and this week's sessions, the
 * body against its range, and the pace suggestion with its gate.
 *
 * SIDE EFFECT: pricing the loads that have no stored row yet (migration 142), at most 100
 * per trainee. Skipped under view-as, which prices them in memory instead.
 */
export async function GET(request: Request) {
  try {
    const athleteId = new URL(request.url).searchParams.get('athleteId') || '';
    return athleteId ? await detail(request, athleteId) : await list(request);
  } catch (error) {
    console.error('readiness error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the readiness' }, { status: 500 });
  }
}

async function list(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !caller.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }
  const supabase = createServerClient();
  const visible = await visibleTraineeIds(caller, request, { orThrow: true });
  const ids = visible === null ? await allAcademyTraineeIds(supabase) : [...visible];
  const today = israelToday();
  const [reads, weeks] = await Promise.all([
    loadReadinessInputs(supabase, ids, today, { write: !caller.viewingAsBy }),
    loadWeekCounts(ids, today),
  ]);
  const trainees = ids
    .filter(id => reads[id] && reads[id].isAcademy && reads[id].active)
    .map(id => ({ athleteId: id, name: reads[id].name, gender: reads[id].gender }));
  // "View as": the viewed person's own row, without their nights and their pain.
  const inputsOf = (id: string): ReadinessInputs => (
    viewingOwnOf(caller, id) ? inputsWithoutBody(inputsWithoutPain(reads[id].inputs)) : reads[id].inputs);
  const inputsBy: Record<string, ReadinessInputs> = Object.fromEntries(trainees.map(t => [t.athleteId, inputsOf(t.athleteId)]));
  const alert = readinessAlert(trainees, inputsBy);
  const rows = sortReadiness(readinessRows(trainees, inputsBy, weeks, alert?.athleteId ?? null), 'tired');
  const gateUnread = trainees.some(t => reads[t.athleteId].gateUnread || reads[t.athleteId].planUnread);
  return NextResponse.json({ today, rows, alert, ...(gateUnread ? { gateUnread: true as const } : {}) } satisfies ReadinessListResponse);
}

async function detail(request: Request, athleteId: string) {
  const { denied, caller } = await requireCallerForAthlete(request, athleteId);
  if (denied) return denied;
  if (!caller.isStaff && !caller.isSuperUser) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }
  if (!(await mayCoach(caller, athleteId))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const supabase = createServerClient();
  const today = israelToday();
  const write = !caller.viewingAsBy;
  const thisWeek = planWeekStartOf(today);
  const nextWeek = addDaysToDateStr(thisWeek, 7);
  // No test and no plan each mean "nothing planned"; a failed read of one does not.
  let planUnread = false;
  const onUnread = () => { planUnread = true; };
  const [reads, weeks, tests] = await Promise.all([
    loadReadinessInputs(supabase, [athleteId], today, { write }),
    loadWeekCounts([athleteId], today),
    loadTestsFor(supabase, [athleteId], onUnread),
  ]);
  if (!reads[athleteId]) return NextResponse.json({ error: 'not found' }, { status: 404 });
  // An academy manager may open a club runner here (mayCoach) but not their pain. It also gates the
  // pace-up and the projection, so it goes from the inputs, before anything is built from them.
  const viewed = viewingOwnOf(caller, athleteId);
  const painHidden = viewed || !(await callerMaySeePainAnswer(supabase, caller, athleteId, daysAgo(7)));
  const withoutPain = painHidden ? { ...reads[athleteId], inputs: inputsWithoutPain(reads[athleteId].inputs) } : reads[athleteId];
  // "View as" a trainee who is staff too, on their own page: the nights are for nobody but them.
  const read = viewed ? { ...withoutPain, inputs: inputsWithoutBody(withoutPain.inputs) } : withoutPain;
  const T = thresholdOn(today, tests[athleteId] || [])?.thresholdSec ?? null;
  const [planned, tools] = await Promise.all([
    plannedLoads(supabase, athleteId, [thisWeek, nextWeek], T, onUnread),
    // The same suggestion the home lists, gated with the readiness just read.
    buildCoachTools(supabase, [athleteId], { withMissedKm: false, write, readiness: { [athleteId]: read } }),
  ]);

  const suggestion = painHidden ? null : tools.pace.find(p => p.athleteId === athleteId) ?? null;
  const held = tools.paused?.find(p => p.athleteId === athleteId)?.reasons ?? null;
  // What a suggestion stands on was not read: having none is then not "nothing to change".
  const suggestionUnread = !painHidden && !suggestion && !held && !!tools.missing?.includes('weeks');

  const i = read.inputs;
  const ranRows = read.rows.filter(r => r.date === today && r.load != null);
  const ranToday = ranRows.length ? ranRows.reduce((s, r) => s + (r.load ?? 0), 0) : null;
  const week = weeks[athleteId];
  const body: ReadinessDetailResponse = {
    today,
    athleteId,
    name: read.name,
    gender: read.gender,
    status: i.status,
    numbers: i.pmcToday && i.bandKey && i.rampWordKey
      ? { ...i.pmcToday, bandKey: i.bandKey, rampWordKey: i.rampWordKey, heavyLastWeek: i.heavyLastWeek }
      : null,
    series: weeklySeries(read.series, today),
    projection: planUnread ? null : projectionOf({ pmc: { status: i.status, series: read.series }, today, ranToday, plannedByDate: planned.byDate, held: viewed || i.gate.paused || !!read.gateUnread }),
    feel: {
      face: i.feelFace,
      effort: i.effortAvg4,
      n: i.feelN,
      pain: painHidden ? null : i.pain7,
      ...(painHidden ? { painHidden: true as const } : {}),
      weekDone: week?.done ?? 0,
      weekPlanned: week?.planned ?? 0,
    },
    body: {
      rhr: {
        today: i.rhr.today, isToday: i.rhr.isToday, date: i.rhr.date, missing: i.rhr.missing, judged: i.rhr.judged,
        range: i.rhr.range, aboveRun: i.rhr.streak.aboveRun, flag: i.rhr.streak.flag,
      },
      sleep: i.sleep,
    },
    pace: {
      // Never offered without the whole gate behind it: "no pain" is one of the reasons it gives.
      suggestion,
      held,
      gate: i.gate,
    },
    ...(read.gateUnread || read.planUnread || planUnread || suggestionUnread ? { gateUnread: true as const } : {}),
  };
  return NextResponse.json(body);
}
