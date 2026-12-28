import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * GET /api/badges — the full badge catalog (seeded + admin-created), newest first.
 *
 * Staff only (owner 03.12, CLAUDE.md "Recorded exposure change"). It used to be a
 * public read, but it returns INACTIVE (unreleased) badges and their rule_type /
 * rule_params / created_by, and its only readers are the admin Badge Manager and
 * the native ניהול › rewards screen — no athlete-facing screen reads it (an
 * athlete's own badges come from /api/athletes/badges). Reads via the
 * service-role client since `badges` RLS (migration 059) only grants the service
 * role, not anon/authed.
 */
export async function GET(request: Request) {
  const denied = await requireStaff(request);
  if (denied) return denied;
  try {
    const supabase = createServerClient();
    const { data, error } = await supabase
      .from('badges')
      .select('id, code, name_he, name_en, description_he, description_en, icon, icon_url, rule_type, rule_params, created_by, active, created_at')
      .order('created_at', { ascending: false });

    if (error) throw error;

    return NextResponse.json({ badges: data || [] });
  } catch (error) {
    console.error('Failed to fetch badges:', errorCode(error));
    return NextResponse.json({ error: 'Failed to fetch badges' }, { status: 500 });
  }
}
