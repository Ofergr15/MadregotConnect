import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { ACCOUNT_JOIN_FEATURE, mayJoinAccounts } from '@/lib/admin/account-join';
import { compareAccounts, decideAccounts, joinErr, joinFailed, undoAccounts } from '@/lib/admin/account-join-server';
import { mayReadInquiries } from '@/lib/admin/inquiries-access';
import { SIGNUP_TWINS_FEATURE } from '@/lib/admin/signup-twins';
import { isFeatureEnabled } from '@/lib/features/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const maxDuration = 60;

type Gate = { no: Response } | { no: null; db: ReturnType<typeof createServerClient>; caller: VerifiedCaller; access: Awaited<ReturnType<typeof mayReadInquiries>> };

/** An admin or a super user, who also approves on the list of 'פניות'. Never while viewing as somebody. */
async function gate(request: Request): Promise<Gate> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { no: denied };
  const db = createServerClient();
  const access = await mayReadInquiries(db, caller);
  if (caller.viewingAsBy || access.level !== 'act' || !mayJoinAccounts(caller)) return { no: joinErr(403, 'forbidden') };
  const on = await Promise.all([SIGNUP_TWINS_FEATURE, ACCOUNT_JOIN_FEATURE].map((f) => isFeatureEnabled(f, caller.athleteId, db).catch(() => false)));
  return on.every(Boolean) ? { no: null, db, caller, access } : { no: joinErr(404, 'off') };
}

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const idOf = (v: unknown): string | null => { const s = typeof v === 'string' ? v.toLowerCase() : ''; return ID.test(s) ? s : null; };
const refOf = (v: unknown): string | null => { const s = typeof v === 'string' ? v.toLowerCase() : ''; return /^(signup|academy):/.test(s) && idOf(s.split(':')[1]) ? s : null; };

/**
 * GET /api/admin/account-join?ref=<sign-up>&member=<athlete id>: a sign-up and a member who may be one person, side by side: which account stays, and what
 * moves to it. An admin, with `native_mgmt_account_join` on. Never somebody under 21. Nothing is written.
 */
export async function GET(request: Request) {
  try {
    const g = await gate(request);
    if (g.no) return g.no;
    const q = new URL(request.url).searchParams;
    const [ref, member] = [refOf(q.get('ref')), idOf(q.get('member'))];
    if (!ref || !member) return joinErr(400, 'bad_request');
    return await compareAccounts(g.db, g.caller, g.access, ref, member);
  } catch (error) {
    return joinFailed('not compared', error);
  }
}

/**
 * POST /api/admin/account-join { ref, member, verdict: "joined", mark, mail: "kept" | "other" } → { ok, id, athleteId, runs }: the second account goes to
 * sleep, or the form is answered. { ref, member, verdict: "different" } → { ok, id }. Nothing is deleted and nothing is sent.
 */
export async function POST(request: Request) {
  try {
    const g = await gate(request);
    if (g.no) return g.no;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const [ref, member] = [refOf(body?.ref), idOf(body?.member)];
    const { verdict, mail } = body ?? {};
    if (!ref || !member || (verdict !== 'different' && (verdict !== 'joined' || (mail !== 'kept' && mail !== 'other')))) return joinErr(400, 'bad_request');
    return await decideAccounts(g.db, g.caller, g.access, { ref, member, verdict, mark: body?.mark, mail: mail === 'other' ? 'other' : 'kept' });
  } catch (error) {
    return joinFailed('not decided', error);
  }
}

/** DELETE /api/admin/account-join { id } → { ok }: the way back. 409: `too_late` (30 days), `changed` (an address or a connection changed since). */
export async function DELETE(request: Request) {
  try {
    const g = await gate(request);
    if (g.no) return g.no;
    const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
    const id = idOf(body?.id);
    return id ? await undoAccounts(g.db, g.caller, id) : joinErr(400, 'bad_request');
  } catch (error) {
    return joinFailed('not undone', error);
  }
}
