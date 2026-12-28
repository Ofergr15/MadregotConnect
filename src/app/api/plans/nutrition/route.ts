import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { authError, requireSession } from '@/lib/auth-session';
import { requireMember } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const PLAN_COLUMNS = 'id, coach_id, type, week_label, content, created_at';
// Newest first; one a week, so about four years of them.
const LIST_LIMIT = 200;

/** Staff-only: this is coach-authored content for the whole club. */
async function requireStaff(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }
  return null;
}

// GET - List all nutrition plans for the coach
export async function GET(request: Request) {
  try {
    // Members only (2026-12-02, docs/security/unauthenticated-writes-2026-12-02.md): the
    // coach's whole plan library, `select('*')`, was readable with no session.
    const denied = await requireMember(request);
    if (denied) return denied;
    const supabase = createServerClient();

    const { data: plans, error } = await supabase
      .from('plans')
      .select(PLAN_COLUMNS)
      .eq('coach_id', COACH_ID)
      .eq('type', 'nutrition')
      .order('created_at', { ascending: false })
      // One more than is shown: it says that there are older ones.
      .limit(LIST_LIMIT + 1);

    if (error) throw error;

    const rows = plans || [];
    return NextResponse.json({ plans: rows.slice(0, LIST_LIMIT), ...(rows.length > LIST_LIMIT ? { truncated: true } : {}) });
  } catch (error) {
    console.error('Failed to fetch nutrition plans:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to fetch nutrition plans' },
      { status: 500 }
    );
  }
}

// POST - Create a new nutrition plan
export async function POST(request: Request) {
  try {
    const denied = await requireStaff(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const body = await request.json();
    const { week_label, content } = body;

    if (!week_label || !content) {
      return NextResponse.json(
        { error: 'Week label and content are required' },
        { status: 400 }
      );
    }

    const { data: plan, error } = await supabase
      .from('plans')
      .insert({
        coach_id: COACH_ID,
        type: 'nutrition',
        week_label,
        content,
      })
      .select(PLAN_COLUMNS)
      .single();

    if (error) throw error;

    return NextResponse.json({ plan });
  } catch (error) {
    console.error('Failed to create nutrition plan:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to create nutrition plan' },
      { status: 500 }
    );
  }
}

// PUT - Edit a nutrition plan in place { id, week_label, content } -> { plan }
// The native staff editor's save (NutritionPlans.swift). Before this handler it got 405 and fell back
// to create-then-delete. Same staff gate as POST/DELETE; only the coach's nutrition rows can change.
export async function PUT(request: Request) {
  try {
    const denied = await requireStaff(request);
    if (denied) return denied;

    const body = await request.json().catch(() => null);
    const id = typeof body?.id === 'string' ? body.id : '';
    const { week_label, content } = body ?? {};
    if (!id) {
      return NextResponse.json({ error: 'Plan ID is required' }, { status: 400 });
    }
    if (!week_label || !content) {
      return NextResponse.json(
        { error: 'Week label and content are required' },
        { status: 400 }
      );
    }

    const supabase = createServerClient();
    const { data: plan, error } = await supabase
      .from('plans')
      .update({ week_label, content })
      .eq('id', id)
      .eq('coach_id', COACH_ID)
      .eq('type', 'nutrition')
      .select(PLAN_COLUMNS)
      .maybeSingle();

    if (error) throw error;
    if (!plan) {
      return NextResponse.json({ error: 'Plan not found' }, { status: 404 });
    }

    return NextResponse.json({ plan });
  } catch (error) {
    console.error('Failed to update nutrition plan:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to update nutrition plan' },
      { status: 500 }
    );
  }
}

// DELETE - Delete a nutrition plan
export async function DELETE(request: Request) {
  try {
    const denied = await requireStaff(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { error: 'Plan ID is required' },
        { status: 400 }
      );
    }

    const { error } = await supabase
      .from('plans')
      .delete()
      .eq('id', id)
      .eq('coach_id', COACH_ID)
      .eq('type', 'nutrition');

    if (error) throw error;

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to delete nutrition plan:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to delete nutrition plan' },
      { status: 500 }
    );
  }
}
