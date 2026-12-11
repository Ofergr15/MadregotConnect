import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { readCappedJson } from '@/lib/public-sinks';
import {
  NATIVE_MIN_VERSION_KEY,
  parseNativeMinVersion,
  serializeNativeMinVersion,
} from '@/lib/native/min-version';

export const dynamic = 'force-dynamic';

// The native app's update gate, without a redeploy (r17). Admin only: a wrong minimum
// locks every phone on an older build out of the app, so this is as strict as maintenance
// mode (super user or the `admin` role, read off the verified session, never the body).
//
//   GET                               -> { gate: { minAppVersion?, softAppVersion?, updateUrl? } | null, updatedAt }
//   PUT { min?, soft?, updateUrl? }   -> { gate }    400 bad-min | bad-soft | bad-url | soft-below-min
//       Every field optional; an empty value clears it. All empty = the row says nothing and
//       GET /api/config falls back to the env (NATIVE_MIN_APP_VERSION).
//
// GET /api/config serves it with a 60 s CDN cache, so a change reaches phones within ~1 minute.

const MAX_BODY_BYTES = 2_048;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

async function adminOnly(request: Request): Promise<Response | null> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!(caller.isSuperUser || hasRole(caller, 'admin'))) return json({ error: 'Not authorized.', code: 'admin_required' }, 403);
  return null;
}

/** Numeric, part by part; missing parts are 0. */
function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export async function GET(request: Request) {
  const denied = await adminOnly(request);
  if (denied) return denied;
  const { data, error } = await createServerClient()
    .from('app_settings').select('value, updated_at').eq('key', NATIVE_MIN_VERSION_KEY).maybeSingle();
  if (error) return json({ error: 'failed' }, 500);
  const row = data as { value?: string; updated_at?: string } | null;
  return json({ gate: parseNativeMinVersion(row?.value ?? null), updatedAt: row?.updated_at ?? null });
}

export async function PUT(request: Request) {
  const denied = await adminOnly(request);
  if (denied) return denied;
  const read = await readCappedJson(request, MAX_BODY_BYTES);
  if (!read.ok) return json({ error: read.reason === 'too_large' ? 'too-large' : 'bad-body' }, read.reason === 'too_large' ? 413 : 400);
  const body = (read.body && typeof read.body === 'object' && !Array.isArray(read.body) ? read.body : {}) as Record<string, unknown>;
  const next = serializeNativeMinVersion({ min: body.min, soft: body.soft, updateUrl: body.updateUrl });
  if (!next.ok) return json({ error: next.error }, 400);
  const { minAppVersion, softAppVersion } = next.gate;
  // A soft version at or below the minimum would never show: refuse it rather than store a no-op.
  if (minAppVersion && softAppVersion && compareVersions(softAppVersion, minAppVersion) <= 0) {
    return json({ error: 'soft-below-min' }, 400);
  }
  const { error } = await createServerClient().from('app_settings')
    .upsert({ key: NATIVE_MIN_VERSION_KEY, value: next.value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) return json({ error: 'failed' }, 500);
  return json({ gate: Object.keys(next.gate).length ? next.gate : null });
}
