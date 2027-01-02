import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { APP_DEFAULT_ON, CLOSED_FEATURES, defaultReaches, FEATURES, FEATURE_KEYS, OFFERED_FEATURE_KEYS, isAdminOnlyFeature, SERVER_READ_FEATURES } from '@/lib/features/flags';
import { featureResolutions } from '@/lib/features/server';
import { allowedScopeTypes } from '@/lib/features/flags';
import { callingAppBuild, heldForBuild } from '@/lib/features/app-build';

export const dynamic = 'force-dynamic';

// GET /api/features/me → { features: { feedback_pain: boolean }, manage: ScopeType[], catalog?: CatalogEntry[] }
// What THIS caller sees switched on, plus which scopes they may manage (for the
// staff screen's entry point). Fails closed: no row / no table = off.
// `catalog` (T93) is every key in FEATURES that is not closed (CLOSED_FEATURES) with its Hebrew label, so the native staged-rollout
// screen can list all flags, not only the ones it hard-codes. Only sent when `manage` is
// non-empty: a regular runner gets no catalog field at all.
interface CatalogEntry { key: string; label: string; defaultEnabled: boolean; adminOnly: boolean }

function featureCatalog(): CatalogEntry[] {
  return OFFERED_FEATURE_KEYS.map((key) => ({
    key,
    label: FEATURES[key].label,
    defaultEnabled: FEATURES[key].defaultEnabled,
    adminOnly: isAdminOnlyFeature(key),
  }));
}

export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) { denied.headers.set('Cache-Control', 'private, no-store'); return denied; }
  const db = createServerClient();
  const t0 = performance.now();
  // The enablement rows (in parts) and the athlete, side by side — was two reads per key, in series.
  let unread = !caller.athleteId;
  let readFailed = false;
  const resolved = caller.athleteId ? await featureResolutions(FEATURE_KEYS, caller.athleteId, db, (failed) => { unread = true; readFailed = failed; }) : null;
  const dbMs = performance.now() - t0;
  const features: Record<string, boolean> = {};
  const build = callingAppBuild(request.headers.get('user-agent'));
  // A staff switch that is on by DEFAULT is on only for the people its screen is for (DEFAULT_AUDIENCE); a row decides as is.
  for (const f of FEATURE_KEYS) {
    if (CLOSED_FEATURES.includes(f)) { features[f] = false; continue; }
    const r = resolved?.[f];
    // The app's own kill switches (S33): off only when a row says so, never because a read failed.
    if (!r?.source && APP_DEFAULT_ON.includes(f)) { features[f] = true; continue; }
    features[f] = !!r?.enabled && (!!r.source || defaultReaches(f, caller)) && !heldForBuild(f, r.source, build);
  }
  // The site waits with a shared picture while this one is not known (lib/share/full-route.ts), so "not read" is not "off".
  // The same for what it tells PostHog (lib/analytics/identity.ts): not known = by id only. These two only: every other key keeps its fallback.
  if (unread) { delete features.route_area_cut; delete features.analytics_id_only; }
  const manage = caller.isStaff || caller.isSuperUser
    ? allowedScopeTypes({ athleteId: caller.athleteId, role: caller.role, roles: caller.roles, isSuperUser: caller.isSuperUser })
    : [];
  if (!manage.length) for (const f of SERVER_READ_FEATURES) delete features[f];
  // Per caller with no Vary: any max-age lets iOS URLCache / a browser hand the previous
  // user's flags to the next one on a shared iPad (QA 24.11 Q24-1). Same as me/capabilities.
  const body = manage.length > 0 ? { features, manage, catalog: featureCatalog() } : { features, manage };
  // A failed read is an error by its status: the app keeps the switches it has saved, where a 200 with everything off took
  // their place, and the staff's screens with them. The same fallback is in the body for the website, which has none saved.
  return NextResponse.json(readFailed ? { error: 'The switches could not be read', code: 'unavailable', ...body } : body, {
    status: readFailed ? 503 : 200,
    headers: { 'Cache-Control': 'private, no-store', 'Server-Timing': `db;dur=${dbMs.toFixed(1)}` },
  });
}
