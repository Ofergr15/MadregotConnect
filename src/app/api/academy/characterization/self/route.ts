import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { isMissingTable, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { notifyAthlete } from '@/lib/push';
import { academyQuestionsAnsweredCopy } from '@/lib/notifications/copy';
import { asCoverer } from '@/lib/academy/coach-cover';
import { coverersOf } from '@/lib/academy/coach-cover-server';
import { academySetupUrl, academyThreadUrl } from '@/lib/academy/deep-links';
import { planWeekStartOf } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * The trainee's own "4 questions" (mockup t5) — the part of the characterization call an
 * existing trainee never had: which days they can train, roughly how many km a week, and any
 * limitations. (The fourth, the goal, is the goal module's own screen.)
 *
 * GET: what is on record, and a weekly-km suggestion from their own last four weeks of runs.
 * PUT `{ availableDays, weeklyKm, limitations?, clearLimitations? }`: written onto THEIR card's
 * characterization — the same row the call fills in, so the plan composer reads it unchanged. A
 * trainee with no card gets one that says 'existing' (they are in the academy; the funnel counts
 * them joined).
 *
 * The row is shared with the coach's call, so the PUT only touches what the trainee answered:
 * `limitations` is written when the body carries a non-empty value, or set to null on an
 * explicit `clearLimitations: true`; an empty/missing value keeps the coach's note. It is kept whole, as the coach's own
 * save keeps it (a TEXT column): the form opens on the coach's note, which may be a long one. `recorded_by`
 * is set only when this PUT creates the row — an existing row keeps whoever recorded it.
 *
 * `updatedAt` (optional): the one GET answered, null when there were no answers yet. When other answers stand by now (the
 * coach's call) nothing is written and nobody is told: 409 `{ code: 'characterization_changed', characterization }` with the
 * trainee's own fields as they stand and their `updatedAt`. Left out, as the app does: saved over whatever is there.
 *
 * The caller's own answers only: this is not a way into anybody else's characterization, which
 * stays staff-only (it holds the coach's private fit verdict).
 */

/** The trainee's own fields and nothing else of the row: the rest is the coach's (the fit verdict, who recorded it). */
const OWN = 'available_days, weekly_km, limitations, updated_at';
interface OwnRow { available_days?: number[] | null; weekly_km?: number | null; limitations?: string | null; updated_at?: string | null }
const ownAnswers = (row: OwnRow) => ({
  availableDays: row.available_days ?? [], weeklyKm: row.weekly_km != null ? Number(row.weekly_km) : null, limitations: row.limitations ?? null,
  updatedAt: row.updated_at ?? null,
});

async function self(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (!caller.athleteId) return { denied: NextResponse.json({ error: 'No athlete' }, { status: 403 }) };
  const supabase = createServerClient();
  const { data: me, error: readError } = await supabase.from('athletes').select('id, name, is_academy, academy_coach_id').eq('id', caller.athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (readError) throw readError;
  if (!me || !(me as { is_academy?: boolean }).is_academy) return { denied: NextResponse.json({ error: 'Not in the academy' }, { status: 404 }) };
  return { caller, supabase, me: me as { id: string; name: string; academy_coach_id: string | null } };
}

/** Average km over the last four whole weeks (Sunday weeks), from their own runs. */
async function recentWeeklyKm(supabase: ReturnType<typeof createServerClient>, athleteId: string): Promise<number | null> {
  const weekStart = new Date(`${planWeekStartOf()}T00:00:00Z`);
  const from = new Date(weekStart.getTime() - 28 * 86_400_000).toISOString().slice(0, 10);
  const to = weekStart.toISOString().slice(0, 10);
  const { data } = await supabase.from('athlete_activities').select('distance, start_time')
    .eq('athlete_id', athleteId).gte('start_time', `${from}T00:00:00Z`).lt('start_time', `${to}T00:00:00Z`).limit(200);
  const meters = ((data || []) as Array<{ distance: number | null }>).reduce((s, a) => s + (Number(a.distance) || 0), 0);
  return meters > 0 ? Math.round(meters / 1000 / 4) : null;
}

export async function GET(request: Request) {
  try {
    const s = await self(request);
    if (s.denied) return s.denied;
    const { caller, supabase, me } = s;
    const { data: card, error: cardError } = await supabase.from('academy_candidates').select('id').eq('athlete_id', me.id).maybeSingle();
    // Not read is not "not answered yet": the trainee would fill the form again.
    if (cardError && !isMissingTable(cardError)) throw cardError;
    // `updatedAt` is left out when the row could not be asked for: null says there is no row.
    let answers: Omit<ReturnType<typeof ownAnswers>, 'updatedAt'> & { updatedAt?: string | null } = ownAnswers({});
    if (card) {
      const { data: c, error } = await supabase.from('academy_characterizations').select(OWN).eq('candidate_id', (card as { id: string }).id).maybeSingle();
      if (error && !isSchemaMissing(error)) throw error;
      if (error) answers = { ...answers, updatedAt: undefined };
      else if (c) answers = ownAnswers(c as OwnRow);
    }
    if (caller.viewingAsBy) answers = { ...answers, limitations: null };
    const answered = answers.availableDays.length > 0 && answers.weeklyKm != null;
    return NextResponse.json({ ...answers, answered, suggestedWeeklyKm: await recentWeeklyKm(supabase, me.id) });
  } catch (err) {
    console.error('GET /api/academy/characterization/self error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const s = await self(request);
    if (s.denied) return s.denied;
    const { supabase, me, caller } = s;
    const b = await request.json().catch(() => ({})) as Record<string, unknown>;
    const days = Array.isArray(b.availableDays)
      ? [...new Set(b.availableDays.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort()
      : [];
    const km = Number(b.weeklyKm);
    const weeklyKm = b.weeklyKm != null && b.weeklyKm !== '' && Number.isFinite(km) && km >= 0 && km <= 400 ? Math.round(km * 10) / 10 : null;
    const limitationsIn = typeof b.limitations === 'string' && b.limitations.trim() ? b.limitations.trim() : null;
    const clearLimitations = b.clearLimitations === true;
    if (!days.length) return NextResponse.json({ error: 'availableDays is required', fields: ['availableDays'] }, { status: 400 });
    if (weeklyKm == null) return NextResponse.json({ error: 'weeklyKm is required', fields: ['weeklyKm'] }, { status: 400 });
    const seen = b.updatedAt;
    if (seen !== undefined && seen !== null && (typeof seen !== 'string' || Number.isNaN(Date.parse(seen)))) {
      return NextResponse.json({ error: 'updatedAt must be a time' }, { status: 400 });
    }

    const { data: found, error: cardError } = await supabase.from('academy_candidates').select('id').eq('athlete_id', me.id).maybeSingle();
    if (cardError && !isMissingTable(cardError)) throw cardError;
    let card = found;
    if (!card) {
      const ins = await supabase.from('academy_candidates').insert({ name: me.name || '—', source: 'existing', athlete_id: me.id, accepted_at: new Date().toISOString() }).select('id').single();
      if (ins.error) {
        return isMissingTable(ins.error)
          ? NextResponse.json({ error: 'The academy funnel is not set up yet', tableMissing: true }, { status: 503 })
          : NextResponse.json({ error: 'Failed to save' }, { status: 500 });
      }
      card = ins.data;
    }
    const candidateId = (card as { id: string }).id;
    // With a version the write itself says whether there was a row.
    const { data: existing, error: existingError } = seen !== undefined ? { data: null, error: null }
      : await supabase.from('academy_characterizations').select('candidate_id, limitations').eq('candidate_id', candidateId).maybeSingle();
    // Not read is not "new": the trainee would become the one who recorded the coach's call.
    if (existingError && !isMissingTable(existingError)) throw existingError;
    const row: Record<string, unknown> = {
      candidate_id: candidateId, available_days: days, weekly_km: weeklyKm, updated_at: new Date().toISOString(),
    };
    // Only what the trainee actually said: an empty box must not wipe the coach's note.
    if (limitationsIn) row.limitations = limitationsIn;
    else if (clearLimitations) row.limitations = null;
    // The coach who recorded the call stays the recorder; the trainee is only that on a new row.
    if (seen === undefined ? !existing : seen === null) row.recorded_by = caller.email || null;
    let limitations = 'limitations' in row
      ? (row.limitations as string | null)
      : ((existing as { limitations?: string | null } | null)?.limitations ?? null);
    const table = supabase.from('academy_characterizations');
    // The check IS the write, as on the coach's route: an update that finds only the save this form was opened on, an insert
    // that the UNIQUE candidate_id refuses when somebody was first.
    const { data: saved, error } = seen === undefined
      ? await table.upsert(row, { onConflict: 'candidate_id' })
      : seen === null
        ? await table.insert(row).select(OWN).single()
        : await table.update(row).eq('candidate_id', candidateId).eq('updated_at', seen).select(OWN).maybeSingle();
    if (seen !== undefined && (error ? seen === null && error.code === '23505' : !saved)) {
      const { data: stands, error: standsError } = await supabase.from('academy_characterizations').select(OWN).eq('candidate_id', candidateId).maybeSingle();
      if (standsError) throw standsError;
      return NextResponse.json({
        error: 'The answers were changed by somebody else', code: 'characterization_changed',
        characterization: stands ? ownAnswers(stands as OwnRow) : null,
      }, { status: 409 });
    }
    if (error) {
      return isMissingTable(error)
        ? NextResponse.json({ error: 'Characterizations are not set up yet', tableMissing: true }, { status: 503 })
        : NextResponse.json({ error: 'Failed to save' }, { status: 500 });
    }
    const stored = saved ? ownAnswers(saved as OwnRow) : null;
    if (stored) limitations = stored.limitations;
    // Their coaches see it in "מחכה לך" (mockup c1) — one push each, replaced if answered again.
    try {
      const coaches = (await coachIdsOf(supabase, me.id, me.academy_coach_id)).filter((c) => c && c !== me.id);
      const cover = await coverersOf(supabase, me.id);
      await Promise.allSettled([...new Set([...coaches, ...cover.keys()])].map((coachId) => notifyAthlete({
        athleteId: coachId, kind: 'academy_questions_answered', actorAthleteId: me.id, ...(cover.has(coachId) ? { coverTo: cover.get(coachId) } : {}),
        copy: (locale) => asCoverer(locale, cover.has(coachId), academyQuestionsAnsweredCopy(locale, { name: me.name, days, weeklyKm })),
        url: cover.has(coachId) ? academyThreadUrl({ recipientIsStaff: true, traineeId: me.id }) : academySetupUrl(me.id), tag: `academy-questions-${me.id}`,
      })));
    } catch { /* the answers are saved; the message is best-effort */ }
    return NextResponse.json({ availableDays: days, weeklyKm, limitations, answered: true, ...(stored ? { updatedAt: stored.updatedAt } : {}) });
  } catch (err) {
    console.error('PUT /api/academy/characterization/self error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}
