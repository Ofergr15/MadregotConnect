import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { removePairCoach } from '@/lib/academy/add-coaches-server';
import { requireAcademyManager } from '@/lib/academy/pairing-server';
import { canTakeTrainees, holdsAcademyCoachRole } from '@/lib/academy/coaches';
import { coachIdsByTrainee, traineeIdsOfCoach } from '@/lib/academy/trainee-coaches';
import { grantedRoles, rolesToColumns, type GrantableRole } from '@/lib/auth/roles';
import { notifyAthlete } from '@/lib/push';
import { roleGrantedCopy } from '@/lib/notifications/copy';
import { WELCOME_PARAM } from '@/lib/role-views';
import { isRosterTrainee } from '@/lib/academy/report';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// The academy's coaches, run by its manager. The hierarchy (2026-10-06):
//   admin            names academy managers (the roles screen, admin only)
//   academy manager  names academy coaches (here), runs the funnel, pairs trainees
//   academy coach    sees and coaches only the trainees paired with them
// So this route touches exactly one role, `academy_coach`. Everything else a
// person holds (admin, club coach, academy_manager) is read and written back as
// it was; changing those stays on the admin's roles screen.

interface CoachRow { id: string; name: string; avatar_url: string | null; role: string | null; extra_roles: string[] | null; status: string | null; approved: boolean | null; academy_coach_id: string | null; is_academy: boolean | null }

export interface AcademyCoachesResponse {
  coaches: Array<{ id: string; name: string; avatarUrl: string | null; trainees: number }>;
  /** Approved club members who could be made a coach. */
  candidates: Array<{ id: string; name: string; avatarUrl: string | null }>;
}

async function loadRows() {
  const supabase = createServerClient();
  const { data, error } = await supabase
    .from('athletes')
    .select('id, name, avatar_url, role, extra_roles, status, approved, academy_coach_id, is_academy')
    .eq('coach_id', COACH_ID);
  return { supabase, rows: (data || []) as CoachRow[], error };
}

/**
 * Trainees per coach. A shared trainee counts toward EACH of their coaches — a
 * coach's seats are a coach's time, and a shared trainee takes some of everyone's.
 * Somebody removed or not approved yet takes none.
 */
async function coachLoads(
  supabase: ReturnType<typeof createServerClient>,
  rows: Array<Pick<CoachRow, 'id' | 'is_academy' | 'approved' | 'status' | 'academy_coach_id'>>,
): Promise<Map<string, number>> {
  const trainees = rows.filter(isRosterTrainee);
  const map = await coachIdsByTrainee(supabase, undefined, trainees, { orThrow: true });
  const load = new Map<string, number>();
  for (const ids of map.values()) for (const c of ids) load.set(c, (load.get(c) || 0) + 1);
  return load;
}

/** GET — the academy coaches with their caseload, and who could be added. */
export async function GET(request: Request) {
  try {
    const { denied } = await requireAcademyManager(request);
    if (denied) return denied;
    const { supabase, rows, error } = await loadRows();
    if (error) throw error;

    const load = await coachLoads(supabase, rows);

    const body: AcademyCoachesResponse = {
      coaches: rows
        .filter((r) => canTakeTrainees(r))
        .map((r) => ({ id: r.id, name: r.name, avatarUrl: r.avatar_url, trainees: load.get(r.id) || 0 }))
        .sort((a, b) => b.trainees - a.trainees || a.name.localeCompare(b.name)),
      candidates: rows
        .filter((r) => !holdsAcademyCoachRole(r) && r.approved !== false && r.status !== 'removed' && r.status !== 'disconnected')
        .map((r) => ({ id: r.id, name: r.name, avatarUrl: r.avatar_url }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
    return NextResponse.json(body);
  } catch (error) {
    console.error('Academy coaches GET error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the coaches' }, { status: 500 });
  }
}

/**
 * PUT { athleteId, coach: boolean } — make someone an academy coach, or stop.
 * A coach who still holds trainees is not removed (409): move them first, so a
 * trainee can never be left with nobody by a role change. People who are out
 * (removed, not approved yet) do not hold a coach back: their pairing ends here.
 */
export async function PUT(request: Request) {
  try {
    const { denied, caller } = await requireAcademyManager(request);
    if (denied) return denied;
    const body = await request.json().catch(() => ({}));
    const athleteId = typeof body?.athleteId === 'string' ? body.athleteId : '';
    if (!athleteId || typeof body?.coach !== 'boolean') {
      return NextResponse.json({ error: 'athleteId and coach (boolean) are required' }, { status: 400 });
    }

    const { supabase, rows, error } = await loadRows();
    if (error) throw error;
    const person = rows.find((r) => r.id === athleteId);
    if (!person) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const before = grantedRoles(person.role, person.extra_roles);
    const isCoach = before.includes('academy_coach');
    if (isCoach === body.coach) return NextResponse.json({ success: true, coach: isCoach });

    if (!body.coach) {
      const holding = (await coachLoads(supabase, rows)).get(athleteId) || 0;
      if (holding > 0) {
        return NextResponse.json({ error: 'coach_has_trainees', trainees: holding }, { status: 409 });
      }
      // Whoever is still paired is out (removed, or not approved yet). They lose this coach now, so
      // nobody comes back to somebody who stopped coaching. Before the role: a second try does it all.
      const paired = await traineeIdsOfCoach(supabase, athleteId, { orThrow: true });
      // Read after the count: a trainee of now who was paired in between is still here.
      const current = rows.filter((r) => isRosterTrainee(r) && paired.includes(r.id)).length;
      if (current > 0) {
        return NextResponse.json({ error: 'coach_has_trainees', trainees: current }, { status: 409 });
      }
      for (const id of paired) {
        // Only this coach goes: one added in the same moment stays.
        if (!(await removePairCoach(id, athleteId, 'coach_role_removed')).ok) throw new Error(`${id} still has this coach`);
      }
    }

    const wanted: GrantableRole[] = body.coach
      ? [...before, 'academy_coach']
      : before.filter((r) => r !== 'academy_coach');
    const next = rolesToColumns(wanted, person.role);
    // The member role a staff primary replaces is not lost (launch N17). Granting turned a
    // `core_runner` into `academy_coach` and taking it away fell back to plain `runner` —
    // the core-squad perks and the academy trainee's own role were gone. The core squad
    // has its own flag, so it is carried there; the way back picks the member role the
    // row still implies.
    const isCore = await coreRunnerFlag(supabase, athleteId);
    const patch: Record<string, unknown> = { role: next.role, extra_roles: next.extra_roles };
    if (body.coach && person.role === 'core_runner') patch.is_core_runner = true;
    if (!body.coach && next.role === 'runner') {
      patch.role = person.is_academy ? 'academy_user' : isCore ? 'core_runner' : 'runner';
    }
    let { error: writeError } = await supabase.from('athletes').update(patch).eq('id', athleteId);
    if (writeError && 'is_core_runner' in patch) {
      // Before migration 091 there is no flag column: write the roles alone.
      const { is_core_runner: _c, ...rest } = patch; void _c;
      ({ error: writeError } = await supabase.from('athletes').update(rest).eq('id', athleteId));
    }
    if (writeError) throw writeError;

    if (body.coach) {
      // The same "קיבלת תפקיד חדש" the roles screen sends. Best effort.
      try {
        const me = caller.athleteId && caller.athleteId !== athleteId
          ? await supabase.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle()
          : null;
        const by = (me?.data as { name?: string | null } | null)?.name || null;
        await notifyAthlete({
          athleteId,
          kind: 'role_granted',
          actorAthleteId: caller.athleteId,
          copy: (locale) => roleGrantedCopy(locale, { role: 'academy_coach', by }),
          url: `/dashboard?${WELCOME_PARAM}=academy_coach`,
          tag: 'role-granted',
        });
      } catch (err) {
        console.error('Academy coaches: role-granted push failed:', errorCode(err));
      }
    }
    return NextResponse.json({ success: true, coach: body.coach });
  } catch (error) {
    console.error('Academy coaches PUT error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}

/** `athletes.is_core_runner`, false when the column or the row is not there. */
async function coreRunnerFlag(supabase: { from: (t: string) => any }, id: string): Promise<boolean> {
  try {
    const { data, error } = await supabase.from('athletes').select('is_core_runner').eq('id', id).maybeSingle();
    if (error) return false;
    return !!(data as { is_core_runner?: boolean } | null)?.is_core_runner;
  } catch {
    return false;
  }
}
