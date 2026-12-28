import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { forLeader } from '@/lib/packs/leader-safe';
import { LINE_MAX, PACK_JOIN_PREF, readLine } from '@/lib/packs/welcome';
import { leadsPack, newcomers, sendWelcome, welcomeCopy, welcomeOn, welcomePack, type WelcomePack } from '@/lib/packs/welcome-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * The pack leader's "new in the pack" (Q11). Contract: docs/native-contracts/packs-newcomers.md.
 *  - GET   → who is new and not welcomed yet, and the text that goes out;
 *  - POST  { athleteId, line? } → the welcome, once per person and pack;
 *  - PATCH { notify } → the leader's own "tell me when somebody joins" (off by default).
 *
 * For the CURRENT leader of this pack (`pack_leaders`), and nobody else: staff who do not lead it get 403 like any runner.
 * Flag `pack_leader_welcome` (default off → 404). A failed read is a 500, never an empty list.
 */
type Db = ReturnType<typeof createServerClient>;
type Leader = { id: string; name: string; prefs: Record<string, unknown> };
const fail = (status: number, code: string) => NextResponse.json({ error: code, code }, { status });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Ctx = { params: Promise<{ id: string }> };

async function asLeader(request: Request, ctx: Ctx, write: boolean, run: (db: Db, pack: WelcomePack, leader: Leader) => Promise<Response>): Promise<Response> {
  try {
    const { id } = await ctx.params;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    // Somebody looking at the app as this leader sends nothing in their name.
    if (!caller.athleteId || !UUID_RE.test(id) || (write && caller.viewingAsBy)) return fail(403, 'forbidden');
    const db = createServerClient();
    if (!(await welcomeOn(db, caller.athleteId))) return fail(404, 'feature_off');
    if (!(await leadsPack(db, id, caller.athleteId))) return fail(403, 'forbidden');
    const [pack, me] = await Promise.all([
      welcomePack(db, id),
      db.from('athletes').select('name, notification_prefs').eq('id', caller.athleteId).maybeSingle(),
    ]);
    if (me.error) throw me.error;
    if (!pack || !me.data) return fail(404, 'not_found');
    const row = me.data as { name: string | null; notification_prefs: Record<string, unknown> | null };
    return await run(db, pack, { id: caller.athleteId, name: (row.name ?? '').trim(), prefs: row.notification_prefs ?? {} });
  } catch (err) {
    console.error(`${request.method} /api/packs/[id]/newcomers error:`, errorCode(err));
    return fail(500, 'internal');
  }
}

export async function GET(request: Request, ctx: Ctx) {
  return asLeader(request, ctx, false, async (db, pack, leader) => NextResponse.json(forLeader({
    pack: { id: pack.id, name: pack.name, groupIndex: pack.groupIndex },
    newcomers: await newcomers(db, pack.id, leader.id, Date.now()),
    text: welcomeCopy('he', { pack: pack.groupIndex, leader: leader.name, line: '' }),
    lineMax: LINE_MAX,
    notify: leader.prefs[PACK_JOIN_PREF] === true,
  }), { headers: { 'Cache-Control': 'private, no-store' } }));
}

export async function POST(request: Request, ctx: Ctx) {
  return asLeader(request, ctx, true, async (db, pack, leader) => {
    const body = await request.json().catch(() => null) as { athleteId?: unknown; line?: unknown } | null;
    if (typeof body?.athleteId !== 'string' || !UUID_RE.test(body.athleteId)) return fail(400, 'bad_request');
    const line = readLine(body.line);
    if (!line.ok) return fail(400, line.code);
    const result = await sendWelcome(db, { pack, leader, athleteId: body.athleteId, line: line.line, nowMs: Date.now() });
    if (result === 'sent') return NextResponse.json({ ok: true, athleteId: body.athleteId });
    return fail(result === 'not_known' ? 503 : 409, result);
  });
}

export async function PATCH(request: Request, ctx: Ctx) {
  return asLeader(request, ctx, true, async (db, _pack, leader) => {
    const body = await request.json().catch(() => null) as { notify?: unknown } | null;
    if (typeof body?.notify !== 'boolean') return fail(400, 'bad_request');
    const { error } = await db.from('athletes').update({ notification_prefs: { ...leader.prefs, [PACK_JOIN_PREF]: body.notify } }).eq('id', leader.id);
    if (error) throw error;
    return NextResponse.json({ notify: body.notify });
  });
}
