import { NextResponse } from 'next/server';
import { israelToday } from '@/lib/utils';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { planInputsFrom, readCharacterization, type PlanInputs } from '@/lib/academy/characterization';
import { visibleTraineeIds } from '@/lib/academy/pairing-server';
import { surelyNotU21 } from '@/lib/academy/surely-adult';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * What the characterization call said, for the trainees a week is about to be pushed to.
 *
 *   GET /api/academy/plan-inputs?athleteIds=a,b,c  →  { inputs: { [athleteId]: PlanInputs }, notAsked?: [athleteId] }
 *
 * The composer is the only caller. It knows ATHLETES; the answers are keyed by CANDIDATE, because
 * they were recorded before the person had an account (`academy_characterizations.candidate_id`,
 * migration 111). `academy_candidates.athlete_id` is the join, and the funnel's own design note
 * is why it exists: "the row survives joining and becomes the trainee's history".
 *
 * ── WHY A SEPARATE ROUTE AND NOT A PARAMETER ON `characterization` ────────────────────────
 *
 * That route answers "the answers so far, or null" for ONE candidate and is written for the form
 * that is being filled in during the call — it returns the raw answers, including the coach's
 * private `fit` verdict on whether a stranger is worth taking on. This one answers a different
 * question for a list of athletes, and returns only `PlanInputs`: the subset that is an input to
 * a plan. The composer has no business receiving the verdict, and the form has no business
 * receiving somebody else's derived readiness.
 *
 * ── WHY IT NEVER 404s ────────────────────────────────────────────────────────────────────
 *
 * An athlete with no candidate row, a candidate with no characterization, and an unpasted
 * migration 111 are three different reasons for the same answer, and none of them is an error:
 * most of the club was never characterised, because the form is newer than the roster. So the
 * shape is a map of what IS known, and the caller's rule (see `plan-fit.ts`) is that an athlete
 * missing from it produces no findings at all rather than a default. Somebody past the most one
 * request looks up is in `notAsked`: to be asked about in another request, not "nothing known".
 *
 * STAFF ONLY, like the characterization route — the limitation field is somebody's injury. Not
 * manager-only: unlike the payments board, this is the coach's own working material for a
 * trainee they are writing a plan for.
 */

/** Trainees in one read. */
const PER_READ = 40;
/** Trainees in one request: the whole academy with room to spare, and about as many ids as fit in an address. */
const MAX_IDS = 200;

const COLUMNS =
  'candidate_id, goal_type, target_race, target_race_date, weekly_km, years_running, '
  + 'available_days, limitations, watch, pr_distance_m, pr_time_sec, fit, recorded_by, updated_at';

/** Israel's day of a stored time, or null when it isn't one. */
function dayOf(at: unknown): string | null {
  const time = typeof at === 'string' ? new Date(at) : null;
  return time && Number.isFinite(time.getTime()) ? israelToday(time) : null;
}

/**
 * Who recorded a form, as a first name. The column holds an address, and an address is never sent: one that nobody
 * matches is left out. A read that failed leaves the names out too, because the limitation itself must still arrive.
 */
async function recorderNames(supabase: ReturnType<typeof createServerClient>, emails: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!emails.length) return names;
  const { data, error } = await supabase.from('athletes').select('email, name').in('email', emails);
  if (error) {
    console.warn('GET /api/academy/plan-inputs: recorder names not read:', errorCode(error));
    return names;
  }
  for (const row of (data || []) as Array<{ email: string | null; name: string | null }>) {
    const first = (row.name || '').trim().split(/\s+/)[0];
    if (row.email && first) names.set(row.email.toLowerCase(), first);
  }
  return names;
}

/** Whose days and goal the trainee's page may show. Not known, or not read = not one of them; the answers still arrive. */
async function shownOnPage(supabase: ReturnType<typeof createServerClient>, athleteIds: string[]): Promise<Set<string>> {
  const shown = new Set<string>();
  try {
    for (let i = 0; i < athleteIds.length; i += PER_READ) {
      for (const id of await surelyNotU21(supabase, athleteIds.slice(i, i + PER_READ))) shown.add(id);
    }
  } catch (err) {
    console.warn('GET /api/academy/plan-inputs: showOnPage not read:', errorCode(err));
  }
  return shown;
}

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!(caller.isSuperUser || caller.isStaff)) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }
    // A coach composes for their own trainees; anyone else's ids are dropped. Trainees that were not read are an error:
    // an empty answer says that nobody has a limitation.
    const visible = await visibleTraineeIds(caller, request, { orThrow: true });

    const asked = [...new Set(
      (new URL(request.url).searchParams.get('athleteIds') || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean),
    )].filter(id => !visible || visible.has(id));
    const athleteIds = asked.slice(0, MAX_IDS);
    const rest = asked.length > MAX_IDS ? { notAsked: asked.slice(MAX_IDS) } : {};

    // An empty ask is an empty answer, not a 400: the composer fires this whenever the selection
    // changes, including the moment it is cleared.
    if (!athleteIds.length) return NextResponse.json({ inputs: {} });

    const supabase = createServerClient();

    // Israel's day, because `weeksToRace` is a countdown and the pure module refuses to read a
    // clock. Not the UTC date: between 00:00 and 03:00 Israel that is still yesterday. The
    // composer's own week comes from the same calendar (`planWeekStartOf`).
    const today = israelToday();

    const inputs: Record<string, PlanInputs> = {};
    /** Trainee → the address of whoever recorded a form with a limitation in it. */
    const recorders = new Map<string, string>();
    for (let i = 0; i < athleteIds.length; i += PER_READ) {
      const { data: candidates, error: candidateError } = await supabase
        .from('academy_candidates')
        .select('id, athlete_id')
        .in('athlete_id', athleteIds.slice(i, i + PER_READ));

      if (candidateError) {
        if (isMissingTable(candidateError)) return NextResponse.json({ inputs: {}, tableMissing: true });
        throw candidateError;
      }

      /** candidate_id → athlete_id. The characterizations come back keyed the other way. */
      const athleteOf = new Map<string, string>();
      for (const row of candidates || []) {
        const candidateId = String((row as { id?: unknown }).id ?? '');
        const athleteId = String((row as { athlete_id?: unknown }).athlete_id ?? '');
        if (candidateId && athleteId) athleteOf.set(candidateId, athleteId);
      }
      if (!athleteOf.size) continue;

      const { data: rows, error: characterizationError } = await supabase
        .from('academy_characterizations')
        .select(COLUMNS)
        .in('candidate_id', [...athleteOf.keys()]);

      if (characterizationError) {
        if (isMissingTable(characterizationError)) return NextResponse.json({ inputs: {}, tableMissing: true });
        throw characterizationError;
      }

      for (const row of rows || []) {
        const record = row as unknown as Record<string, unknown>;
        const athleteId = athleteOf.get(String(record.candidate_id ?? ''));
        if (!athleteId) continue;
        const answers = readCharacterization(record);
        inputs[athleteId] = planInputsFrom(answers, today);
        if (!answers.limitations) continue;
        inputs[athleteId].recordedByName = null;
        inputs[athleteId].answersUpdatedOn = dayOf(record.updated_at);
        if (answers.recordedBy?.includes('@')) recorders.set(athleteId, answers.recordedBy);
      }
    }

    const names = await recorderNames(supabase, [...new Set(recorders.values())]);
    for (const [athleteId, email] of recorders) {
      inputs[athleteId].recordedByName = names.get(email.toLowerCase()) ?? null;
    }

    for (const athleteId of await shownOnPage(supabase, Object.keys(inputs))) inputs[athleteId].showOnPage = true;

    return NextResponse.json({ inputs, ...rest });
  } catch (err) {
    console.error('GET /api/academy/plan-inputs error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read the plan inputs' }, { status: 500 });
  }
}
