import { NextResponse } from 'next/server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { authError, requireSession } from '@/lib/auth-session';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { hasName, saveGuarded } from '@/lib/workouts/book-duplicates';
import { librarySwitchOn } from '@/lib/workouts/library';

export const dynamic = 'force-dynamic';

/** Staff-only: this is coach-authored content for the whole club. */
async function requireStaff(request: Request): Promise<{ denied: Response; by: null } | { denied: null; by: string | null }> {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth), by: null };
  if (!auth.user.isStaff) {
    return { denied: NextResponse.json({ error: 'Staff access required' }, { status: 403 }), by: null };
  }
  return { denied: null, by: auth.user.athleteId ?? null };
}

/**
 * Academy workout library — reusable single-workout templates.
 * GET    → list the coach's saved workouts (newest first)
 * POST   → save a workout { name, workout }  (workout = ParsedWorkout JSON). With the switch `workout_book_no_duplicates` for the caller
 *          also { saveAnyway? }, 201 with duplicatesChecked, 400 name_missing, 409 already_in_book | name_taken { existing: { id, name } }
 * DELETE → remove one  ?id=xxx
 */
export async function GET(request: Request) {
  try {
    // Staff only, like POST/DELETE (2026-12-02, docs/security/unauthenticated-writes-2026-12-02.md):
    // the composer's workout library was readable with no session. Its one caller,
    // AcademyPlanComposer, is a staff screen whose save/delete were already staff-gated.
    const { denied } = await requireStaff(request);
    if (denied) return denied;
    const supabase = createServerClient();
    const { data, error } = await supabase
      .from('academy_workouts')
      .select('id, name, workout, created_at')
      .eq('coach_id', COACH_ID)
      .order('created_at', { ascending: false });

    // Table not migrated yet → an empty library. Any other failure is an error, never "no workouts".
    if (error && isMissingTable(error)) return NextResponse.json({ workouts: [] });
    if (error) return NextResponse.json({ error: 'Failed to read the workout library', code: 'server-error' }, { status: 500 });
    return NextResponse.json({ workouts: data || [] });
  } catch (error: any) {
    console.error('Academy workouts GET error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to read the workout library', code: 'server-error' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { denied, by } = await requireStaff(request);
    if (denied) return denied;

    const body = await request.json();
    const { name, workout } = body;
    const supabase = createServerClient();
    // Item 159: compared with the other templates first. See docs/native-contracts/workouts-library.md.
    const guarded = await librarySwitchOn(supabase, 'workout_book_no_duplicates', by);
    if (guarded && workout && !hasName(name)) return NextResponse.json({ error: 'A workout needs a name', code: 'name_missing' }, { status: 400 });
    if (!name || !workout) {
      return NextResponse.json({ error: 'name and workout are required' }, { status: 400 });
    }

    const insert = async (id?: string) => await supabase
      .from('academy_workouts')
      .insert({ coach_id: COACH_ID, name, workout, ...(id ? { id } : {}) })
      .select('id, name, workout, created_at')
      .single();

    if (guarded) {
      const done = await saveGuarded<Record<string, unknown>>({ name, group: null, steps: workout.steps }, {
        shelf: 'academy-workouts',
        saveAnyway: body.saveAnyway === true,
        read: async () => {
          const rows = await fetchAllRows<{ id: string; name: string | null; workout: { steps?: unknown } | null }>((from, to) => supabase
            .from('academy_workouts').select('id, name, workout').eq('coach_id', COACH_ID).order('id').range(from, to));
          return { entries: rows.map(r => ({ id: String(r.id), name: String(r.name || ''), group: null, steps: r.workout?.steps })), complete: true };
        },
        insert,
      });
      if (done.outcome === 'saved') return NextResponse.json({ workout: done.row, duplicatesChecked: done.checked }, { status: 201 });
      if (done.outcome === 'already_in_book') return NextResponse.json({ error: 'This workout is in the library', code: 'already_in_book', existing: done.existing }, { status: 409 });
      if (done.outcome === 'name_taken') return NextResponse.json({ error: 'Another workout has this name', code: 'name_taken', existing: done.existing }, { status: 409 });
      console.error('Academy workouts POST error:', errorCode(done.outcome === 'error' ? done.error : done.outcome));
      return NextResponse.json({ error: 'Failed to save workout', code: 'server-error' }, { status: 500 });
    }

    const { data, error } = await insert();

    if (error) {
      console.error('Academy workouts POST error:', errorCode(error));
      return NextResponse.json({ error: 'Failed to save workout' }, { status: 500 });
    }
    return NextResponse.json({ workout: data }, { status: 201 });
  } catch (error: any) {
    console.error('Academy workouts POST error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to save workout'), { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const { denied } = await requireStaff(request);
    if (denied) return denied;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const supabase = createServerClient();
    const { error } = await supabase
      .from('academy_workouts')
      .delete()
      .eq('id', id)
      .eq('coach_id', COACH_ID);

    if (error) {
      console.error('Academy workouts DELETE error:', errorCode(error));
      return NextResponse.json({ error: 'Failed to delete workout' }, { status: 500 });
    }
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Academy workouts DELETE error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to delete workout'), { status: 500 });
  }
}
