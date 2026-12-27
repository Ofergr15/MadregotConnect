import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { notifyStaff } from '@/lib/notifications/staff';
import { availabilityChangeCopy } from '@/lib/notifications/copy';
import { neutralAvailabilityCopy } from '@/lib/notifications/neutral-push';
import { teammateHref } from '@/lib/athletes/profile-link';
import { setByForCaller, type Availability } from '@/lib/coach/attention';
import { internalErrorBody } from '@/lib/api-error';
import { logCode } from '@/lib/log-code';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { INJURY_NOT_THEIRS, INJURY_STAFF_ONLY, INJURY_WORDS, breakAsked, breakDays, breakFields, breakOf, breakText, settled, type Break } from '@/lib/athletes/away';
import { callerMaySeePain } from '@/lib/feedback/pain-server';
import { injuryStaffOnly } from '@/lib/athletes/away-server';
import { injuryAccess, type InjuryRight } from '@/lib/athletes/injury-right';

export const dynamic = 'force-dynamic';

const VALUES: Availability[] = ['active', 'injured', 'paused'];

/**
 * GET /api/athletes/[id]/availability: what is marked now, for the runner themself and for staff.
 * The same people as the write (the roster already tells staff); the kind of a break only to those who may see this
 * runner's pain. Switch off: 404. Not read: 503, never "active".
 * `injurySince`: the day (Israel) an injury was marked, to the runner and to whoever may mark one. `mayMark`: this caller may
 * mark or clear an injury here; not in the answer = no, also when it could not be read (lib/athletes/injury-right).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!mayActFor(caller, id)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const db = createServerClient();
    const staffOnly = await injuryStaffOnly(db, id);
    if (staffOnly === false) return NextResponse.json({ error: 'not_enabled' }, { status: 404 });
    const current = staffOnly ? await readCurrent(db, id) : null;
    if (!current || current.error) return NextResponse.json({ error: 'not_read', message: INJURY_WORDS.unreadOnly }, { status: 503 });
    if (!current.data) return NextResponse.json({ error: 'Athlete not found' }, { status: 404 });
    const now = settled(current.data, israelToday());
    const access = await injuryAccess(db, caller, id);
    const since = access?.sees && !viewingOwnOf(caller, id) && now.availability === 'injured' ? dayOf(now.availability_since) : null;
    const kind = !!now.break && !!(await callerMaySeePain(db, caller, id).catch(() => null));
    return NextResponse.json({
      availability: now.availability, setBy: now.availability === 'active' ? null : now.availability_set_by ?? null, ...answerOf(now, true, kind),
      ...(since ? { injurySince: since } : {}), ...(access?.right === 'may' && !caller.viewingAsBy ? { mayMark: true } : {}),
    });
  } catch (error) {
    console.error('[availability] read failed:', logCode(error));
    return NextResponse.json(internalErrorBody('Failed to load'), { status: 500 });
  }
}

/**
 * PUT /api/athletes/[id]/availability
 *   { availability: 'active' | 'injured' | 'paused', availabilityFrom?, availabilityUntil?, breakType? }
 *
 * Self-or-staff (mayActFor on the verified caller): the runner marks themself, or
 * a coach marks them (decision 2026-11-21). A teammate gets 403. Who set it is
 * derived from the caller — a body field is ignored. A runner's own change tells
 * staff through the routed kind `availability_change` (notifyStaff →
 * recipientsForKind, falling back to the admins before migration 186's seed).
 * 503 `migration_pending` until migration 186 adds the column.
 *
 * With `injury_staff_only` on for the runner (Ofer, 25.12) an injury is for staff: whoever is not
 * on staff may not mark one for themself, nor end one, a break included (403 `injury_staff_only`).
 * On staff it is whoever may see this runner's pain, and nobody for an under-21 (lib/athletes/injury-right): the rest
 * get 403 `injury_not_theirs`, the same for both. A break is for any of the staff, as before. It then takes its days
 * and its kind (lib/athletes/away): it ends by itself, and the answer carries them. Off: those three fields are
 * ignored, as before.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!mayActFor(caller, id)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as' }, { status: 403 });
  try {
    const body = await request.json().catch(() => ({}));
    const availability = body?.availability as Availability;
    if (!VALUES.includes(availability)) {
      return NextResponse.json({ error: 'availability must be active, injured or paused' }, { status: 400 });
    }
    const byIdentity = setByForCaller(caller.athleteId, id);
    const db = createServerClient();
    const today = israelToday();
    // The value that is already there: the days are counted from the first time, and staff know.
    const [current, staffOnly] = await Promise.all([readCurrent(db, id), injuryStaffOnly(db, id)]);
    const now = current.data ? settled(current.data, today) : null;
    const staff = caller.isStaff || caller.isSuperUser;
    const asked = breakAsked(availability === 'paused' ? body : null, today);

    if (staffOnly && !current.error && !current.data) return NextResponse.json({ error: 'Athlete not found' }, { status: 404 });
    // Whose injury it is to mark or clear. Asked before anything is written: a break ends an injury too.
    const right = staffOnly ? (await injuryAccess(db, caller, id))?.right ?? null : null;
    const touches = !current.error && (availability === 'injured') !== (now?.availability === 'injured');
    if (staffOnly !== false && touches && right !== 'may') return refusal(right, availability);
    // Whether there is an injury is not known, nor a break whose days would stay behind: nothing is written over them.
    if (staffOnly !== false && current.error) return NextResponse.json({ error: 'not_read', message: INJURY_WORDS.unread }, { status: 503 });
    // Saved without its days, a break would never end.
    if (staffOnly === null && asked.asked) return NextResponse.json({ error: 'not_read', message: INJURY_WORDS.unread }, { status: 503 });
    if (staffOnly && asked.asked && 'error' in asked) return NextResponse.json({ error: asked.error }, { status: 400 });

    const setBy = staffOnly && staff ? 'coach' : byIdentity;
    const wanted: Break | null = staffOnly && asked.asked && 'value' in asked
      // Before its first day they are as they were: what was known of when they came back is kept for until then.
      ? { ...asked.value, back: now?.break && today < now.break.from ? now.break.back ?? null : now?.availability === 'active' ? now.availability_since ?? null : null }
      : null;
    // Theirs, or just said by whoever asks: other staff may not be of those who may know what kind of break it is.
    const kind = byIdentity === 'self' || !!wanted;
    const same = !!now && now.availability === availability && !(now.availability === 'active' && now.break)
      && (!wanted || (now.break?.type === wanted.type && now.break.from === wanted.from && now.break.until === wanted.until));
    if (now && same) {
      return NextResponse.json({ availability, setBy: now.availability === 'active' ? null : now.availability_set_by ?? null, ...answerOf(now, staffOnly, kind) });
    }
    // A break that had not begun and is called off: they were running all along, so nothing was missed and nobody came back.
    const calledOff = !!now?.break && now.availability === 'active' && availability === 'active';
    // Whatever comes instead of a break with days leaves nothing of them behind.
    const reason = wanted ? { academy_pause_reason: breakText(wanted) } : breakOf(current.data?.academy_pause_reason) ? { academy_pause_reason: null } : {};
    let write = db
      .from('athletes')
      .update({
        availability,
        availability_set_by: availability === 'active' ? null : setBy,
        availability_since: calledOff ? now.availability_since ?? null : new Date().toISOString(),
        ...reason,
      })
      .eq('id', id);
    // Marked injured since it was read above: that stays, for whoever may not clear it.
    if (staffOnly && right !== 'may' && availability !== 'injured') write = write.neq('availability', 'injured');
    const { data, error } = await write
      .select('id, name, avatar_url, availability, availability_set_by')
      .maybeSingle();
    if (error) {
      if (/availability/.test(error.message || '')) {
        return NextResponse.json({ error: 'migration_pending', details: 'migration 186 not applied' }, { status: 503 });
      }
      return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
    }
    if (!data) {
      if (staffOnly && right !== 'may' && (await readCurrent(db, id)).data?.availability === 'injured') return refusal(right, availability);
      return NextResponse.json({ error: 'Athlete not found' }, { status: 404 });
    }

    if (byIdentity === 'self' && !calledOff) {
      await notifyStaff({
        kind: 'availability_change',
        // The runner it is about (was /dashboard, which names nobody).
        url: teammateHref(id) ?? '/dashboard',
        tag: `availability-${id}`,
        category: 'management',
        actorAthleteId: id,
        icon: data.avatar_url?.trim() || undefined,
        copy: (locale) => availabilityChangeCopy(locale, { athleteName: data.name || '', availability }),
        pushCopy: (locale) => neutralAvailabilityCopy(locale, { name: data.name || '' }),
      });
    }
    const after = settled({ availability: data.availability, availability_set_by: data.availability_set_by, academy_pause_reason: wanted ? breakText(wanted) : null }, today);
    return NextResponse.json({ availability: after.availability, setBy: data.availability_set_by ?? null, ...answerOf(after, staffOnly, kind) });
  } catch (error) {
    console.error('[availability] failed:', logCode(error));
    return NextResponse.json(internalErrorBody('Failed to update'), { status: 500 });
  }
}

/** Why an injury was not marked or cleared; nothing was written. null = it was not read whose it is, or whether the switch is on. */
function refusal(right: InjuryRight | null, wanted: Availability) {
  const no = (error: string, message: string) => NextResponse.json({ error, message }, { status: 403 });
  switch (right) {
    // One answer for both: a code or a word of its own would tell their coach the age.
    case 'not_theirs': case 'under_21': return no(INJURY_NOT_THEIRS, INJURY_WORDS.notTheirs);
    case 'not_staff': return no(INJURY_STAFF_ONLY, wanted === 'injured' ? INJURY_WORDS.set : wanted === 'paused' ? INJURY_WORDS.break : INJURY_WORDS.clear);
    default: return NextResponse.json({ error: 'not_read', message: INJURY_WORDS.unread }, { status: 503 });
  }
}

const dayOf = (at: string | null | undefined): string | null => {
  const t = new Date(at ?? '');
  return Number.isNaN(t.getTime()) ? null : israelToday(t);
};

type Db = ReturnType<typeof createServerClient>;
interface Current { availability?: unknown; availability_set_by?: string | null; availability_since?: string | null; academy_pause_reason?: unknown }

async function readCurrent(db: Db, id: string): Promise<{ data: Current | null; error: unknown }> {
  const full = await db.from('athletes').select('availability, availability_set_by, availability_since, academy_pause_reason').eq('id', id).maybeSingle();
  if (!full.error || !isMissingColumn(full.error)) return { data: full.data as Current | null, error: full.error };
  // Before migration 188.
  const older = await db.from('athletes').select('availability, availability_set_by, availability_since').eq('id', id).maybeSingle();
  return { data: older.data as Current | null, error: older.error };
}

/** What the answer adds where the switch is on. `kind`: whether they may know what kind of break it is. */
function answerOf(now: { availability: Availability; availability_set_by?: string | null; break: Break | null }, staffOnly: boolean | null, kind: boolean) {
  if (!staffOnly) return {};
  return { ...(kind ? breakFields(now.break) : breakDays(now.break)), ...(now.availability === 'injured' ? { injurySetByStaff: now.availability_set_by === 'coach' } : {}) };
}
