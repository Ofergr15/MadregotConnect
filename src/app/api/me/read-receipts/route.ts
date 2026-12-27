import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { READ_RECEIPTS_PREF, readReceiptsOn } from '@/lib/chat-receipts';

export const dynamic = 'force-dynamic';

/**
 * GET/PUT /api/me/read-receipts — the caller's OWN "read receipts" switch (athletes.notification_prefs.readReceipts).
 * Self only, from the verified session; a view-as may read but not write. Missing = on.
 * `ready:false` = nowhere to keep it (the settings row hides).
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json({ ready: false, on: true });
  const { data, error } = await createServerClient().from('athletes').select('notification_prefs').eq('id', caller.athleteId).maybeSingle();
  if (error) return isMissingColumn(error) ? NextResponse.json({ ready: false, on: true }) : NextResponse.json({ error: 'read failed', code: 'internal' }, { status: 500 });
  if (!data) return NextResponse.json({ ready: false, on: true });
  return NextResponse.json({ ready: true, on: readReceiptsOn((data as { notification_prefs?: unknown }).notification_prefs) });
}

/** {on: boolean} → {ready, on}. Every other key of the saved object is kept as it was. */
export async function PUT(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json({ error: 'no athlete', code: 'bad_request' }, { status: 400 });
  if (caller.viewingAsBy) return NextResponse.json({ error: 'not while viewing as', code: 'view_as_read_only' }, { status: 403 });
  const body = (await request.json().catch(() => null)) as { on?: unknown } | null;
  const on = body?.on;
  if (typeof on !== 'boolean') return NextResponse.json({ error: 'on (boolean) required', code: 'bad_request' }, { status: 400 });
  const db = createServerClient();
  const { data, error } = await db.from('athletes').select('notification_prefs').eq('id', caller.athleteId).maybeSingle();
  if (error) return NextResponse.json({ error: isMissingColumn(error) ? 'not ready' : 'read failed', code: isMissingColumn(error) ? 'not_ready' : 'internal' }, { status: isMissingColumn(error) ? 501 : 500 });
  if (!data) return NextResponse.json({ error: 'no athlete', code: 'not_found' }, { status: 404 });
  const saved = { ...((data as { notification_prefs?: Record<string, unknown> | null }).notification_prefs ?? {}) };
  // ON = the key removed (missing = on); OFF = an explicit false.
  if (on) delete saved[READ_RECEIPTS_PREF]; else saved[READ_RECEIPTS_PREF] = false;
  const { error: e2 } = await db.from('athletes').update({ notification_prefs: saved }).eq('id', caller.athleteId);
  if (e2) return NextResponse.json({ error: 'save failed', code: 'internal' }, { status: 500 });
  return NextResponse.json({ ready: true, on });
}
