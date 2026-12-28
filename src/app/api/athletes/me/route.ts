import { awayFields } from '@/lib/athletes/away';
import { injuryStaffOnly } from '@/lib/athletes/away-server';
import { callerMaySeePain } from '@/lib/feedback/pain-server';
import { joiningApproval } from '@/lib/athletes/joined';
import { ownGroup } from '@/lib/athletes/own-group';
import { NextRequest, NextResponse } from 'next/server';
import { withServerTiming } from '@/lib/perf/server-timing';
import { readHrTraceSetting, writeHrTracePublic } from '@/lib/athletes/hr-trace-privacy';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { KIT_SIZE_FIELDS } from '@/lib/kit-sizes';
import { GARMIN_STOPPED_AFTER_DAYS, PROVIDER_HEALTH_COLUMNS_101, connectionState } from '@/lib/providers/health';
import { garminReconnect } from '@/lib/garmin/auth-backoff';
import { nameProblem, normalizeDisplayName } from '@/lib/names/latin';
import { historyImportStatus, readHistoryCursors, type HistoryImportStatus } from '@/lib/garmin/history-schedule';
import { israelToday, weekStartDayOf } from '@/lib/utils';
import { cleanHiddenList, readDefaultHidden, writeDefaultHidden } from '@/lib/athletes/default-hidden';
import { errorCode } from '@/lib/errors/swallowed';

/** Columns the select string pulls that the client's inferred row type doesn't carry. */
interface AthleteMeExtras {
  garmin_last_sync_at?: string | null;
  garmin_auth_failed_at?: string | null;
  strava_last_sync_at?: string | null;
  strava_auth_failed_at?: string | null;
  strava_enabled?: boolean | null;
  birth_date?: string | null;
  gender?: string | null;
  shoe_size?: string | null;
  phone?: string | null;
  discoverable?: boolean | null;
  week_start_day?: unknown;
  availability?: unknown;
  availability_set_by?: unknown;
  availability_since?: string | null;
  academy_pause_reason?: unknown;
}

export const dynamic = 'force-dynamic';

/** No such row: `.single()` found none, or the id is not a uuid. Any other error is a read that failed. */
const NO_ROW = new Set(['PGRST116', '22P02']);

const GENDERS = ['male', 'female'] as const;
type Gender = (typeof GENDERS)[number];

// shirt_size/phone (migration 061) may not be applied yet in every environment
// — degrade to the pre-061 column set instead of 404ing the whole route on a
// missing-column error (same "not migrated yet" tolerance as
// notification-prefs' 42703 check, just done as a retry here since this
// route's own shape doesn't have a dedicated 501 path).
// strava_enabled joins strava_auth/data_source here (all three landed together in
// migration 013) so one call can answer the whole "which watch is this athlete on"
// question. /dashboard/profile used to get that from GET /api/admin/athlete-source,
// which returns EVERY athlete's row — a whole-roster download to read four fields
// about yourself, on a screen an athlete opens constantly.
const CORE_COLUMNS = 'id, name, email, garmin_auth:has_garmin, strava_auth:has_strava, strava_enabled, data_source, onboarding_status, avatar_url, created_at, approved_at, birth_date, gender, shoe_size, group_id, groups!group_id(name)';
// The three non-shirt kit sizes (migration 100) ride the SAME degrade path: they
// are the newest columns here, so until 100 is pasted in they trip the 42703 /
// PGRST204 retry below and the route serves the pre-100 set instead of 404ing.
const PRE_100_COLUMNS = `${CORE_COLUMNS}, shirt_size, phone, discoverable`;
const PRE_101_COLUMNS = `${PRE_100_COLUMNS}, pants_size, tights_size, socks_size`;
const PRE_119_COLUMNS = `${PRE_101_COLUMNS}, ${PROVIDER_HEALTH_COLUMNS_101}`;
// Migration 119's week preference is now the newest column here, so it takes the
// first step of the degrade path — see the retry in GET. Same reason as every step
// below it: migrations are pasted by hand, so the deploy is live before the column
// exists and one missing column must not blank the whole profile screen.
const PRE_AWAY_COLUMNS = `${PRE_119_COLUMNS}, week_start_day`;
// Who is out, and until when (migrations 186 and 188), with the row: this call is on every screen.
const FULL_COLUMNS = `${PRE_AWAY_COLUMNS}, availability, availability_set_by, availability_since, academy_pause_reason`;

/**
 * Height and weight (migration 155), read and written on their own so that a database
 * without the columns degrades to "unset" and never touches the rest of the profile.
 * null = they could not be read. That is not "unset": an app that is told both are empty sends them back empty on its
 * next save, and they are gone.
 */
async function readBody(supabase: ReturnType<typeof createServerClient>, id: string): Promise<{ heightCm: number | null; weightKg: number | null } | null> {
  const { data, error } = await supabase.from('athletes').select('height_cm, weight_kg').eq('id', id).maybeSingle();
  if (error && error.code !== '42703' && error.code !== 'PGRST204') return null;
  if (error || !data) return { heightCm: null, weightKg: null };
  const row = data as { height_cm?: number | null; weight_kg?: number | string | null };
  return { heightCm: row.height_cm ?? null, weightKg: row.weight_kg == null ? null : Number(row.weight_kg) };
}
const numberIn = (v: unknown, lo: number, hi: number, step: number): number | null | undefined => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const n = Math.round(Number(v) / step) * step;
  return Number.isFinite(n) && n >= lo && n <= hi ? Number(n.toFixed(1)) : undefined;
};

/** `{ shirtSize: 'L', pantsSize: null, … }` from whichever columns the row carries. */
function kitSizesOf(row: Record<string, unknown>) {
  return Object.fromEntries(
    KIT_SIZE_FIELDS.map(k => [k.field, (row[k.column] as string) || null]),
  ) as Record<string, string | null>;
}

/**
 * The caller's own request to change pack that staff have not answered yet (POST /api/onboarding/group-change; one at
 * most, migration 189). null = nothing waits. undefined = not read (or before 189), and the answer leaves the field
 * out: the app keeps what it knew. Never the note, and never who decided.
 */
async function readOwnPackRequest(supabase: ReturnType<typeof createServerClient>, id: string): Promise<{ toGroupId: string; createdAt: string } | null | undefined> {
  try {
    const { data, error } = await supabase
      .from('group_change_requests').select('to_group_id, created_at').eq('athlete_id', id).eq('status', 'pending').maybeSingle();
    if (error) return undefined;
    return data ? { toGroupId: String(data.to_group_id), createdAt: String(data.created_at) } : null;
  } catch { return undefined; }
}

// GET /api/athletes/me?id=…
// Self-or-staff: this projection carries the athlete's email, phone and
// onboarding/provider state, so it isn't the public one (see
// src/lib/athletes/public-profile.ts). Ungated, `?id=<anyone>` returned any
// club member's contact details to an anonymous caller.
async function handleGET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id');
  if (!id) {
    return NextResponse.json({ error: 'id required' }, { status: 400 });
  }

  const { denied, caller } = await requireCallerForAthlete(req, id);
  if (denied) return denied;

  const supabase = createServerClient();
  // Only the member's own answer: not staff reading a member, and not an admin viewing the app as one.
  const packRequestRead = caller.athleteId === id && !caller.viewingAsBy ? readOwnPackRequest(supabase, id) : undefined;
  // The pending group change needs only the id: sent now (`.then` is what sends a
  // query builder), read below. A failed read is "nothing pending", as before.
  const pendingRead = supabase
    .from('athletes')
    .select('pending_group_id, pending_group_from')
    .eq('id', id)
    .maybeSingle()
    .then((r) => r, () => ({ data: null }));
  // The other side reads only need the id too: sent now with the row, awaited below —
  // they used to go out one after another after it (4 waves → 1 on this every-screen call).
  const hrTraceRead = readHrTraceSetting(supabase, id);
  const bodyRead = readBody(supabase, id);
  // Migration 193's read needs only the id too — it used to go out last, alone.
  const defaultHiddenRead = readDefaultHidden(supabase, id);
  // The cursor table is read whether or not this row turns out to hold a Garmin
  // credential, so it overlaps the row instead of waiting behind it; the answer is
  // only USED for a Garmin athlete, exactly as before.
  const cursorsRead = readHistoryCursors(supabase).then((c) => c, () => null);
  let { data, error } = await supabase.from('athletes').select(FULL_COLUMNS).eq('id', id).single();
  // '42703' = raw Postgres undefined_column; 'PGRST204' = PostgREST's own
  // schema-cache check rejecting an unknown column before SQL is generated
  // — observed for real (not just theoretical) on the discoverable rollout.
  if (error?.code === '42703' || error?.code === 'PGRST204') {
    ({ data, error } = await supabase.from('athletes').select(PRE_AWAY_COLUMNS).eq('id', id).single());
  }
  if (error?.code === '42703' || error?.code === 'PGRST204') {
    // Step down one migration at a time — otherwise, in the window before 101 is
    // applied, the profile screen would also stop showing the kit sizes, shirt size
    // and phone it has been showing since 100 and 061.
    ({ data, error } = await supabase.from('athletes').select(PRE_119_COLUMNS).eq('id', id).single());
    if (error?.code === '42703' || error?.code === 'PGRST204') {
      ({ data, error } = await supabase.from('athletes').select(PRE_101_COLUMNS).eq('id', id).single());
      if (error?.code === '42703' || error?.code === 'PGRST204') {
        ({ data, error } = await supabase.from('athletes').select(PRE_100_COLUMNS).eq('id', id).single());
        if (error?.code === '42703' || error?.code === 'PGRST204') {
          ({ data, error } = await supabase.from('athletes').select(CORE_COLUMNS).eq('id', id).single());
        }
      }
    }
  }

  // On a 404 the app also throws away its saved copy of the profile; on a 500 it keeps it.
  if (error && !NO_ROW.has(error.code)) {
    console.error('GET /api/athletes/me: the profile was not read:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to load the profile'), { status: 500 });
  }
  if (error || !data) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // Not read: an error, so the apps say "not loaded" and refuse a save, instead of a 200 with both empty.
  const bodyValues = await bodyRead;
  if (!bodyValues) return NextResponse.json({ error: 'Height and weight could not be read', code: 'body-unread' }, { status: 503 });

  // How far the scheduled backwards walk has got through this athlete's Garmin
  // past — the "we pulled everything" line on the connection card. Read here, on
  // the one call the profile screen already makes about itself, rather than from a
  // new endpoint: it is three fields about the caller's own row, and a route that
  // takes an athlete id is a route that has to be gated all over again.
  //
  // Skipped entirely without a Garmin credential, so a Strava-only athlete's
  // profile costs no extra read for a section they will never see.
  let historyImport: HistoryImportStatus = { state: 'none', oldest: null, imported: 0 };
  if (data.garmin_auth) {
    try {
      const cursors = await cursorsRead;
      if (!cursors) throw new Error('cursors unavailable');
      historyImport = historyImportStatus(cursors[data.id as string], true);
    } catch { /* bookkeeping — never fail the profile over it */ }
  }

  // A group change waiting for Saturday (#96, migration 125). Its own read, so a
  // database before 125 only loses this line and never the profile.
  let pendingGroup: { groupId: string; from: string } | null = null;
  try {
    const { data: p } = await pendingRead;
    if (p?.pending_group_id && p.pending_group_from) {
      pendingGroup = { groupId: p.pending_group_id, from: p.pending_group_from };
    }
  } catch { /* before 125 — nothing pending */ }

  // Migration 147's switch, read on its own for the same reason as the line above.
  // null until 147 is pasted — Settings hides the row rather than offer a dead switch.
  // null too when it was not read, and `hrTraceUnread` says so: an app that does not know the flag hides the row.
  const hrTrace = await hrTraceRead;
  const approvedAt = joiningApproval(data);

  // Already in the pack they asked for (moved by hand meanwhile): nothing is left to wait for.
  const asked = await packRequestRead;
  const packRequest = asked && asked.toGroupId === data.group_id ? null : asked;

  // Out, or a break ahead: said to the runner themself, and to staff without the kind of break unless they may know it.
  // Active says nothing. The switch is read only when there is something to say.
  const row = data as unknown as AthleteMeExtras;
  const away = row.availability === 'injured' || row.availability === 'paused'
    ? awayFields(row, israelToday(), {
      on: (await injuryStaffOnly(supabase, id)) === true,
      kind: !!(await callerMaySeePain(supabase, caller, id).catch(() => null)),
    }) : {};

  return NextResponse.json({
    athlete: {
      id: data.id,
      name: data.name,
      email: data.email,
      // perf S1: the caller's own group, so no screen downloads the feed to learn it.
      group: ownGroup(data as Parameters<typeof ownGroup>[0]),
      hasGarmin: !!data.garmin_auth,
      hasStrava: !!data.strava_auth,
      // hasGarmin/hasStrava only say a credential is STORED. These say whether it
      // still works — 'ok' | 'stale' | 'failed' | 'unknown' | 'none'. Kept beside
      // the booleans rather than replacing them because the connect buttons, the
      // source switch and the setup checklist all key off "is one stored".
      garminState: connectionState({
        hasAuth: !!data.garmin_auth,
        lastSyncAt: (data as unknown as AthleteMeExtras).garmin_last_sync_at,
        authFailedAt: (data as unknown as AthleteMeExtras).garmin_auth_failed_at,
        // R22 G1: Garmin is stamped by the cron runs or no runs, so 3 days unstamped is a stopped sync.
      }, Date.now(), GARMIN_STOPPED_AFTER_DAYS),
      garminLastSyncAt: (data as unknown as AthleteMeExtras).garmin_last_sync_at || null,
      // Task 94: what to tell a member whose credential Garmin refuses — reconnect, since when,
      // and when the sync will next try on its own (it backs off, lib/garmin/auth-backoff.ts).
      garminReconnect: garminReconnect(data as unknown as Parameters<typeof garminReconnect>[0], Date.now()),
      stravaState: connectionState({
        hasAuth: !!data.strava_auth,
        lastSyncAt: (data as unknown as AthleteMeExtras).strava_last_sync_at,
        authFailedAt: (data as unknown as AthleteMeExtras).strava_auth_failed_at,
      }),
      stravaLastSyncAt: (data as unknown as AthleteMeExtras).strava_last_sync_at || null,
      historyImport,
      // Same OR as /api/admin/athlete-source: a connected Strava account counts as
      // enabled even on a row that predates the flag.
      stravaEnabled: !!(data as unknown as AthleteMeExtras).strava_enabled || !!data.strava_auth,
      data_source: data.data_source || null,
      onboardingStatus: data.onboarding_status,
      avatarUrl: data.avatar_url || null,
      memberSince: data.created_at || null,
      // Only when it is the approval that let them in (lib/athletes/joined): the app counts training days from it, and
      // from memberSince when it is not here.
      ...(approvedAt ? { approvedAt } : {}),
      birthDate: (data as unknown as AthleteMeExtras).birth_date || null,
      gender: (data as unknown as AthleteMeExtras).gender || null,
      shoeSize: (data as unknown as AthleteMeExtras).shoe_size || null,
      ...kitSizesOf(data as unknown as Record<string, unknown>),
      phone: (data as unknown as AthleteMeExtras).phone || null,
      discoverable: (data as unknown as AthleteMeExtras).discoverable ?? true,
      // Which day this member's own week starts on (migration 119). Always one of
      // 0/1 on the way out, never null, so the screens can switch on it without
      // each one deciding what an absent value means.
      weekStartDay: weekStartDayOf((data as unknown as AthleteMeExtras).week_start_day),
      pendingGroup,
      ...(packRequest !== undefined ? { packRequest } : {}),
      hrTracePublic: hrTrace === 'unread' ? null : hrTrace,
      ...(hrTrace === 'unread' ? { hrTraceUnread: true as const } : {}),
      // Migration 193; null while unapplied or not read (the Privacy screen then hides the switches).
      defaultHiddenFields: await defaultHiddenRead,
      ...bodyValues,
      ...away,
    },
  });
}

// PUT /api/athletes/me { id, name, birthDate, gender, shoeSize, shirtSize,
//                        pantsSize, tightsSize, socksSize, phone, discoverable }
// Self-or-staff on `id` — the athlete themself from their profile screen, or
// staff editing a member from Settings > Personal Info. `id` used to be taken
// on trust from localStorage, which let anyone rewrite any athlete's name.
// Every field is optional so the form can save a partial edit.
// `name` is the one field that isn't purely personal-info — it's shown
// everywhere (headers, feed, leaderboards) and it is the key that matches a
// Strava profile to a roster row, so it is normalised and must be non-empty and
// Latin when present. See src/lib/names/latin.ts for why we ask rather than
// transliterate.
export async function PUT(req: NextRequest) {
  try {
    const body = await req.json();
    const { id, name, birthDate, gender, shoeSize, phone, discoverable, weekStartDay, hrTracePublic, defaultHiddenFields } = body;

    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }

    const { denied } = await requireCallerForAthlete(req, id);
    if (denied) return denied;

    if (gender !== undefined && gender !== null && !GENDERS.includes(gender)) {
      return NextResponse.json({ error: "gender must be 'male' or 'female'" }, { status: 400 });
    }
    // Validated off KIT_SIZE_FIELDS rather than four hand-written checks: these
    // lists are also a CHECK constraint, so an unvalidated value is not a 400 but a
    // 500 from the database. Socks use a different list from the garments, which is
    // exactly the mistake a copy-pasted check makes.
    for (const { field, options } of KIT_SIZE_FIELDS) {
      const v = body[field];
      if (v !== undefined && v !== null && v !== '' && !(options as readonly string[]).includes(v)) {
        return NextResponse.json({ error: `${field} must be one of ${options.join(', ')}` }, { status: 400 });
      }
    }
    // The roster is Latin-only and always has been in intent; this is where the
    // rule is actually enforced. `code` is what the UI switches its message on —
    // "can't be empty" and "English letters, please" are different asks.
    // 0 or 1 only, matching the CHECK in migration 119. Rejected here rather than
    // coerced: a 400 tells the caller the value was wrong, where silently writing
    // Monday for a 3 would look like the setting simply doesn't save.
    if (weekStartDay !== undefined && weekStartDay !== 0 && weekStartDay !== 1) {
      return NextResponse.json({ error: 'weekStartDay must be 0 (Sunday) or 1 (Monday)' }, { status: 400 });
    }

    const problem = name === undefined ? null : nameProblem(name);
    if (problem === 'empty') {
      return NextResponse.json({ error: 'name cannot be empty', code: problem }, { status: 400 });
    }
    if (problem === 'not-latin') {
      return NextResponse.json(
        { error: 'name must be written in English letters', code: problem },
        { status: 400 },
      );
    }

    const updates: Record<string, string | number | boolean | Gender | null> = {};
    if (name !== undefined) updates.name = normalizeDisplayName(name);
    if (birthDate !== undefined) updates.birth_date = birthDate || null;
    if (gender !== undefined) updates.gender = gender || null;
    if (shoeSize !== undefined) updates.shoe_size = (shoeSize && String(shoeSize).trim()) || null;
    for (const { field, column } of KIT_SIZE_FIELDS) {
      if (body[field] !== undefined) updates[column] = body[field] || null;
    }
    if (phone !== undefined) updates.phone = (phone && String(phone).trim()) || null;
    if (discoverable !== undefined) updates.discoverable = !!discoverable;
    if (weekStartDay !== undefined) updates.week_start_day = weekStartDay;

    const missingColumn = (e: { code?: string } | null) => e?.code === '42703' || e?.code === 'PGRST204';
    const supabase = createServerClient();
    // Migration 147's switch is written on its own, never inside `updates`: a database
    // before 147 rejects the column, and that must not cost the rest of the save.
    let hrTraceSaved: boolean | undefined;
    if (hrTracePublic !== undefined) {
      const res = await writeHrTracePublic(supabase, id, !!hrTracePublic);
      if (res === 'unmigrated' && Object.keys(updates).length === 0) {
        return NextResponse.json({ error: 'hr_trace_public not migrated yet (147)' }, { status: 503 });
      }
      if (res === 'error') throw new Error('hr_trace_public write failed');
      hrTraceSaved = res === 'ok';
    }
    // Migration 193's list, also written on its own for the same reason.
    let defaultHiddenSaved: string[] | undefined;
    if (defaultHiddenFields !== undefined) {
      const list = cleanHiddenList(defaultHiddenFields);
      if (!list) return NextResponse.json({ error: 'defaultHiddenFields must be a subset of calories, heart_rate, pace' }, { status: 400 });
      const res = await writeDefaultHidden(supabase, id, list);
      if (res === 'unmigrated' && Object.keys(updates).length === 0 && hrTracePublic === undefined) {
        return NextResponse.json({ error: 'default_hidden_fields not migrated yet (193)' }, { status: 503 });
      }
      if (res === 'error') throw new Error('default_hidden_fields write failed');
      if (res === 'ok') defaultHiddenSaved = list;
    }
    // Height and weight (155) on their own write: a database without the columns keeps
    // everything else saved, and the answer says so (bodySaved false).
    const heightCm = numberIn(body.heightCm, 100, 250, 1);
    const weightKg = numberIn(body.weightKg, 25, 250, 0.1);
    const saveBody = async (): Promise<boolean | undefined> => {
      if (heightCm === undefined && weightKg === undefined) return undefined;
      const bodyUpdate: Record<string, number | null> = {};
      if (heightCm !== undefined) bodyUpdate.height_cm = heightCm;
      if (weightKg !== undefined) bodyUpdate.weight_kg = weightKg;
      const { error: bodyError } = await supabase.from('athletes').update(bodyUpdate).eq('id', id);
      if (bodyError && !missingColumn(bodyError)) console.error('height/weight save failed:', errorCode(bodyError));
      return !bodyError;
    };

    if (Object.keys(updates).length === 0) {
      // Height or weight alone is a save too.
      const bodySaved = await saveBody();
      // The iOS contract (athletes.me.put) requires athlete.name on every 200, privacy-only saves included.
      const { data: own } = await supabase.from('athletes').select('name').eq('id', id).maybeSingle();
      return NextResponse.json({ athlete: { id, name: (own as { name: string | null } | null)?.name ?? null,
        ...(hrTracePublic !== undefined ? { hrTracePublic: !!hrTracePublic, hrTraceSaved } : {}), defaultHiddenFields: defaultHiddenSaved,
        ...(bodySaved !== undefined ? { ...(await readBody(supabase, id)), bodySaved } : {}) } });
    }
    // PRE_101, not FULL: this handler neither writes nor returns the connection
    // health timestamps, so naming them here would only add a fourth way for a
    // personal-info save to fail on a column it doesn't care about.
    let { data, error } = await supabase.from('athletes').update(updates).eq('id', id).select(PRE_101_COLUMNS).single();
    if (missingColumn(error)) {
      // 119 first — it is the newest column, and it is the only one in `updates`
      // that a pre-119 database will reject. Dropping it keeps the rest of a
      // personal-info save working in the window before the migration is pasted.
      const { week_start_day, ...pre119 } = updates as Record<string, unknown>;
      if (week_start_day !== undefined) {
        ({ data, error } = await supabase.from('athletes').update(pre119).eq('id', id).select(PRE_101_COLUMNS).single());
      }
    }
    if (missingColumn(error)) {
      // ── Two steps down, not one ───────────────────────────────────────────────
      // The newest columns are 100's three kit sizes, and there is a window between
      // this deploy and 100 being pasted into the SQL editor. Dropping straight to
      // CORE (as this did when 061 was the newest) would silently throw away a
      // shirt_size save for the whole of that window — the sheet would close, say
      // nothing, and the size would be gone. So: try without 100 first, and only
      // fall all the way back to pre-061 if THAT still fails.
      // week_start_day comes out here as well: if we got this far, the step above
      // already established the database is older than 119.
      const { pants_size, tights_size, socks_size, week_start_day: _wsd, ...pre100 } =
        updates as Record<string, unknown>;
      ({ data, error } = await supabase.from('athletes').update(pre100).eq('id', id).select(PRE_100_COLUMNS).single());
      if (missingColumn(error)) {
        const { shirt_size, phone: _phone, discoverable: _discoverable, ...coreUpdates } = pre100;
        ({ data, error } = await supabase.from('athletes').update(coreUpdates).eq('id', id).select(CORE_COLUMNS).single());
      }
    }

    if (error || !data) throw error || new Error('Update returned no row');

    const bodySaved = await saveBody();

    return NextResponse.json({
      athlete: {
        id: data.id,
        name: data.name,
        birthDate: (data as unknown as AthleteMeExtras).birth_date || null,
        gender: (data as unknown as AthleteMeExtras).gender || null,
        shoeSize: (data as unknown as AthleteMeExtras).shoe_size || null,
        ...kitSizesOf(data as unknown as Record<string, unknown>),
        phone: (data as unknown as AthleteMeExtras).phone || null,
        discoverable: (data as unknown as AthleteMeExtras).discoverable ?? true,
        ...(hrTraceSaved !== undefined ? { hrTracePublic: !!hrTracePublic, hrTraceSaved } : {}),
        ...(await readBody(supabase, id)),
        ...(bodySaved !== undefined ? { bodySaved } : {}),
      },
    });
  } catch (error) {
    console.error('Failed to update personal info:', errorCode(error));
    return NextResponse.json({ error: 'Failed to update personal info' }, { status: 500 });
  }
}

export const GET = withServerTiming(handleGET);
