import { NextResponse } from 'next/server';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { isRemoved, REMOVED_NO_ACADEMY } from '@/lib/admin/entry-queue';

/**
 * Null, or the refusal for an account staff removed: every door of the app is closed to it, so a
 * "you're in" would be untrue. Bringing somebody back is a decision of its own, on the members screen.
 * A deleted account is not this case (nobody can bring it back) and answers as before.
 * 422: today's phones put words of their own on a 409 and a 404 here, and show `message` on this.
 */
export function removedAccountRefusal(row: { id: string; status?: string | null; email?: string | null }): Response | null {
  if (!isRemoved(row) || hasDeletedAddress(row)) return null;
  return NextResponse.json({ error: REMOVED_NO_ACADEMY, message: REMOVED_NO_ACADEMY, code: 'removed' }, { status: 422 });
}
