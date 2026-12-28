import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { chosenTrack } from './online';
import { isRosterTrainee } from './roster-trainee';
import { coachIdsByTrainee } from './trainee-coaches';
import { isU21 } from './u21';

/**
 * How many trainees a coach has. `teams` and `online` go by the track that was chosen for each (`academy_track`). Whoever has none
 * is in `total` alone, so the two may add up to less; why is not said. Both null: the tracks could not be told (no such column yet).
 */
export interface TraineeCount { total: number; teams: number | null; online: number | null }

type Row = {
  id: string; is_academy?: boolean | null; approved?: boolean | null; status?: string | null; academy_coach_id?: string | null;
  academy_track?: string | null; is_youth?: boolean | null; role?: string | null; extra_roles?: unknown;
};
const COLS = 'id, is_academy, approved, status, academy_coach_id, is_youth, role, extra_roles';

/** Every coach's count, for the screen that sets a cover. A trainee of two coaches is in both. THROWS when it was not read. */
export async function traineeCounts(db: SupabaseClient): Promise<(coachId: string) => TraineeCount> {
  const read = (cols: string) => fetchAllRows<Row>((from, to) => db.from('athletes').select(cols)
    .eq('coach_id', COACH_ID).eq('is_academy', true).order('id').range(from, to) as never);
  let tracks = true;
  const rows = (await read(`${COLS}, academy_track`).catch((err: unknown) => {
    if (!isMissingColumn(err, 'academy_track')) throw err;
    tracks = false;
    return read(COLS);
  })).filter(isRosterTrainee);

  const none = (): TraineeCount => ({ total: 0, teams: tracks ? 0 : null, online: tracks ? 0 : null });
  const out = new Map<string, TraineeCount>();
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    const coaches = await coachIdsByTrainee(db, part.map((r) => r.id), part, { orThrow: true });
    for (const r of part) {
      const track = isU21(r) ? null : chosenTrack(r.academy_track);
      for (const id of coaches.get(r.id) ?? []) {
        const c = out.get(id) ?? none();
        c.total += 1;
        if (tracks && track === 'frontal') c.teams! += 1;
        if (tracks && track === 'online') c.online! += 1;
        out.set(id, c);
      }
    }
  }
  return (coachId) => out.get(coachId) ?? none();
}
