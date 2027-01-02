import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { mayReadInquiries } from '@/lib/admin/inquiries-access';
import { formReads } from '@/lib/admin/signup-answers';
import { SIGNUP_TWINS_FEATURE, TWIN_FIELDS, type TwinField } from '@/lib/admin/signup-twins';
import { compareTwins, decideTwins, twinErr, twinFailed, undoTwins } from '@/lib/admin/signup-twins-server';
import { isFeatureEnabled } from '@/lib/features/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

type Gate = { no: Response } | { no: null; db: ReturnType<typeof createServerClient>; caller: VerifiedCaller; access: Awaited<ReturnType<typeof mayReadInquiries>> };

/** Whoever approves and is on the list of 'פניות'. Never while viewing as somebody. */
async function gate(request: Request): Promise<Gate> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { no: denied };
  const db = createServerClient();
  const access = await mayReadInquiries(db, caller);
  if (access.level !== 'act') return { no: twinErr(403, 'forbidden') };
  if (!(await isFeatureEnabled(SIGNUP_TWINS_FEATURE, caller.athleteId, db).catch(() => false))) return { no: twinErr(404, 'off') };
  return { no: null, db, caller, access };
}

const REF = /^(signup|academy):[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const refOf = (v: unknown): string | null => { const s = typeof v === 'string' ? v.toLowerCase() : ''; return REF.test(s) ? s : null; };

/**
 * GET /api/admin/signup-twins?a=<ref>&b=<ref> — two sign-ups that may be of one person, side by side, and which of them may stay. An approver on the
 * list of 'פניות', with `native_mgmt_signup_twins` on. Never somebody under 21. Nothing is written.
 */
export async function GET(request: Request) {
  try {
    const g = await gate(request);
    if (g.no) return g.no;
    const q = new URL(request.url).searchParams;
    const [a, b] = [refOf(q.get('a')), refOf(q.get('b'))];
    if (!a || !b || a === b) return twinErr(400, 'bad_request');
    return await compareTwins(g.db, g.caller, g.access, formReads(g.caller), a, b);
  } catch (error) {
    return twinFailed('not compared', error);
  }
}

/**
 * POST /api/admin/signup-twins { keep, other, verdict: "merged", mark, take: [name|email|phone|pack] } → { ok, id, ref }: one form stays, the other is set
 * aside. { keep, other, verdict: "different" } → { ok, id }: the mark goes away. Nothing is deleted and nothing is sent.
 * 403 `academy_manager`; 409 `changed` (read the two again), `by_hand`; 503 `unavailable` (the SQL was not run).
 */
export async function POST(request: Request) {
  try {
    const g = await gate(request);
    if (g.no) return g.no;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const [keep, other] = [refOf(body?.keep), refOf(body?.other)];
    const take = body?.take ?? [];
    const verdict = body?.verdict;
    if (!keep || !other || keep === other || (verdict !== 'merged' && verdict !== 'different')
      || !Array.isArray(take) || take.some((f) => !(TWIN_FIELDS as readonly unknown[]).includes(f))) return twinErr(400, 'bad_request');
    return await decideTwins(g.db, g.caller, g.access, { keep, other, verdict, mark: body?.mark, take: take as TwinField[] });
  } catch (error) {
    return twinFailed('not decided', error);
  }
}

/** DELETE /api/admin/signup-twins { id } → { ok }: the way back. 409: `too_late` (30 days), `decided` (the one that stayed was let in or declined), `changed`. */
export async function DELETE(request: Request) {
  try {
    const g = await gate(request);
    if (g.no) return g.no;
    const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
    if (typeof body?.id !== 'string' || !REF.test(`signup:${body.id.toLowerCase()}`)) return twinErr(400, 'bad_request');
    return await undoTwins(g.db, g.caller, g.access, body.id.toLowerCase());
  } catch (error) {
    return twinFailed('not undone', error);
  }
}
