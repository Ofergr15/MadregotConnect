import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { internalErrorBody } from '@/lib/api-error';
import { COACH_ID } from '@/lib/constants';
import { invalidateShared, SHARED_TAGS } from '@/lib/cache/shared';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import {
  CONTENT_AUDIENCES, CONTENT_ITEMS_TABLE, CONTENT_KINDS, contentItemsOn, eventRowFor, fromRow,
  mayPublishTo, parseContentInput, toRow, type ContentAudience,
} from '@/lib/content/items';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET  /api/content/items?audience=academy&kind=zoom&limit=50 → { available: true, items } | { available: false, items: [] }
// POST /api/content/items { kind, title, body?, date?, startTime?, link?, audience, packId? } → { item }
//
// Roi 12.12 item 12, contract docs/native-contracts/content-items.md. Staff or the academy
// manager (resolveVerifiedCaller + isStaff / isAcademyManager); a manager who isn't staff reads
// and writes the academy audience only. Flag `content_items` (club scope, default off): off → 404.
// Before migration 407: GET answers { available: false }, POST 503.

const notFound = () => NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
const bad = (error: string) => NextResponse.json({ error, code: 'bad_request' }, { status: 400 });
const unavailable = () => NextResponse.json({ error: 'Content items not available yet', code: 'unavailable' }, { status: 503 });

async function gate(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, who: null };
  const who = { isStaff: !!caller.isStaff || !!caller.isSuperUser, isManager: isAcademyManager(caller), athleteId: caller.athleteId };
  if (!who.isStaff && !who.isManager) {
    return { denied: NextResponse.json({ error: 'Staff or academy manager access required', code: 'forbidden' }, { status: 403 }), who: null };
  }
  return { denied: null, who };
}

export async function GET(request: Request) {
  const { denied, who } = await gate(request);
  if (denied || !who) return denied!;
  const db = createServerClient();
  if (!(await contentItemsOn(db))) return notFound();
  const sp = new URL(request.url).searchParams;
  const audience = sp.get('audience');
  const kind = sp.get('kind');
  const limitRaw = sp.get('limit');
  if (audience && !(CONTENT_AUDIENCES as readonly string[]).includes(audience)) return bad(`audience must be one of ${CONTENT_AUDIENCES.join(', ')}`);
  if (kind && !(CONTENT_KINDS as readonly string[]).includes(kind)) return bad(`kind must be one of ${CONTENT_KINDS.join(', ')}`);
  const limit = limitRaw ? Number(limitRaw) : 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return bad('limit must be an integer 1–200');
  try {
    let q = db.from(CONTENT_ITEMS_TABLE).select('*');
    if (!who.isStaff) q = q.eq('audience', 'academy');
    else if (audience) q = q.eq('audience', audience);
    if (kind) q = q.eq('kind', kind);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(limit);
    if (error) {
      if (isMissingTable(error)) return NextResponse.json({ available: false, items: [] });
      throw error;
    }
    return NextResponse.json({ available: true, items: ((data || []) as Array<Record<string, unknown>>).map(fromRow) });
  } catch (err) {
    console.error('[content/items] GET failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load content items'), { status: 500 });
  }
}

export async function POST(request: Request) {
  const { denied, who } = await gate(request);
  if (denied || !who) return denied!;
  const db = createServerClient();
  if (!(await contentItemsOn(db))) return notFound();
  const parsed = parseContentInput(await request.json().catch(() => null));
  if (!parsed.ok) return bad(parsed.error);
  const input = parsed.input;
  if (!mayPublishTo(who, input.audience as ContentAudience)) {
    return NextResponse.json({ error: 'The academy manager publishes to the academy only', code: 'forbidden' }, { status: 403 });
  }
  try {
    if (input.packId) {
      const { data: pack } = await db.from('groups').select('id').eq('id', input.packId).eq('coach_id', COACH_ID).maybeSingle();
      if (!pack) return NextResponse.json({ error: 'Pack not found', code: 'not_found' }, { status: 404 });
    }
    // A club-wide event / zoom is on the calendar too, and its row comes first: an item of these with no event_id means that
    // its event was deleted (lib/academy/online), so one is never saved without it.
    const eventRow = eventRowFor(input);
    let eventId: string | null = null;
    if (eventRow) {
      const ev = await db.from('events').insert(eventRow).select('id').single();
      if (ev.error) throw ev.error;
      eventId = String(ev.data.id);
    }
    const { data, error } = await db.from(CONTENT_ITEMS_TABLE).insert({ ...toRow(input, who.athleteId), ...(eventId ? { event_id: eventId } : {}) }).select('*').single();
    if (error) {
      if (eventId) {
        // Nothing half-saved: the calendar row made a moment ago goes too.
        const undo = await db.from('events').delete().eq('id', eventId);
        if (undo.error) {
          console.error(`[content/items] event ${eventId} is on the calendar without its item:`, undo.error.message);
          invalidateShared(SHARED_TAGS.events);
        }
      }
      if (isMissingTable(error)) return unavailable();
      throw error;
    }
    if (eventId) invalidateShared(SHARED_TAGS.events);
    return NextResponse.json({ item: fromRow(data as Record<string, unknown>) }, { status: 201 });
  } catch (err) {
    console.error('[content/items] POST failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to save the content item'), { status: 500 });
  }
}
