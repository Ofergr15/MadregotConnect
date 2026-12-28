import { NextResponse } from 'next/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { EASY_REFUSED } from '@/lib/plans/easy-week-refused';
import { EasyWeekRefused } from '@/lib/plans/easy-week-server';
import { LONGEST_SEARCH, mayOpenInjuredPack, readDaysHere, readOwn } from '@/lib/plans/injured-pack';
import { addToPack, injuredPackAdd, InjuredPackRefused, injuredPackPage, leaveBefore, PACK_SWITCH, publishPack, returnFromPack, saveDraft, sendAgain } from '@/lib/plans/injured-pack-server';
import { createServerClient } from '@/lib/supabase/server';
import { EasyNotRead } from '@/lib/watch/easy-hold';

/**
 * The staff page of several easy weeks (item 158), for club coaches and admins alone. Behind `injured_pack`, asked for the caller; off = 404. It stands
 * on the easy week of one runner (api/staff/easy-week) and its switch, and lists only club runners who are known to be 21 or older.
 *
 * GET -> InjuredPackPage · GET ?view=add&q= -> InjuredPackAdd (lib/plans/injured-pack-server). No part of the body, no pain, no reason in either.
 * POST { action: 'add', ids } · { action: 'leave', athleteId } · { action: 'draft', was, week, days, own }: nothing goes to a watch or to a person
 *      { action: 'publish', draftId, people, tell } · { action: 'return', athleteId, tell } · { action: 'send', athleteId }
 *   -> { page, … } and what was done: `published`, `returned`, `watch`. 500 'done_not_read' = it was done, and the page could not be read after it.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const say = (status: number, body: object): Response => NextResponse.json(body, { status, headers: NO_STORE });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AT_MOST = 60;
type Db = ReturnType<typeof createServerClient>;

const REFUSED: Record<InjuredPackRefused['code'], string> = {
  changed: 'מישהו אחר שינה את זה בינתיים. הדף עודכן, וכדאי לבדוק שוב.',
  not_offered: 'אי אפשר להכין כאן שבוע קל.',
  no_draft: 'אין טיוטה לפרסום.',
  week_closed: 'אי אפשר לשנות מכאן את השבוע הזה.',
  nobody: 'אין למי לפרסם.',
};

async function open(request: Request): Promise<{ stop: Response } | { stop?: undefined; db: Db; caller: VerifiedCaller }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { stop: denied };
  const db = createServerClient();
  if (!(await isFeatureEnabled(PACK_SWITCH, caller.athleteId, db))) return { stop: say(404, { error: 'not found', code: 'feature_off' }) };
  if (!mayOpenInjuredPack(caller)) return { stop: say(403, { error: 'Not yours', code: 'not_theirs' }) };
  return { db, caller };
}

const failed = (what: string, err: unknown): Response => {
  if (err instanceof InjuredPackRefused) return say(409, { error: err.code, message: REFUSED[err.code] });
  if (err instanceof EasyWeekRefused) return say(EASY_REFUSED[err.code][0], { error: err.code, message: EASY_REFUSED[err.code][1] });
  console.error(`[staff/injured-pack] ${what} failed:`, errorCode(err));
  return what === 'GET' || err instanceof EasyNotRead ? say(503, { error: 'Failed to read', code: 'not_read' }) : say(500, { error: 'failed', code: 'internal' });
};

export async function GET(request: Request) {
  try {
    const o = await open(request);
    if (o.stop) return o.stop;
    const asked = new URL(request.url).searchParams;
    if (asked.get('view') === 'add') return say(200, await injuredPackAdd(o.db, o.caller, (asked.get('q') ?? '').slice(0, LONGEST_SEARCH)));
    return say(200, await injuredPackPage(o.db, o.caller));
  } catch (err) {
    return failed('GET', err);
  }
}

const idsOf = (v: unknown): string[] | null => (Array.isArray(v) && v.length > 0 && v.length <= AT_MOST && v.every((x) => typeof x === 'string' && UUID.test(x)) ? [...new Set(v as string[])] : null);

export async function POST(request: Request) {
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  try {
    const o = await open(request);
    if (o.stop) return o.stop;
    const { db, caller } = o;
    if (caller.viewingAsBy) return say(403, { error: 'read-only while viewing as', code: 'view_as_read_only' });
    const by = caller.athleteId ?? caller.email ?? null;
    const athleteId = typeof body.athleteId === 'string' && UUID.test(body.athleteId) ? body.athleteId : null;
    const bad = () => say(400, { error: 'bad_input' });
    let did: object = {};
    switch (body.action) {
      case 'add': {
        const ids = idsOf(body.ids);
        if (!ids) return bad();
        await addToPack(db, caller, ids, by);
        break;
      }
      case 'leave': {
        if (!athleteId) return bad();
        await leaveBefore(db, athleteId);
        break;
      }
      case 'draft': {
        const days = readDaysHere(body.days);
        const own = readOwn(body.own);
        if (!days || !own || typeof body.week !== 'string' || Object.keys(own).some((id) => !UUID.test(id))) return say(400, { error: 'bad_input', message: 'צריך לבחור 3 או 4 ימים, ודקות לכל יום.' });
        await saveDraft(db, caller, { was: typeof body.was === 'string' ? body.was : null, week: body.week, days, own, by });
        break;
      }
      case 'publish': {
        const shown = idsOf(body.people);
        // Not said whether to tell them = not guessed.
        if (!shown || typeof body.draftId !== 'string' || typeof body.tell !== 'boolean') return bad();
        did = { published: await publishPack(db, caller, { id: body.draftId, shown, tell: body.tell, by }) };
        break;
      }
      case 'return': {
        if (!athleteId || typeof body.tell !== 'boolean') return bad();
        did = { returned: { athleteId, ...(await returnFromPack(db, caller, { athleteId, tell: body.tell, by })) } };
        break;
      }
      case 'send': {
        if (!athleteId) return bad();
        did = { watch: await sendAgain(db, caller, athleteId) };
        break;
      }
      default: return say(400, { error: 'unknown action' });
    }
    const page = await injuredPackPage(db, caller).catch((err) => { console.error('[staff/injured-pack] done, and not read after it:', errorCode(err)); return null; });
    return page ? say(200, { page, ...did }) : say(500, { error: 'failed', code: 'done_not_read', ...did });
  } catch (err) {
    return failed('POST', err);
  }
}
