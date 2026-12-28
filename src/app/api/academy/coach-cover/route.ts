import { NextResponse } from 'next/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { createServerClient } from '@/lib/supabase/server';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { coverInTheWay, coverOfCoach, coversOn, refuseCover, refuseEnd, refuseReplace, asSaved, withCover, withoutCover, type CoachCover, type CoverRefusal, type ReplaceRefusal, type Replaces } from '@/lib/academy/coach-cover';
import { changeCovers, coveredTrainees, coverOn, lacksBirthDate, mayCover, readCovers, stayingWithCoach, whoMayCover, type CoverCandidate } from '@/lib/academy/coach-cover-server';
import { traineeCounts } from '@/lib/academy/cover-counts';
import { traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { COACH_ID } from '@/lib/constants';
import { apiError, internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';
import { readAllRows } from '@/lib/supabase/paginate';
import { israelToday } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const refuse = (status: number, error: string, code: string, more: object = {}) => NextResponse.json({ error, code, ...more }, { status });
const REFUSED: Record<CoverRefusal | ReplaceRefusal, [number, string]> = {
  bad_dates: [400, 'from and to must be days, in order, and not over yet'],
  too_long: [400, 'Too many days'],
  same_coach: [400, 'A coach cannot cover for themselves'],
  cover_is_away: [409, 'The covering coach is away on some of these days'],
  coach_is_covering: [409, 'This coach covers for somebody else on some of these days'],
  coach_has_cover: [409, 'This coach has a cover already'],
  cover_changed: [409, 'That cover was changed or ended since'],
};
const listed = (rows: Array<{ id: string; name: string | null }>) => rows.map((r) => ({ id: r.id, name: r.name ?? '' })).sort((a, b) => a.name.localeCompare(b.name));
// The other cover that is in the way, ids and days. Only whoever may set one gets it, and they read all of them anyway.
const shown = (c: CoachCover | null) => c && { coachId: c.coachId, byId: c.byId, from: c.from, to: c.to };
const failed = (what: string, err: unknown) => {
  console.error(`${what} /api/academy/coach-cover error:`, errorCode(err));
  return NextResponse.json(internalErrorBody(), { status: 500 });
};

/**
 * "A coach is away, another one covers" (lib/academy/coach-cover.ts). 404 while `coach_cover` is off (club scope).
 * Contract: docs/native-contracts/academy-coach-cover.md.
 *
 * GET (staff): `covers` = today's and future ones: all of them for whoever runs the academy, for a coach only those with
 * them in it. `covering` = the trainees the caller covers today, which is what the "covering" mark goes by on every list.
 * `coaches`, `coachesWithoutBirthDate` and `maySet` only for whoever runs the academy.
 * Each of those coaches has `trainees`, how many they have and in which track (cover-counts.ts). null = not read.
 * `?coachId=` (and `&byId=`), for who may set one: `staying`, the trainees of that coach who would not be in a cover, and how many would. null = not read.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await coverOn(db))) return apiError(404, 'not found', 'not_found');
    const me = caller.athleteId;
    const manager = isAcademyManager(caller);
    const today = israelToday();
    const [all, mine] = await Promise.all([readCovers(db), coveredTrainees(db, me)]);
    const covers = all.filter((c) => c.to >= today && (manager || (!!me && [c.coachId, c.byId].includes(me))));

    type Row = CoverCandidate & { id: string; name: string | null };
    const people = () => db.from('athletes').select('id, name, role, extra_roles, status, approved, is_youth, birth_date');
    const ids = [...new Set(covers.flatMap((c) => [c.coachId, c.byId]))];
    const { data, error } = manager ? await readAllRows<Row>((from, to) => people().eq('coach_id', COACH_ID).order('id').range(from, to)) : ids.length ? await people().in('id', ids) : { data: [], error: null };
    if (error) throw error;
    const rows = (data || []) as Row[];
    const nameOf = new Map(rows.map((r) => [r.id, r.name ?? '']));
    const active = new Set(coversOn(covers, today));
    const covering = new Map<string, { coachId: string; coachName: string; from: string; to: string; traineeIds: string[] }>();
    for (const [id, c] of mine) {
      const g = covering.get(c.coachId) ?? { coachId: c.coachId, coachName: nameOf.get(c.coachId) ?? '', from: c.from, to: c.to, traineeIds: [] };
      g.traineeIds.push(id);
      covering.set(c.coachId, g);
    }
    const maySet = manager && !caller.viewingAsBy;
    const q = new URL(request.url).searchParams;
    const forCoach = maySet ? q.get('coachId')?.trim() : '';
    // Only a coach who can be picked. `rows` is the whole club here: `maySet` is for a manager alone.
    const by = q.get('byId')?.trim();
    const byId = rows.some((r) => r.id === by && mayCover(r)) ? by : undefined;
    const staying = !forCoach ? {} : {
      staying: await stayingWithCoach(db, forCoach, byId).then((s) => ({ coachId: forCoach, count: s.staying, covered: s.covered, withoutBirthDate: listed(s.withoutBirthDate) }), (err: unknown) => {
        console.error('GET /api/academy/coach-cover who stays was not read:', errorCode(err));
        return null;
      }),
    };
    const countOf = !manager ? null : await traineeCounts(db).catch((err: unknown) => {
      console.error('GET /api/academy/coach-cover trainee counts were not read:', errorCode(err));
      return null;
    });
    const counted = (r: Row[]) => listed(r).map((c) => ({ ...c, trainees: countOf?.(c.id) ?? null }));
    return NextResponse.json({
      covers: covers.sort((a, b) => a.from.localeCompare(b.from)).map((c) => ({
        coachId: c.coachId, coachName: nameOf.get(c.coachId) ?? '', byId: c.byId, byName: nameOf.get(c.byId) ?? '', from: c.from, to: c.to, active: active.has(c),
      })),
      covering: [...covering.values()],
      ...(manager ? {
        maySet,
        coaches: counted(rows.filter(mayCover)),
        coachesWithoutBirthDate: counted(rows.filter(lacksBirthDate)),
      } : {}),
      ...staying,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    return failed('GET', err);
  }
}

/** Who may set and end a cover: an admin or an academy manager, as themselves. */
async function setter(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied };
  if (!isAcademyManager(caller)) return { denied: refuse(403, 'Academy manager access required', 'academy_manager_required') };
  if (caller.viewingAsBy) return { denied: refuse(403, 'Read-only while viewing as someone else', 'view_as') };
  const db = createServerClient();
  if (!(await coverOn(db))) return { denied: apiError(404, 'not found', 'not_found') };
  return { denied: null, caller, db };
}

/** `replaces` as it was sent: the cover that is changed, null when there is none, undefined when it can't be read. */
function replacesOf(v: unknown): Replaces | null | undefined {
  if (v == null) return null;
  const { byId, from, to } = v as Record<string, unknown>;
  return typeof byId === 'string' && typeof from === 'string' && typeof to === 'string' ? { byId, from, to } : undefined;
}

/** POST { coachId, byId, from, to, replaces? }: sets the cover. A coach who has one keeps it, unless `replaces` { byId, from, to } is that very one (refuseReplace). `from` in the past becomes today, but for a longer or shorter one of the same two that is on now. Nothing is sent to anybody. */
export async function POST(request: Request) {
  try {
    const g = await setter(request);
    if (g.denied) return g.denied;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const text = (k: string) => (typeof body?.[k] === 'string' ? (body[k] as string).trim() : '');
    const asked: CoachCover = { coachId: text('coachId'), byId: text('byId'), from: text('from'), to: text('to'), setBy: g.caller.athleteId, setAt: new Date().toISOString() };
    let cover = asked;
    if (!cover.coachId || !cover.byId) return apiError(400, 'coachId and byId are required', 'bad_request');

    const replaces = replacesOf(body?.replaces);
    if (replaces === undefined) return apiError(400, 'replaces must be { byId, from, to }', 'bad_request');

    const coaches = await whoMayCover(g.db, [cover.coachId, cover.byId]);
    if (!coaches.has(cover.byId)) return refuse(409, 'Only an academy coach can cover', 'cover_not_a_coach');
    if (!coaches.has(cover.coachId) && !(await traineeIdsOfCoach(g.db, cover.coachId, { orThrow: true })).length) {
      return refuse(409, 'Not an academy coach', 'not_a_coach');
    }
    const today = israelToday();
    let conflict: CoachCover | null = null;
    const no = await changeCovers<CoverRefusal | ReplaceRefusal>(g.db, (list) => {
      const no = refuseCover(asked, list, today);
      // A first day in the past would open what was written before anybody covered (asSaved). The answer says the day that was saved.
      cover = asSaved(asked, list, today);
      const had = no ? null : refuseReplace(cover, list, today, replaces);
      conflict = no ? coverInTheWay(asked, list, no) : had && coverOfCoach(list, cover.coachId, today);
      return no ?? had ?? withCover(list, cover, today);
    });
    if (no) return refuse(REFUSED[no][0], REFUSED[no][1], no, REFUSED[no][0] === 409 ? { conflict: shown(conflict) } : {});
    return NextResponse.json({ saved: true, coachId: cover.coachId, byId: cover.byId, from: cover.from, to: cover.to });
  } catch (err: unknown) {
    return failed('POST', err);
  }
}

/** DELETE ?coachId=&byId=&from=&to= : ends it now. Ending what is not there is done already. The last three are the cover that was seen: another one by now is not ended. Without them, whichever there is. */
export async function DELETE(request: Request) {
  try {
    const g = await setter(request);
    if (g.denied) return g.denied;
    const q = new URL(request.url).searchParams;
    const coachId = q.get('coachId')?.trim();
    if (!coachId) return apiError(400, 'coachId is required', 'bad_request');
    const named = ['byId', 'from', 'to'];
    const [byId, from, to] = named.map((k) => q.get(k)?.trim());
    const seen = byId && from && to ? { byId, from, to } : null;
    // Sent and empty is not "not sent": that would end whichever there is.
    if (!seen && named.some((k) => q.has(k))) return apiError(400, 'byId, from and to go together', 'bad_request');
    const today = israelToday();
    let conflict: CoachCover | null = null;
    const no = await changeCovers<ReplaceRefusal>(g.db, (list) => {
      const no = refuseEnd(list, coachId, today, seen);
      conflict = no && coverOfCoach(list, coachId, today);
      return no ?? withoutCover(list, coachId, today);
    });
    if (no) return refuse(REFUSED[no][0], REFUSED[no][1], no, { conflict: shown(conflict) });
    return NextResponse.json({ ended: true, coachId });
  } catch (err: unknown) {
    return failed('DELETE', err);
  }
}
