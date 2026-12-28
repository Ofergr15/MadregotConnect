import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { hasRole } from '@/lib/auth/roles';
import { isFeatureEnabled } from '@/lib/features/server';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { isYouthNow } from '@/lib/youth/world';
import {
  WHITE_PAPERS_FEATURE, WHITE_PAPERS_PDF_FEATURE, WHITE_PAPERS_PUBLISHERS_KEY, publishAudiences, publishersFrom, type WhitePaperAudience,
} from '@/lib/pro/white-papers';

export type Db = ReturnType<typeof createServerClient>;

export const fail = (status: number, code: string, error?: string) =>
  NextResponse.json({ error: error ?? code, code }, { status });

export interface Who { caller: VerifiedCaller; isAdmin: boolean; isStaff: boolean; isManager: boolean; pdfOn: boolean }

/**
 * Verified session + flag `native_white_papers` for the caller (off → 404 `feature_off`: the app draws no section).
 * A member under 21 gets the same 404: nobody has decided that they read these. Not known counts as under 21.
 */
export async function whitePapersGate(request: Request): Promise<{ denied: Response } | { denied: null; who: Who; db: Db }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  const db = createServerClient();
  const off = () => ({ denied: fail(404, 'feature_off', 'not found') });
  if (!(await isFeatureEnabled(WHITE_PAPERS_FEATURE, caller.athleteId, db))) return off();
  const isStaff = !!caller.isStaff || !!caller.isSuperUser;
  // The role or the mark, as lib/academy/u21 counts them; the role is already on the session.
  if (!isStaff && (!caller.athleteId || hasRole(caller, 'u21') || (await isYouthNow(db, caller.athleteId)))) return off();
  const pdfOn = await isFeatureEnabled(WHITE_PAPERS_PDF_FEATURE, caller.athleteId, db);
  return { denied: null, db, who: { caller, isAdmin: isAdminCaller(caller), isStaff, isManager: isAcademyManager(caller), pdfOn } };
}

/** Where this caller may publish and delete. Nowhere while viewing as somebody else. */
export async function publishTo(db: Db, who: Who): Promise<WhitePaperAudience[]> {
  if (who.caller.viewingAsBy) return [];
  if (who.isAdmin || (!who.isStaff && !who.isManager)) return publishAudiences(who, 'admin');
  const { data, error } = await db.from('app_settings').select('value').eq('key', WHITE_PAPERS_PUBLISHERS_KEY).maybeSingle<{ value: string | null }>();
  // A failed read never opens it: only an admin publishes.
  return publishAudiences(who, publishersFrom(error ? null : data?.value));
}

/** The refusal of a caller who publishes nowhere, or null. */
export function writerDenied(who: Who, to: WhitePaperAudience[]): Response | null {
  if (who.caller.viewingAsBy) return fail(403, 'view_as', 'Read-only while viewing as someone else');
  return to.length ? null : fail(403, 'staff_required', 'Admin access required');
}
