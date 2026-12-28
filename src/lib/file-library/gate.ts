import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAdminCaller } from '@/lib/auth/require-admin';
import { resolveClubScope, type FeatureKey } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';
import { NotSetUp, Refused } from './store';

/** Role admin or the super user, off the verified session; no write while viewing as somebody; then the club-wide switch. */
export async function adminSwitchGate(request: Request, feature: FeatureKey) {
  const { denied, caller } = await requireAdminCaller(request);
  if (denied) return { out: denied };
  if (caller.viewingAsBy && request.method !== 'GET') return { out: apiError(403, 'view_as_read_only', 'view_as_read_only') };
  const db = createServerClient();
  const { rows, failed } = await readClubEnablementRows([feature], db);
  if (failed) return { out: apiError(503, 'Not available now') };
  if (!resolveClubScope(feature, rows ?? [])) return { out: apiError(404, 'Not found') };
  return { out: null, db, me: caller.athleteId };
}
/** Every route of the library. */
export const filesGate = (request: Request) => adminSwitchGate(request, 'file_library');

export const answer = (body: object) => NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });

/** Not set up is said as such, and a failed read is never an empty library. */
export function trouble(what: string, err: unknown) {
  if (err instanceof NotSetUp) return NextResponse.json({ error: 'Not set up yet', code: 'not_set_up' }, { status: 503 });
  if (err instanceof Refused) return NextResponse.json({ error: err.code, code: err.code }, { status: err.status });
  console.error(`${what} failed:`, errorCode(err));
  return apiError(503, 'Not available now');
}

export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const bodyOf = async (request: Request): Promise<Record<string, unknown>> => {
  const body: unknown = await request.json().catch(() => null);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
};
/** A folder in a request: null or absent = the top; undefined = not an id. */
export const folderId = (v: unknown): string | null | undefined => (v == null || v === '' ? null : typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : undefined);
