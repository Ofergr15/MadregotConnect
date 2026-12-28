import { withCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/supabase/paginate';

/**
 * Everything the club holds of one person's face, in this order:
 *  1. the templates in the Rekognition collection (their reference faces, and their face in run photos);
 *  2. the files: the selfie (`reference-faces`, private) and the crops of them (`face-crops`, public);
 *  3. the rows (athlete_faces, detected_faces).
 *
 * The rows go last because they are the only record of the template ids. A step that fails stops the rest and
 * is reported in `failed`; every step can be repeated, so calling again carries on.
 *
 * Whose face it is, the rows say. Every id is written once, on the row of the athlete it was indexed for, so an
 * id in their row and in nobody else's is theirs (a coach who moved a tag can leave it in two: then it stays).
 * Rekognition is not asked, and its own note of the athlete would be wrong after two rows of one person were
 * merged. Files are only those in the athlete's own folder, and the crop each of their rows names, in that row's
 * photo. When accounts were merged into theirs, the picture of the old one is still in the old id's folder: those
 * folders are theirs too, as long as no account has that id. A face that was TAGGED as them by mistake is in their row too, and goes with it: nothing here can tell.
 *
 * What can't be used never blocks a deletion, or it would block it for good: a template id that is not one, a crop
 * address in an unknown form. Their rows go; they are counted in the report and in the log.
 *
 * Someone with no rows and no selfie costs no call to Amazon, so accounts can be deleted where it isn't set up.
 * Called only by a member's own deletion, and only with `self_delete_everything` on (lib/account/self-delete).
 * `write: false` counts and changes nothing. `until`: no step starts after it, and no call to Amazon runs past it.
 */
export interface FaceEraseReport {
  templates: number;
  files: number;
  rows: number;
  /** Ids in their rows that another person's row holds too: the template is left. */
  notTheirs: number;
  /** Stored template ids that Amazon could never have given, and crop addresses in an unknown form. */
  badIds: number;
  badCrops: number;
  /** `step: what happened`. The text may be Amazon's own: for the log, not for a screen. */
  failed: string[];
  /** It failed while reading whose faces there are: nothing was erased in this call, and calling again starts fresh. */
  unread?: true;
}

interface FaceRow { id: string; athlete_id: string | null; rekognition_face_id?: string | null; crop_url?: string | null; photo_id?: string | null; person_name?: string | null }

/** Amazon's face ids and ours have this form. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABLES = ['athlete_faces', 'detected_faces'] as const;
const noTable = (e: unknown) => ['42P01', 'PGRST205'].includes((e as { code?: string } | null)?.code ?? '');
const words = (e: unknown) => ((e as { message?: string } | null)?.message ? withCode(e) : String(e));
const chunks = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Rows of a table that may not exist here. Anything else that goes wrong throws. */
async function read<T = FaceRow>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  try { return await fetchAllRows<T>(page as never); } catch (e) { if (noTable(e)) return []; throw e; }
}

/** The ids of accounts merged into this one (097 moves the rows, not the files), and into those. Never an id that is an account. */
async function mergedInto(db: SupabaseClient, athleteId: string): Promise<string[]> {
  const found = new Set<string>();
  for (let next = [athleteId]; next.length;) {
    const dups = new Set<string>();
    for (const part of chunks(next, 100)) {
      for (const r of await read<{ duplicate_id: string | null }>((from, to) => db.from('athlete_merge_log').select('id, duplicate_id').in('real_id', part).order('id').range(from, to))) {
        if (r.duplicate_id && UUID.test(r.duplicate_id) && r.duplicate_id !== athleteId && !found.has(r.duplicate_id)) dups.add(r.duplicate_id);
      }
    }
    for (const part of chunks([...dups], 100)) {
      const { data, error } = await db.from('athletes').select('id').in('id', part);
      if (error) throw error;
      for (const a of (data ?? []) as Array<{ id: string }>) dups.delete(a.id);
    }
    next = [...dups];
    for (const id of next) found.add(id);
  }
  return [...found];
}

/** `<photo>/<uuid>.jpg` in face-crops, only as api/photos/process writes it and only in the row's own photo. */
function cropPath(r: FaceRow): string | null {
  const m = /\/face-crops\/([0-9a-f-]{36})\/([0-9a-f-]{36}\.jpg)$/i.exec(r.crop_url ?? '');
  return m && m[1] === r.photo_id ? `${m[1]}/${m[2]}` : null;
}

export async function eraseFaces(db: SupabaseClient, athleteId: string, opts: { write?: boolean; until?: number } = {}): Promise<FaceEraseReport> {
  const write = opts.write !== false;
  const out: FaceEraseReport = { templates: 0, files: 0, rows: 0, notTheirs: 0, badIds: 0, badCrops: 0, failed: [] };
  let step = 'faces';
  const go = (name: string) => { step = name; if (opts.until && Date.now() > opts.until) throw new Error('out of time'); };
  let shared: string[] = [];
  try {
    if (!UUID.test(athleteId)) throw new Error('not an athlete id'); // it is part of a folder name below
    go('merged accounts');
    const folders = [athleteId, ...(await mergedInto(db, athleteId))].map((id) => `athletes/${id}`);
    go('face rows');
    const [refs, seen] = await Promise.all(TABLES.map((t) => read((from, to) => db.from(t).select('*').eq('athlete_id', athleteId).order('id').range(from, to))));
    const stored = [...new Set([...refs, ...seen].map((r) => r.rekognition_face_id).filter((x): x is string => !!x))];
    const ids = stored.filter((x) => UUID.test(x)); // one malformed id fails the whole call at Amazon
    out.badIds = stored.length - ids.length;

    if (ids.length) {
      const others = new Set<string>();
      for (const part of chunks(ids, 100)) {
        for (const t of TABLES) {
          for (const r of await read((from, to) => db.from(t).select('*').in('rekognition_face_id', part).order('id').range(from, to))) {
            // A face with a name but no athlete is a person too: a guest the coach named.
            if (r.athlete_id ? r.athlete_id !== athleteId : r.person_name) others.add(r.rekognition_face_id!);
          }
        }
      }
      go('rekognition');
      const mine = ids.filter((x) => !others.has(x));
      shared = ids.filter((x) => others.has(x));
      out.notTheirs = shared.length;
      if (write && mine.length) {
        const { deleteFaces } = await import('@/lib/rekognition/client');
        for (const part of chunks(mine, 1000)) await deleteFaces(part, opts.until);
      }
      out.templates = mine.length;
    }

    go('selfie files');
    if (!db.storage) throw new Error('storage client unavailable');
    const selfies = async () => {
      const paths: string[] = [];
      for (const folder of folders) {
        const { data, error } = await db.storage.from('reference-faces').list(folder, { limit: 1000 });
        if (error) throw error;
        paths.push(...((data ?? []) as Array<{ name: string; id?: string | null }>).filter((o) => o.id !== null).map((o) => `${folder}/${o.name}`));
      }
      return paths;
    };
    const files = await selfies();
    if (write && files.length) {
      const { error } = await db.storage.from('reference-faces').remove(files);
      if (error) throw error;
      if ((await selfies()).length) throw new Error('still there after the removal');
    }
    out.files = files.length;

    go('face crops');
    const crops = seen.map(cropPath).filter((p): p is string => !!p);
    out.badCrops = seen.filter((r) => r.crop_url && !cropPath(r)).length;
    if (write) for (const part of chunks(crops, 500)) {
      const { error } = await db.storage.from('face-crops').remove(part);
      if (error) throw error;
    }
    out.files += crops.length;

    // Only the rows whose template and files were just handled: one that arrived since then keeps its id.
    for (const [t, list] of [['athlete_faces', refs], ['detected_faces', seen]] as const) {
      go(t);
      if (write) for (const part of chunks(list.map((r) => r.id), 100)) {
        const { error } = await db.from(t).delete().eq('athlete_id', athleteId).in('id', part);
        if (error) throw error;
      }
      out.rows += list.length;
    }
  } catch (e) {
    out.failed.push(`${step}: ${words(e)}`);
    if (step === 'merged accounts' || step === 'face rows') out.unread = true;
  }
  // The shared ids themselves: when both people are deleted at once each leaves it to the other, and then only this line knows it.
  if (write && (out.badIds || out.badCrops || out.notTheirs)) console.warn(`[faces] left alone: bad ids=${out.badIds} bad crop addresses=${out.badCrops} ids another person holds=${out.notTheirs}${shared.length ? ` (${shared.join(', ')})` : ''}`);
  return out;
}
