import type { createServerClient } from '@/lib/supabase/server';
import { tracksFor } from '@/lib/academy/online-server';
import { seesPacksAsNumbers } from '@/lib/auth/roles';
import { featureKnown } from '@/lib/features/server';
import type { FeatureKey } from '@/lib/features/flags';
import { LEADER_STATUS_FEATURE } from '@/lib/packs/leader-status';
import { buildAccessMap, type MapTrack } from './access-map';

/**
 * ניהול › אקדמיה › מי עם מי (item 170): who coaches whom, and who leads each pack. It is "מי עם מי" of the access map
 * (lib/access/access-map), also for an academy manager, and only what that role reads today:
 * - trainees and their coaches: GET /api/academy/members, every trainee for a manager;
 * - the track: `tracksFor`, by the same switches as on that route. Not open or not read = `tracksRead: false`;
 * - who leads a pack: GET /api/packs/[id]/leaders, any staff, while `pack_leader_status` is on. Off = `packs` in `closed`;
 * - how many are in a pack: not for whoever gets the packs as numbers (RR-24, lib/coach/packs-numbers): null.
 *
 * A part that was not read is null, never an empty list. Under 21 is in no list and no count, as in the map. No role, mail,
 * phone, pain, break or run is in the answer.
 */
type Db = ReturnType<typeof createServerClient>;

export const ORG_OVERVIEW_FEATURE = 'native_mgmt_org_overview' satisfies FeatureKey;

/** `track` null = nobody chose yet; absent = not known here. */
export interface OrgTrainee { id: string; name: string; track?: MapTrack }
export interface OrgOverview {
  coaching: {
    /** Trainees without a coach come first on the page. */
    noCoach: OrgTrainee[];
    /** They have a coach, who is not shown here. */
    notShown: OrgTrainee[];
    coaches: Array<{ id: string; name: string; trainees: Array<OrgTrainee & { also: string[] }> }>;
    /** Trainees with more than one coach: counted at each of them. */
    shared: number;
    tracksRead: boolean;
  } | null;
  /** Packs nobody leads first. `members` / `noPack` null = not shown to this caller. */
  packs: { packs: Array<{ id: string; index: number; name: string; members: number | null; leaders: string[]; moreLeaders: boolean }>; noPack: number | null } | null;
  /** Parts this caller does not read today. Not a failure: asking again changes nothing. */
  closed: Array<'packs'>;
}

interface Caller { athleteId: string | null; isSuperUser: boolean; role?: string | null; roles?: string[] }

export async function buildOrgOverview(db: Db, caller: Caller): Promise<OrgOverview> {
  const [map, leadersOpen] = await Promise.all([
    buildAccessMap(db, 'with'),
    caller.athleteId ? featureKnown(LEADER_STATUS_FEATURE, caller.athleteId, db as never) : false,
  ]);
  return { coaching: await coachingFor(db, caller, map.coaching), packs: leadersOpen ? packsFor(caller, map.packs) : null, closed: leadersOpen === false ? ['packs'] : [] };
}

type Coaching = Awaited<ReturnType<typeof buildAccessMap>>['coaching'];
type Packs = Awaited<ReturnType<typeof buildAccessMap>>['packs'];

async function coachingFor(db: Db, caller: Caller, c: Coaching): Promise<OrgOverview['coaching']> {
  if (!c) return null;
  const all = [...c.noCoach, ...c.notShown, ...c.coaches.flatMap((x) => x.trainees)];
  const tracks = await tracksFor(db, { athleteId: caller.athleteId, manager: true }, [...new Set(all.map((t) => t.id))]);
  const out = (t: OrgTrainee): OrgTrainee => ({ id: t.id, name: t.name, ...(tracks ? { track: t.track } : {}) });
  return {
    noCoach: c.noCoach.map(out),
    notShown: c.notShown.map(out),
    coaches: c.coaches.map((x) => ({ id: x.id, name: x.name, trainees: x.trainees.map((t) => ({ ...out(t), also: t.also })) })),
    shared: c.shared,
    tracksRead: tracks !== null || all.length === 0,
  };
}

function packsFor(caller: Caller, p: Packs): OrgOverview['packs'] {
  if (!p) return null;
  const numbersOnly = seesPacksAsNumbers(caller);
  const led = (x: { leaders: string[]; moreLeaders: boolean }) => Number(x.leaders.length > 0 || x.moreLeaders);
  return {
    packs: p.packs.map((x) => ({ ...x, members: numbersOnly ? null : x.members })).sort((a, b) => led(a) - led(b)),
    noPack: numbersOnly ? null : p.noPack,
  };
}
