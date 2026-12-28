import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { mayReadInquiries } from '@/lib/admin/inquiries-access';
import { INQUIRIES_CARD_FEATURE } from '@/lib/admin/inquiries-card';
import { isLeadRef } from '@/lib/admin/leads';
import { findInquiry, NotRead } from '@/lib/admin/leads-server';
import { isFeatureEnabled } from '@/lib/features/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const KINDS = ['call', 'message', 'note'] as const;

// POST /api/admin/leads/touch { leadRef, kind: call|message|note, note?, at? }
//
// An approver on the personal list `inquiries_access` only (lib/admin/inquiries-access.ts),
// never in view-as; a `u21:` ref only for whoever is shown those rows. The author is the
// verified caller — never a body field — so the log can't be written in somebody else's name.
//
// With `native_inquiries_card` on, whoever else is on the list may call and write too (./contact), so that is logged as
// well: a call or a message with no text, now, of a person their own list shows. The answer does not say the request's id.
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'view_as' }, { status: 403 });
    const db = createServerClient();
    const access = await mayReadInquiries(db, caller);
    const { level, youth } = access;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (level !== 'act') {
      const kind = body?.kind;
      const plain = (kind === 'call' || kind === 'message') && !(typeof body?.note === 'string' && body.note.trim());
      if (level === 'read' && plain && await isFeatureEnabled(INQUIRIES_CARD_FEATURE, caller.athleteId, db).catch(() => false)) {
        const lead = typeof body?.leadRef === 'string' ? await findInquiry(db, access, body.leadRef) : null;
        if (!lead) return NextResponse.json({ error: 'not found', code: 'no_such_inquiry' }, { status: 404 });
        const at = new Date().toISOString();
        const { error } = await db.from('lead_touches').insert({ lead_ref: lead.ref, kind, note: null, at, by_id: caller.athleteId });
        if (error) {
          console.error('leads touch insert failed', errorCode(error));
          return NextResponse.json({ error: 'Failed to record the touch' }, { status: 500 });
        }
        return NextResponse.json({ touch: { kind, at } });
      }
      return NextResponse.json({ error: 'forbidden', code: level === 'read' ? 'look_only' : 'not_on_list' }, { status: 403 });
    }

    const leadRef = body?.leadRef;
    const kind = body?.kind;
    if (!isLeadRef(leadRef)) return NextResponse.json({ error: 'leadRef must be signup:<id>, academy:<id> or u21:<id>' }, { status: 400 });
    if (typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind)) {
      return NextResponse.json({ error: 'kind must be call, message or note' }, { status: 400 });
    }
    if (!youth && /^u21:/i.test(leadRef)) return NextResponse.json({ error: 'forbidden', code: 'not_on_list' }, { status: 403 });
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 2000) || null : null;
    if (kind === 'note' && !note) return NextResponse.json({ error: 'A note needs text' }, { status: 400 });
    const atRaw = typeof body?.at === 'string' ? Date.parse(body.at) : NaN;
    const at = Number.isFinite(atRaw) ? new Date(atRaw).toISOString() : new Date().toISOString();

    const { data, error } = await db.from('lead_touches')
      .insert({ lead_ref: leadRef, kind, note, at, by_id: caller.athleteId })
      .select('id, lead_ref, kind, by_id, at, note')
      .single();
    if (error) {
      console.error('leads touch insert failed', errorCode(error));
      return NextResponse.json({ error: 'Failed to record the touch' }, { status: 500 });
    }
    return NextResponse.json({ touch: data });
  } catch (err) {
    console.error('Failed to record a lead touch:', errorCode(err));
    return NextResponse.json({ error: 'Failed to record the touch' }, { status: err instanceof NotRead ? 503 : 500 });
  }
}
