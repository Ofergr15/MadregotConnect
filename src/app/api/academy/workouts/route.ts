import { NextResponse } from 'next/server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { authError, requireSession } from '@/lib/auth-session';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

/** Staff-only: this is coach-authored content for the whole club. */
async function requireStaff(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }
  return null;
}

/**
 * Academy workout library — reusable single-workout templates.
 * GET    → list the coach's saved workouts (newest first)
 * POST   → save a workout { name, workout }  (workout = ParsedWorkout JSON)
 * DELETE → remove one  ?id=xxx
 */
export async function GET(request: Request) {
  try {
    // Staff only, like POST/DELETE (2026-12-02, docs/security/unauthenticated-writes-2026-12-02.md):
    // the composer's workout library was readable with no session. Its one caller,
    // AcademyPlanComposer, is a staff screen whose save/delete were already staff-gated.
    const denied = await requireStaff(request);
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
    console.error('Academy workouts GET error:', error);
    return NextResponse.json({ error: 'Failed to read the workout library', code: 'server-error' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const denied = await requireStaff(request);
    if (denied) return denied;

    const body = await request.json();
    const { name, workout } = body;
    if (!name || !workout) {
      return NextResponse.json({ error: 'name and workout are required' }, { status: 400 });
    }

    const supabase = createServerClient();
    const { data, error } = await supabase
      .from('academy_workouts')
      .insert({ coach_id: COACH_ID, name, workout })
      .select('id, name, workout, created_at')
      .single();

    if (error) {
      console.error('Academy workouts POST error:', error);
      return NextResponse.json({ error: 'Failed to save workout' }, { status: 500 });
    }
    return NextResponse.json({ workout: data }, { status: 201 });
  } catch (error: any) {
    console.error('Academy workouts POST error:', error);
    return NextResponse.json(internalErrorBody('Failed to save workout'), { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const denied = await requireStaff(request);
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
      console.error('Academy workouts DELETE error:', error);
      return NextResponse.json({ error: 'Failed to delete workout' }, { status: 500 });
    }
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Academy workouts DELETE error:', error);
    return NextResponse.json(internalErrorBody('Failed to delete workout'), { status: 500 });
  }
}
