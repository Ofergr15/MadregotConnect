import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { internalErrorBody } from '@/lib/api-error';
import { COACH_ID } from '@/lib/constants';
import { invalidateShared, SHARED_TAGS } from '@/lib/cache/shared';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import {
  CONTENT_AUDIENCES, CONTENT_CATEGORIES, CONTENT_ITEMS_TABLE, CONTENT_KINDS, contentItemsOn, eventRowFor, fromRow,
  mayPublishTo, parseContentInput, toRow, type ContentAudience,
} from '@/lib/content/items';

export const dynamic = 'force-dynamic';

// GET  /api/content/items?audience=academy&kind=zoom&category=white_paper&limit=50 → { available: true, items } | { available: false, items: [] }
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
  const category = sp.get('category');
  const limitRaw = sp.get('limit');
  if (audience && !(CONTENT_AUDIENCES as readonly string[]).includes(audience)) return bad(`audience must be one of ${CONTENT_AUDIENCES.join(', ')}`);
  if (kind && !(CONTENT_KINDS as readonly string[]).includes(kind)) return bad(`kind must be one of ${CONTENT_KINDS.join(', ')}`);
  if (category && !(CONTENT_CATEGORIES as readonly string[]).includes(category)) return bad(`category must be one of ${CONTENT_CATEGORIES.join(', ')}`);
  const limit = limitRaw ? Number(limitRaw) : 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return bad('limit must be an integer 1–200');
  try {
    let q = db.from(CONTENT_ITEMS_TABLE).select('*');
    if (!who.isStaff) q = q.eq('audience', 'academy');
    else if (audience) q = q.eq('audience', audience);
    if (kind) q = q.eq('kind', kind);
    // Owner item 21: the white papers (migration 421). Before 421 the column is missing → nothing to list.
    if (category) q = q.eq('category', category);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(limit);
    if (error) {
      if (isMissingTable(error) || (category && isMissingColumn(error))) return NextResponse.json({ available: false, items: [] });
      throw error;
    }
    return NextResponse.json({ available: true, items: ((data || []) as Array<Record<string, unknown>>).map(fromRow) });
  } catch (err) {
    console.error('[content/items] GET failed:', err);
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
    const { data, error } = await db.from(CONTENT_ITEMS_TABLE).insert(toRow(input, who.athleteId)).select('*').single();
    if (error) {
      if (isMissingTable(error)) return unavailable();
      throw error;
    }
    let row = data as Record<string, unknown>;
    // A club-wide event / zoom goes on the existing calendar too. Best effort: the item stands either way.
    const eventRow = eventRowFor(input);
    if (eventRow) {
      const ev = await db.from('events').insert(eventRow).select('id').single();
      if (!ev.error && ev.data?.id) {
        const upd = await db.from(CONTENT_ITEMS_TABLE).update({ event_id: ev.data.id }).eq('id', row.id).select('*').single();
        if (!upd.error && upd.data) row = upd.data as Record<string, unknown>;
        invalidateShared(SHARED_TAGS.events);
      } else if (ev.error) {
        console.error('[content/items] calendar mirror failed:', ev.error.message);
      }
    }
    return NextResponse.json({ item: fromRow(row) }, { status: 201 });
  } catch (err) {
    console.error('[content/items] POST failed:', err);
    return NextResponse.json(internalErrorBody('Failed to save the content item'), { status: 500 });
  }
}
