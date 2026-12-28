import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { lastAttempts, membersWithoutSource } from '@/lib/data-sources/no-source';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/no-source — staff-only. Approved, active members whose runs reach us from nowhere, and (admins only)
 * how their last try to connect ended.
 *
 *   { count, members: [{ id, name, joinedAt, lastAttempt: { provider, at, code, attempts } | null }] }
 *
 * All staff, like the lists that already tell a coach the same about the same members: entry-queue and people (name,
 * joined, no watch). Admins only: youth members, and `lastAttempt`, which no coach sees anywhere today. For a coach it is
 * null and the order does not hint at it. Opening it to coaches is the owner's decision.
 * `lastAttempt` is a time and a code (lib/data-sources/connect-failure.ts), never what the provider answered; null =
 * no failed try was RECORDED. Garmin tries are known only from the app's own Garmin sign-in page: website and
 * email + password tries are not recorded, nor is any try from before the recording started. A screen that draws this
 * must not say "never tried".
 * Admins: those who tried and failed first, latest first, then the newest members. Everyone else: by join date only.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    const admin = isAdminCaller(caller);
    const rows = (await membersWithoutSource(db)).filter((r) => admin || !r.youth);
    const attempts: Awaited<ReturnType<typeof lastAttempts>> = admin ? await lastAttempts(db, rows.map((r) => r.id)) : new Map();
    const members = rows
      .map((r) => ({ id: r.id, name: r.name, joinedAt: r.approved_at ?? r.created_at, lastAttempt: attempts.get(r.id) ?? null }))
      .sort((a, b) => (admin ? ms(b.lastAttempt?.at) - ms(a.lastAttempt?.at) : 0) || ms(b.joinedAt) - ms(a.joinedAt));
    return NextResponse.json({ count: members.length, members }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    console.error('[admin/no-source] read failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read members' }, { status: 500 });
  }
}

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);
