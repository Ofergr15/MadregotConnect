import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { notifyStaff } from '@/lib/notifications/staff';
import { closeRequestLines, listRequest } from '@/lib/account/request-line';
import { internalErrorBody } from '@/lib/api-error';
import { featureKnown } from '@/lib/features/server';

export const dynamic = 'force-dynamic';

/**
 * "Delete my account" — a REQUEST to admin, never a deletion (settings rev 3 Q5).
 *
 * Self only: the athlete comes from the verified session, never the body, so no
 * caller can file one for somebody else (this would otherwise be exactly the
 * "deletion driven by a body field" CLAUDE.md forbids). Routed through
 * `recipientsForKind('account_delete_request')` (admin by default, migration 193;
 * notifyStaff falls back to the hardcoded staff list while 193 is unapplied).
 * The admin carries it out with `select anonymise_athlete('<id>')`: the person's
 * identity goes, their rows in coach and club stats stay, anonymised.
 *
 * GET  → { request: { status, createdAt } | null, migrated, erasesEverything? }
 *   `erasesEverything`: true while a deletion in the app (POST api/account/delete) takes everything (`self_delete_everything`). Not sent
 *   when it does not, or is not known: the app then names more of what stays. It says nothing about this request, which staff carry out.
 * POST { reason? } → { request, already? } (idempotent: a pending one is returned as is, with `already: true`)
 *   `code`: `no_athlete` / `not_ready` = this account or server can't ask here (the website then asks as before)
 *   A new request is also a line in the report list (`feedback`), with no mail or push of its own.
 * DELETE → cancels a pending request.
 */
const SLA_DAYS = 7;

async function caller(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (!caller.athleteId) return { denied: NextResponse.json({ error: 'no athlete', code: 'no_athlete' }, { status: 403 }) };
  return { athleteId: caller.athleteId, email: caller.email || null };
}
const unmigrated = (e: { code?: string; message?: string } | null) => !!e && (e.code === '42P01' || /account_deletion_requests/.test(e.message || ''));
const shape = (r: { status: string; created_at: string } | null) => r ? { status: r.status, createdAt: r.created_at, slaDays: SLA_DAYS } : null;

export async function GET(request: Request) {
  const c = await caller(request);
  if (c.denied) return c.denied;
  const db = createServerClient();
  const { data, error } = await db.from('account_deletion_requests').select('status, created_at')
    .eq('athlete_id', c.athleteId).eq('status', 'pending').maybeSingle();
  if (unmigrated(error)) return NextResponse.json({ request: null, migrated: false });
  if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  const everything = await featureKnown('self_delete_everything', c.athleteId, db).catch(() => null);
  return NextResponse.json({ request: shape(data), migrated: true, ...(everything ? { erasesEverything: true } : {}) });
}

export async function POST(request: Request) {
  try {
    const c = await caller(request);
    if (c.denied) return c.denied;
    const body = await request.json().catch(() => ({}));
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) || null : null;
    const db = createServerClient();
    const existing = await db.from('account_deletion_requests').select('status, created_at')
      .eq('athlete_id', c.athleteId).eq('status', 'pending').maybeSingle();
    if (unmigrated(existing.error)) return NextResponse.json({ error: 'account_deletion_requests not migrated yet (193)', code: 'not_ready' }, { status: 503 });
    if (existing.data) return NextResponse.json({ request: shape(existing.data), already: true });
    const { data, error } = await db.from('account_deletion_requests')
      .insert({ athlete_id: c.athleteId, reason }).select('status, created_at').single();
    if (error?.code === '23505') { // sent twice at once: the other one is the open request, and it told the staff
      const { data: open } = await db.from('account_deletion_requests').select('status, created_at')
        .eq('athlete_id', c.athleteId).eq('status', 'pending').maybeSingle();
      if (open) return NextResponse.json({ request: shape(open), already: true });
    }
    if (error) throw error;
    const { data: who } = await db.from('athletes').select('name, email, groups!group_id(name)').eq('id', c.athleteId)
      .maybeSingle<{ name: string | null; email: string | null; groups: { name: string | null } | null }>();
    const name = who?.name || 'ללא שם';
    // Before the alert, which may be missed: a line in the list staff work from (lib/account/request-line).
    await listRequest(db, { athleteId: c.athleteId, name: who?.name ?? null, email: who?.email || c.email, group: who?.groups?.name ?? null });
    await notifyStaff({
      kind: 'account_delete_request',
      url: `/dashboard/settings?athlete=${c.athleteId}`,
      tag: `delete-request-${c.athleteId}`,
      category: 'management',
      actorAthleteId: c.athleteId,
      copy: (locale) => locale === 'en'
        ? { title: 'Account deletion request', body: `${name} asked to delete their account — handle within ${SLA_DAYS} days.` }
        : { title: 'בקשה למחיקת חשבון', body: `${name}: בקשה למחוק את החשבון — לטפל תוך ${SLA_DAYS} ימים.` },
    });
    return NextResponse.json({ request: shape(data) });
  } catch (err: unknown) {
    console.error('[account/delete-request] failed:', err);
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const c = await caller(request);
  if (c.denied) return c.denied;
  const db = createServerClient();
  const { data: cancelled, error } = await db.from('account_deletion_requests').update({ status: 'cancelled', handled_at: new Date().toISOString() })
    .eq('athlete_id', c.athleteId).eq('status', 'pending').select('id');
  if (unmigrated(error)) return NextResponse.json({ request: null, migrated: false });
  if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  if (cancelled?.length) await closeRequestLines(db, c.athleteId); // nothing was open: no line of theirs is touched
  return NextResponse.json({ request: null });
}
