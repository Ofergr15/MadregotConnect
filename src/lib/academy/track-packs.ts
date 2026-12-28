import { chosenTrack } from './online';
import { isRosterTrainee } from './report';
import { trackByRule, type TrackRow } from './track-rule';
import { isU21 } from './u21';

/** One name on the list. `byForm`: nobody chose their track, it is what they asked for in the form. */
export interface TrackPackPerson { athleteId: string; name: string; byForm: boolean }
export interface TrackPacks {
  /** In the academy's packs track, with no pack. */
  teamsWithoutPack: TrackPackPerson[];
  /** In the online track, and still in a pack. */
  onlineWithPack: TrackPackPerson[];
}
export type TrackPackRow = TrackRow & { id: string; name: string | null; group_id: string | null; approved?: boolean | null; status?: string | null };

/** Whose track and pack don't match. A list only: nobody is moved. Not in it: under 21, and whoever's track is not known. */
export function trackPacksOf(rows: TrackPackRow[]): TrackPacks {
  const out: TrackPacks = { teamsWithoutPack: [], onlineWithPack: [] };
  for (const r of rows) {
    if (!isRosterTrainee(r) || isU21(r)) continue;
    const track = trackByRule(r);
    const person = { athleteId: r.id, name: r.name || '', byForm: !chosenTrack(r.academy_track) };
    if (track === 'frontal' && !r.group_id) out.teamsWithoutPack.push(person);
    if (track === 'online' && r.group_id) out.onlineWithPack.push(person);
  }
  for (const list of [out.teamsWithoutPack, out.onlineWithPack]) list.sort((a, b) => a.name.localeCompare(b.name, 'he'));
  return out;
}
