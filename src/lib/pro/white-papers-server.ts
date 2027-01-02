import { NextResponse } from 'next/server';
import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { hasRole } from '@/lib/auth/roles';
import { isFeatureEnabled } from '@/lib/features/server';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { isYouthNow } from '@/lib/youth/world';
import {
  CONTENT_FILES_BUCKET, SIGNED_URL_TTL_SEC, coverKindsOf, coverPath, type Cover, type WhitePaperRow, INCOMING_FOLDER, INCOMING_KEEP_MS, MAX_FILE_BYTES, incomingPath, WHITE_PAPERS_FEATURE, WHITE_PAPERS_PDF_FEATURE, WHITE_PAPERS_PUBLISHERS_KEY, publishAudiences, publishersFrom, type WhitePaperAudience,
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

/**
 * A file that was PUT straight to storage (POST /api/pro/white-papers/upload). Its real size is asked before it is read:
 * the address does not hold the sender to the size they named.
 */
export async function readIncoming(db: Db, uploadId: string): Promise<{ bytes: Uint8Array } | { refused: 'not_uploaded' | 'too_large' }> {
  const files = db.storage.from(CONTENT_FILES_BUCKET);
  const { data: found, error } = await files.list(INCOMING_FOLDER, { search: uploadId, limit: 1 });
  if (error) throw error;
  const size = found?.find((f) => f.name === uploadId)?.metadata?.size;
  if (typeof size !== 'number') return { refused: 'not_uploaded' };
  if (size > MAX_FILE_BYTES) return { refused: 'too_large' };
  const { data, error: readErr } = await files.download(incomingPath(uploadId));
  if (readErr) throw readErr;
  return { bytes: new Uint8Array(await data.arrayBuffer()) };
}

/** Best effort: a file left behind is never signed, and the next upload after a day removes it. */
export async function dropIncoming(db: Db, uploadId: string): Promise<void> {
  const { error } = await db.storage.from(CONTENT_FILES_BUCKET).remove([incomingPath(uploadId)]);
  if (error) console.error('[pro/white-papers] sent file left behind:', errorCode(error));
}

/** Files that were sent and never published. Only in the incoming folder; a failure never stops an upload. */
export async function sweepIncoming(db: Db, now = Date.now()): Promise<void> {
  const files = db.storage.from(CONTENT_FILES_BUCKET);
  const { data, error } = await files.list(INCOMING_FOLDER, { limit: 100, sortBy: { column: 'created_at', order: 'asc' } });
  const old = (data ?? []).filter((f) => f.created_at && now - Date.parse(f.created_at) > INCOMING_KEEP_MS).map((f) => incomingPath(f.name));
  const failed = error ?? (old.length ? (await files.remove(old)).error : null);
  if (failed) console.error('[pro/white-papers] old sent files not removed:', errorCode(failed));
}

/** The list's pictures by paper id. A name with no file behind it comes back without a link: that paper has no picture of that kind. */
export async function signCovers(db: Db, rows: Pick<WhitePaperRow, 'id' | 'file_mime'>[]): Promise<Map<string, Cover>> {
  const out = new Map<string, Cover>();
  const asked = rows.flatMap((r) => coverKindsOf(r.file_mime).map((kind) => ({ id: r.id, kind, path: coverPath(kind, r.id) })));
  if (!asked.length) return out;
  const { data, error } = await db.storage.from(CONTENT_FILES_BUCKET).createSignedUrls(asked.map((a) => a.path), SIGNED_URL_TTL_SEC);
  // The list still shows, without the chosen pictures.
  if (error) console.error('[pro/white-papers] signing covers failed:', errorCode(error));
  const links = new Map((data ?? []).filter((s) => s.path && s.signedUrl && !s.error).map((s) => [s.path as string, s.signedUrl]));
  for (const a of asked) {
    const url = links.get(a.path);
    if (url && !out.has(a.id)) out.set(a.id, { kind: a.kind, url });
  }
  return out;
}
