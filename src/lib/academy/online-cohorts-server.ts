import { err, onlineStaffGate, trackLayerOn, type OnlineGate } from './online-server';

/**
 * The cohort routes' gate: the staff gate of the online academy (verified, `native_academy_online`, staff /
 * academy manager / super user, not viewing-as for writes) AND `academy_online_track` for the caller —
 * off → the same 404 as an unknown route. Reads are refused while viewing-as too (a staff tool).
 */
export async function cohortGate(request: Request): Promise<OnlineGate> {
  const g = await onlineStaffGate(request, 'staff');
  if (g.denied) return g;
  if (!(await trackLayerOn(g.db, g.caller.athleteId))) return { denied: err(404, 'not_found', 'Not found') };
  return g;
}
