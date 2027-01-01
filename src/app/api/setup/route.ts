import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { pushReach } from '@/lib/push';
import { approvedAppLink, askedBirthDate } from '@/lib/onboarding/app-link';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { KIT_SIZE_FIELDS } from '@/lib/kit-sizes';
import { SETUP_GATE_FOR_ALL, SETUP_GATE_SINCE } from '@/lib/setup/flag';
import { readJsonObject } from '@/lib/api/parse-body';

export const dynamic = 'force-dynamic';

/**
 * GET /api/setup[?preview=1] — what the required setup (components/setup/SetupGate) still
 * needs from the caller. Self only. `applicable` is false for the admin account, for
 * members who joined before SETUP_GATE_SINCE (they keep the feed's checklist) and while
 * the switch is off — except the super user's `?preview=1`, which sees it as a newcomer.
 * The device half (installed? a phone?) is the client's to add: only it knows.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (new URL(request.url).searchParams.get('app') === '1') return NextResponse.json({ link: await ownAppLink(caller.athleteId) });
  if (!caller.athleteId || (hasRole(caller, 'admin') && !caller.isSuperUser)) return NextResponse.json({ applicable: false });
  const preview = caller.isSuperUser && new URL(request.url).searchParams.get('preview') === '1';
  const db = createServerClient();
  const kit = KIT_SIZE_FIELDS.map((k) => k.column).join(', ');
  // One wave: the row and the push count together (this runs on every screen — the gate
  // and lib/setup/use-cohort both ask). `garmin_auth:has_garmin` reads the presence
  // column (migration 165), not the encrypted credential.
  const [{ data, error }, reach] = await Promise.all([
    db.from('athletes')
      .select(`created_at, garmin_auth:has_garmin, strava_auth:has_strava, birth_date, shoe_size, ${kit}, height_cm, weight_kg, notification_prefs`)
      .eq('id', caller.athleteId).maybeSingle(),
    pushReach([caller.athleteId], { anyStatus: true }),   // a browser or the iPhone app (S93)
  ]);
  // Devices not read: the step is not known to be missing, so nothing is asked for now.
  if (error || !data || !reach) return NextResponse.json({ applicable: false });
  const row = data as unknown as Record<string, unknown>;
  const fresh = SETUP_GATE_FOR_ALL && String(row.created_at || '') >= SETUP_GATE_SINCE;
  if (!fresh && !preview) return NextResponse.json({ applicable: false });

  const setup = ((row.notification_prefs as Record<string, unknown> | null)?.setup || {}) as { noWatch?: boolean; detailsConfirmedAt?: string; browserAt?: string };
  const asked = await askedBirthDate(db, caller.athleteId);
  return NextResponse.json({
    applicable: true,
    preview,
    garmin: !!row.garmin_auth,
    strava: !!row.strava_auth,
    noWatch: setup.noWatch === true,
    detailsConfirmed: typeof setup.detailsConfirmedAt === 'string' && !!setup.detailsConfirmedAt,
    // "Continue in the browser" on the install step — per account, because an iPhone's
    // home-screen app and its Safari tab do not share storage. Not "installed".
    browserChosen: typeof setup.browserAt === 'string' && !!setup.browserAt,
    push: reach.has(caller.athleteId),
    birthDate: (row.birth_date as string) || null,
    // What they gave on the sign-up form: under 21 keeps the website on the first step, as the approval mail does, and the date is
    // filled in for them on the details step while the account has none. They save it themselves.
    young: asked.under21,
    birthDateAsked: row.birth_date || caller.viewingAsBy ? null : asked.date,
    heightCm: row.height_cm == null ? null : Number(row.height_cm),
    weightKg: row.weight_kg == null ? null : Number(row.weight_kg),
    sizes: {
      shoeSize: (row.shoe_size as string) || null,
      ...Object.fromEntries(KIT_SIZE_FIELDS.map((k) => [k.field, (row[k.column] as string) || null])),
    },
  });
}

/**
 * GET /api/setup?app=1: the iPhone app's link, for the card on the website's first screen. Self only. Who may have it is
 * the approval mail's own rule (approvedAppLink: approved, not known to be under 21, asked on the site); null also for
 * whoever already has an iPhone signed in to the app, and when that could not be read.
 */
async function ownAppLink(athleteId: string | null | undefined): Promise<string | null> {
  if (!athleteId) return null;
  const db = createServerClient();
  const [link, phones] = await Promise.all([
    approvedAppLink(db, athleteId),
    db.from('athlete_devices').select('id').eq('athlete_id', athleteId).is('revoked_at', null).limit(1),
  ]);
  return link && !phones.error && !phones.data?.length ? link : null;
}

/**
 * PATCH /api/setup  { noWatch?: boolean, detailsConfirmed?: true, browser?: true } — "I have no
 * Garmin" passes the watch step; detailsConfirmed stamps detailsConfirmedAt ("הכל נכון" on the
 * details step, so it never asks again); browser stamps browserAt ("ממשיכים בדפדפן" on the
 * install step, so a reload does not bring the step back — the app is NOT marked installed). Kept in notification_prefs.setup, merged so every other key stays.
 */
export async function PATCH(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json({ error: 'no athlete' }, { status: 400 });
  const body = (await readJsonObject(request)) as { noWatch?: unknown; detailsConfirmed?: unknown; browser?: unknown };
  const confirm = body.detailsConfirmed === true;
  const browser = body.browser === true;
  if (typeof body.noWatch !== 'boolean' && !confirm && !browser) return NextResponse.json({ error: 'noWatch must be true or false' }, { status: 400 });
  const db = createServerClient();
  const { data, error } = await db.from('athletes').select('notification_prefs').eq('id', caller.athleteId).maybeSingle();
  if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  const prefs = ((data?.notification_prefs as Record<string, unknown> | null) || {});
  const setup: Record<string, unknown> = { ...((prefs.setup as Record<string, unknown>) || {}) };
  if (typeof body.noWatch === 'boolean') setup.noWatch = body.noWatch;
  if (confirm) setup.detailsConfirmedAt = new Date().toISOString();
  if (browser && !setup.browserAt) setup.browserAt = new Date().toISOString();
  const { error: upErr } = await db.from('athletes').update({ notification_prefs: { ...prefs, setup } }).eq('id', caller.athleteId);
  if (upErr) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  return NextResponse.json({ ok: true, noWatch: setup.noWatch === true, detailsConfirmed: !!setup.detailsConfirmedAt, browserChosen: !!setup.browserAt });
}
