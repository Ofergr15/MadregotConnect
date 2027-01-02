import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { intakeLines } from '@/lib/join/intake';
import { joinFlowOn } from '@/lib/join-flow/http';
import { leftAddresses, staffJoiner, webJoinerLines } from '@/lib/join-flow/joiner';
import { suggestGroup } from '@/lib/join/suggest-group';
import { lifecycleOn } from '@/lib/lifecycle/events';
import { isOldJoin } from '@/lib/lifecycle/extras';
import { errorCode } from '@/lib/errors/swallowed';
import { academyAdvice } from '@/lib/academy/recommend-place-server';
import { loadPackGoals } from './load';

export const dynamic = 'force-dynamic';

const PAGE_MAX = 200;

/**
 * GET /api/admin/join-requests — pending join requests, oldest first, each with the pack
 * its best time suggests (lib/join/suggest-group). Approvers only (`canApprove`, the same
 * gate as /api/admin/registrations/approve; off while viewing-as).
 *
 * Decide with POST /api/admin/join-requests/{id}/decision. Read-only.
 */
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.canApprove) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
  try {
    const db = createServerClient();
    const cols = 'id, email, full_name, group_id, created_at, intake';
    const pending = (select: string) =>
      db.from('signup_requests').select(select).eq('status', 'pending').order('created_at', { ascending: true }).limit(PAGE_MAX);
    let res = await pending(cols);
    // Before 131/158: no name, no intake — still a queue, just without suggestions.
    if (res.error && isMissingColumn(res.error)) res = await pending('id, email, group_id, created_at');
    if (res.error) throw res.error;
    const [groups, joinFlow, marksOld] = await Promise.all([loadPackGoals(db), joinFlowOn(db as never), lifecycleOn(db, auth.user.athleteId)]);
    // Not readable = no hint; the queue itself must not fail for it.
    const left = joinFlow
      ? leftAddresses((await db.from('signup_requests').select('notify_email').eq('status', 'pending').not('athlete_id', 'is', null).not('notify_email', 'is', null)).data)
      : new Set<string>();
    const rows = (res.data || []) as unknown as Array<{ id: string; email: string; full_name?: string | null; group_id: string | null; created_at: string; intake?: unknown }>;
    const suggestions = new Map(rows.map((r) => [r.id, suggestGroup(r.intake, groups)]));
    // Slower than every pack of the club: which pack of the academy, for whoever also runs it.
    const academy = [...suggestions.values()].some((s) => s.kind === 'academy') ? await academyAdvice(request) : null;
    return NextResponse.json({
      requests: rows.map((r) => ({
        id: r.id,
        email: r.email,
        fullName: r.full_name ?? null,
        requestedGroupId: r.group_id,
        createdAt: r.created_at,
        intake: [...webJoinerLines(r.intake), ...intakeLines(r.intake)],
        suggestion: suggestions.get(r.id),
        ...(academy && suggestions.get(r.id)?.kind === 'academy' ? { academyRecommendation: academy(r.intake) } : {}),
        // Approvers only, like this whole route: the birth date, the parent's phone, was the address proven.
        ...(joinFlow ? { joiner: staffJoiner(r.intake, r.email, left) } : {}),
        ...(marksOld ? { olderThan60Days: isOldJoin(r.created_at) } : {}),
      })),
      truncated: rows.length === PAGE_MAX,
    });
  } catch (err) {
    console.error('GET /api/admin/join-requests failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load join requests', code: 'internal' }, { status: 500 });
  }
}
