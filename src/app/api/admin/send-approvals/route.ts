import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { errorCode } from '@/lib/errors/swallowed';
import { readHeld } from '@/lib/notifications/send-approval';
import { countedNow } from '@/lib/plan-builder/week-told-clock';
import { itemsOf } from '@/lib/notifications/send-approval-run';
import { ownerOnly } from '@/lib/notifications/send-approval-door';

export const dynamic = 'force-dynamic';

/**
 * The group sends that wait for the owner's approval, and those of the last three days (item 142).
 * GET → { items, at }. `at`: when it was read, for "not updated since" on the page. The owner only. Not read = 503, never an empty list.
 */
export async function GET(request: Request) {
  const who = await ownerOnly(request);
  if (who.denied) return who.denied;
  try {
    const db = createServerClient(), at = new Date().toISOString();
    return NextResponse.json({ items: itemsOf(await countedNow(db, await readHeld(db))), at }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    console.error('[send-approvals] GET failed:', errorCode(err));
    return NextResponse.json({ error: 'not_read', code: 'not_read' }, { status: 503 });
  }
}
