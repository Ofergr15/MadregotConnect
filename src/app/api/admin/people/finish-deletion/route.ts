import { NextResponse } from 'next/server';
import { reportChats } from '@/lib/account/chat-staff';
import { finishDeletion, lookAtDeletion, waitingDeletions, type RefusalCode } from '@/lib/account/deletion-finish';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const SAID: Record<RefusalCode, [status: number, text: string]> = {
  not_found: [404, 'החשבון לא נמצא.'],
  not_started: [409, 'אין כאן מחיקה עצמית שנקטעה אחרי שהכניסה לחשבון נסגרה. לא נמחק דבר.'],
  still_running: [409, 'המחיקה נגעה בחשבון בשעה האחרונה, ואולי היא עוד רצה. לא נמחק דבר. אפשר לנסות שוב בעוד שעה.'],
  in_use: [409, 'יש סימן שהחשבון עדיין בשימוש. לא נמחק דבר, וצריך בדיקה של הצוות הטכני.'],
  not_read: [503, 'חלק מהנתונים לא נקרא, ולכן לא ידוע מה נשאר. לא נמחק דבר. אפשר לנסות שוב.'],
};
const refuse = (r: { refused: RefusalCode; where?: string }) => {
  if (r.where) console.error('[people/finish-deletion] not read:', r.where);
  return NextResponse.json({ error: SAID[r.refused][1], code: r.refused, ...(r.where ? { where: r.where } : {}) }, { status: SAID[r.refused][0] });
};

const isKinds = (v: unknown): v is Record<string, number> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((n) => Number.isSafeInteger(n) && n >= 0);

/** Super user only, as themselves, and only with the switch of the whole club on. Not read = off. */
async function gate(request: Request): Promise<{ denied: Response } | { db: ReturnType<typeof createServerClient>; by: string | null }> {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied };
  if (!caller.isSuperUser || caller.viewingAsBy) return { denied: NextResponse.json({ error: 'Super user access required', code: 'super_user_required' }, { status: 403 }) };
  const db = createServerClient();
  if (!(await clubSwitchOn('deletion_finish', db))) return { denied: NextResponse.json({ error: 'not enabled', code: 'not_enabled' }, { status: 404 }) };
  return { db, by: caller.athleteId };
}

/**
 * GET /api/admin/people/finish-deletion → { waiting: [{ athleteId, since }] }: members' own deletions that were cut off more than an hour ago.
 * GET ?athleteId= → { items, kinds: { <table or kind>: number } }: what is left of that one. Numbers only, and nothing is changed.
 *   Not counted: the chats, which go with it only with SELF_DELETE_CHATS, and face templates at Amazon whose rows are gone.
 */
export async function GET(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const athleteId = new URL(request.url).searchParams.get('athleteId');
  if (athleteId === null) {
    const r = await waitingDeletions(g.db);
    return 'refused' in r ? refuse(r) : NextResponse.json(r);
  }
  const r = await lookAtDeletion(g.db, athleteId);
  return 'refused' in r ? refuse(r) : NextResponse.json(r.left);
}

/**
 * POST /api/admin/people/finish-deletion { athleteId, kinds } — finish that one deletion. There is no undo.
 * `kinds` is what the look answered, as it is; when one number is another one now: 409 `changed` with the new numbers, and nothing was deleted.
 * 200 { finished: true } only when every step answered and a second look found nothing. Else 500 `not_finished`: the request stays
 * open, and it can be sent again after another look.
 */
export async function POST(request: Request) {
  const g = await gate(request);
  if ('denied' in g) return g.denied;
  const b = (await request.json().catch(() => null)) as { athleteId?: unknown; kinds?: unknown } | null;
  if (typeof b?.athleteId !== 'string' || !isKinds(b.kinds)) return NextResponse.json({ error: 'athleteId and kinds required', code: 'bad_request' }, { status: 400 });
  const r = await finishDeletion(g.db, b.athleteId, b.kinds);
  if ('refused' in r) return refuse(r);
  if ('changed' in r) return NextResponse.json({ error: 'המספרים השתנו מאז הבדיקה. לא נמחק דבר.', code: 'changed', ...r.changed }, { status: 409 });
  await reportChats(g.db, b.athleteId.toLowerCase(), r.result); // nothing, unless the chats were asked for
  const said = `[people/finish-deletion] ${g.by} ${b.athleteId}: ${r.finished ? 'finished' : 'NOT finished'}`;
  if (r.finished) {
    console.log(said);
    return NextResponse.json({ finished: true });
  }
  console.error(said, r.failed.join(', '), JSON.stringify(r.left));
  return NextResponse.json({ error: 'המחיקה לא הושלמה. הבקשה נשארה פתוחה, ואפשר לבדוק שוב מה נשאר ולנסות שוב.', code: 'not_finished', failed: r.failed, left: r.left }, { status: 500 });
}
