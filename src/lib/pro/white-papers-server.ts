import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { WHITE_PAPERS_FEATURE, WHITE_PAPERS_PDF_FEATURE } from '@/lib/pro/white-papers';

export type Db = ReturnType<typeof createServerClient>;

export const fail = (status: number, code: string, error?: string) =>
  NextResponse.json({ error: error ?? code, code }, { status });

export interface Who { caller: VerifiedCaller; isStaff: boolean; isManager: boolean; pdfOn: boolean }

/** Verified session + flag `pro_white_papers` for the caller (off → 404 `feature_off`). */
export async function whitePapersGate(request: Request): Promise<{ denied: Response } | { denied: null; who: Who; db: Db }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  const db = createServerClient();
  if (!(await isFeatureEnabled(WHITE_PAPERS_FEATURE, caller.athleteId, db))) {
    return { denied: fail(404, 'feature_off', 'not found') };
  }
  const pdfOn = await isFeatureEnabled(WHITE_PAPERS_PDF_FEATURE, caller.athleteId, db);
  return { denied: null, db, who: { caller, isStaff: !!caller.isStaff || !!caller.isSuperUser, isManager: isAcademyManager(caller), pdfOn } };
}

/** Upload and delete: staff or the academy manager, never while viewing-as. */
export function writerDenied(who: Who): Response | null {
  if (!who.isStaff && !who.isManager) return fail(403, 'staff_required', 'Staff access required');
  if (who.caller.viewingAsBy) return fail(403, 'view_as', 'Read-only while viewing as someone else');
  return null;
}
