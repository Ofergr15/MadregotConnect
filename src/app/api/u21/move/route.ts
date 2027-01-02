import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { assertU21ServerEnv } from '@/lib/u21/env-guard';
import { CONTACT_ID, contactClosed, contactErr, contactErrorCode, u21ContactSwitch } from '@/lib/u21/contact-server';
import { mayMoveToU21, moveBackFromU21, moveToU21 } from '@/lib/u21/move-server';

export const dynamic = 'force-dynamic';

async function handle(request: Request, kinds: readonly string[], run: (db: ReturnType<typeof createServerClient>, kind: string, id: string) => Promise<Response>) {
  try {
    const env = assertU21ServerEnv();
    if (env.denied) return env.denied;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!mayMoveToU21(caller)) return contactErr(403, 'forbidden');
    const db = createServerClient();
    const closed = contactClosed(await u21ContactSwitch(db));
    if (closed) return closed;
    const body = (await request.json().catch(() => null)) as { ref?: unknown } | null;
    const [kind, id, more] = typeof body?.ref === 'string' ? body.ref.split(':') : [];
    if (!kinds.includes(kind) || !CONTACT_ID.test(id ?? '') || more !== undefined) return contactErr(400, 'bad_request');
    return await run(db, kind, id.toLowerCase());
  } catch (error) {
    console.error('[u21/move] failed:', contactErrorCode(error));
    return contactErr(500, 'not_saved');
  }
}

/**
 * POST /api/u21/move { ref: "signup:<id>" | "academy:<id>" } → { ok, ref: "u21:<id>" }: one waiting applicant moves to the U21 track.
 * The academy manager and admins, while `u21_contact_only` is on. No account, mail, link or push.
 * 409: accepted, has_account, archived, decided, changed.
 */
export const POST = (request: Request) => handle(request, ['signup', 'academy'], (db, kind, id) => moveToU21(db, kind, id));

/** DELETE /api/u21/move { ref: "u21:<id>" } → { ok, ref }: back to the form they came from, while the request is still open. */
export const DELETE = (request: Request) => handle(request, ['u21'], (db, _kind, id) => moveBackFromU21(db, id));
