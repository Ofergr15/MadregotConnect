import { NextResponse } from 'next/server';
import { apiError, internalErrorBody } from '@/lib/api-error';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { invalidateShared, SHARED_TAGS } from '@/lib/cache/shared';
import { cancelPreview, eventCancelled, markCancelled, tellCancelled, type CancelledEvent, type CancelPreview } from '@/lib/events/cancelled';
import { effectiveStatus } from '@/lib/events/lifecycle';
import { rsvpClosed } from '@/lib/events/rsvp';
import { withEventRsvpLock } from '@/lib/events/rsvp-lock';
import { isFeatureEnabled } from '@/lib/features/server';
import { createServerClient } from '@/lib/supabase/server';
import { israelToday } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
// The message goes out before the answer.
export const maxDuration = 300;

const NO_STORE = { 'Cache-Control': 'private, no-store' };
type Ctx = { params: Promise<{ id: string }> };
/** How a press ended: one of these is there. `already` null = marked by somebody else a moment ago, and not read back. */
interface Turn { already?: CancelledEvent | null; stop?: Response; changed?: CancelPreview; mark?: CancelledEvent; ids?: string[] }
type EventRow = { id: string; name: string; date: string; end_date?: string | null; status?: string | null; publish_at?: string | null };

const answer = (event: EventRow, c: CancelledEvent | null, p?: CancelPreview) => NextResponse.json({
  event: { id: event.id, name: event.name, date: event.date },
  cancelled: c && { at: c.at, people: c.people, notTold: c.notTold },
  ...(p && { people: p.people, under21: p.under21, texts: p.texts, seen: p.seen }),
}, { headers: NO_STORE });

/** A code of this route's own. */
const refuse = (status: number, error: string, code: string, extra: object = {}): Response => NextResponse.json({ ...extra, error, code }, { status, headers: NO_STORE });

/** The caller and the event, or the answer that stops here. Off = the route is not there. */
async function open(request: Request, { params }: Ctx): Promise<{ stop: Response } | { stop?: undefined; db: ReturnType<typeof createServerClient>; event: EventRow; by: string | null }> {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { stop: denied };
  const db = createServerClient();
  if (!(await isFeatureEnabled('native_event_cancel', caller.athleteId, db).catch(() => false))) return { stop: apiError(404, 'Not found') };
  const { data, error } = await db.from('events').select('*').eq('id', (await params).id).maybeSingle();
  if (error) throw error;
  const event = data as EventRow | null;
  if (!event) return { stop: apiError(404, 'Event not found') };
  return { db, event, by: caller.athleteId ?? null };
}

/** Why there is nothing to cancel: nobody was invited yet, or it already took place. */
function refused(event: EventRow): Response | null {
  if (effectiveStatus(event, new Date()) !== 'published') return refuse(409, 'האירוע עוד לא פורסם, אין מה לבטל', 'not_published');
  return rsvpClosed({ date: event.date, end_date: event.end_date }, israelToday()) ? refuse(409, 'האירוע כבר הסתיים, אי אפשר לבטל אותו', 'event_over') : null;
}

const failed = (what: string, err: unknown) => {
  console.error(`${what} /api/events/[id]/cancel failed:`, errorCode(err));
  return NextResponse.json(internalErrorBody(), { status: 500, headers: NO_STORE });
};

/** R6-07, staff: how many would get the message and its exact words. Sends and changes nothing. Cancelled already: how that went. */
export async function GET(request: Request, ctx: Ctx) {
  try {
    const o = await open(request, ctx);
    if (o.stop) return o.stop;
    const already = await eventCancelled(o.db, o.event.id);
    if (already) return answer(o.event, already);
    return refused(o.event) ?? answer(o.event, null, await cancelPreview(o.db, o.event));
  } catch (err) { return failed('GET', err); }
}

/**
 * POST { seen } cancels it and tells those who were counted, once. The event, its page and its registrations stay.
 * 409 code `changed` with a new count and text: somebody registered or left, or the event was changed, since they were shown.
 * Cancelled already: the same answer as before, and nothing is sent.
 */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const o = await open(request, ctx);
    if (o.stop) return o.stop;
    const { db, event, by } = o;
    const body = (await request.json().catch(() => null)) as { seen?: unknown } | null;
    if (typeof body?.seen !== 'string') return apiError(400, 'seen is required');
    const stop = refused(event);
    // Counted and marked in the turn registrations take: nobody registers in between and is not told.
    const turn = await withEventRsvpLock(db, event.id, async (): Promise<Turn> => {
      const already = await eventCancelled(db, event.id);
      if (already) return { already };
      if (stop) return { stop };
      const preview = await cancelPreview(db, event);
      if (preview.seen !== body.seen) return { changed: preview };
      const mark: CancelledEvent = { at: new Date().toISOString(), by, people: preview.people, notTold: preview.people ? null : 0 };
      if (!(await markCancelled(db, event.id, mark))) return { already: await eventCancelled(db, event.id) };
      return { mark, ids: preview.ids };
    });
    if (!turn.ok) return refuse(503, 'אפשר לנסות שוב בעוד רגע', 'busy');
    const r = turn.value;
    if (r.stop) return r.stop;
    if (r.changed) {
      const { people, under21, texts, seen } = r.changed;
      return refuse(409, 'הרשימה או האירוע השתנו מאז. כדאי לבדוק שוב לפני הביטול.', 'changed', { people, under21, texts, seen });
    }
    const mark = r.mark;
    if (!mark) return answer(event, r.already ?? null);
    invalidateShared(SHARED_TAGS.events);
    // Marked: whatever happens to the message, a second press does not send it again.
    const done = r.ids?.length ? await tellCancelled(db, event, r.ids, mark).catch((err) => {
      console.error(`[events] ${event.id} is cancelled, its message was cut`, errorCode(err));
      return mark;
    }) : mark;
    return answer(event, done);
  } catch (err) { return failed('POST', err); }
}
