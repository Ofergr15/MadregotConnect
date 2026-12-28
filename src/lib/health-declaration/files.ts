import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { withTimeout } from '@/lib/with-timeout';

/** The drawn signature and the signed PDF: a private bucket (drafts/health_declaration_v2), read only through a link that lives a minute. */
export const HEALTH_BUCKET = 'health-declarations';
export const LINK_SECONDS = 60;
export const SIGNATURE_MAX_BYTES = 300_000;
export type FileKind = 'pdf' | 'signature';
export const fileKind = (v: string | null): FileKind | null => (v === 'pdf' || v === 'signature' ? v : null);
export const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

type Db = Pick<SupabaseClient, 'storage'>;
const noBucket = (e: { message?: string } | null | undefined) => /bucket not found/i.test(e?.message ?? '');
/** Only a code goes on: the storage names the path in its messages. */
const storageError = (e: { message?: string } | null | undefined) => Object.assign(new Error('health storage'), { code: noBucket(e) ? 'no_bucket' : 'storage' });

/**
 * The PNG the phone drew, made again by us (so nothing hidden stays in it), dark on white. Null: not a PNG, too big, or nothing
 * was drawn.
 */
export async function drawnSignature(v: unknown): Promise<Buffer | null> {
  if (typeof v !== 'string' || v.length > SIGNATURE_MAX_BYTES * 1.4) return null;
  const raw = Buffer.from(v.replace(/^data:image\/png;base64,/, ''), 'base64');
  if (raw.length > SIGNATURE_MAX_BYTES || raw.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  try {
    const { data, info } = await sharp(raw, { limitInputPixels: 4_000_000 }).flatten({ background: '#fff' }).toColourspace('b-w').raw().toBuffer({ resolveWithObject: true });
    let dark = 0;
    for (let i = 0; i < data.length; i += info.channels) if (data[i] < 128) dark++;
    if (dark < 20) return null;
    return await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }).png().toBuffer();
  } catch { return null; }
}

export async function putFile(db: Db, path: string, body: Buffer, contentType: string): Promise<void> {
  const { error } = await db.storage.from(HEALTH_BUCKET).upload(path, body, { contentType, upsert: false, cacheControl: '0' });
  if (error) throw storageError(error);
}

export async function dropFiles(db: Db, paths: string[]): Promise<void> {
  const { error } = await db.storage.from(HEALTH_BUCKET).remove(paths);
  if (error) console.error('[health-declaration] files of a signature that was not kept are still there');
}

export async function fileLink(db: Db, path: string, kind: FileKind): Promise<{ url: string; expiresIn: number }> {
  const { data, error } = await db.storage.from(HEALTH_BUCKET).createSignedUrl(path, LINK_SECONDS, kind === 'pdf' ? { download: 'health-declaration.pdf' } : undefined);
  if (error || !data?.signedUrl) throw storageError(error);
  return { url: data.signedUrl, expiresIn: LINK_SECONDS };
}

/** The storage is another service: a deletion does not wait for it longer than this. */
export const ERASE_MS = 4_000;
const inTime = <T>(work: PromiseLike<T>) => withTimeout(Promise.resolve(work), ERASE_MS, 'health files');

/**
 * Every file of one person, before their rows go. Null = go on.
 *  1. The rows say which files there are. No table or no file columns yet = there are none, and the storage is not asked at all.
 *  2. Files the rows name must go, or the deletion stops. By their own paths: after two accounts were merged they are still in the
 *     folder of the old id.
 *  3. Then the person's folder, for a file no row names. Best effort: whoever has no such row is not held up by the storage.
 */
export async function eraseHealthFiles(db: SupabaseClient, athleteId: string): Promise<string | null> {
  let named: string[];
  try {
    const rows = await fetchAllRows<{ signature_path: string | null; pdf_path: string | null }>((from, to) =>
      db.from('health_declarations').select('id, signature_path, pdf_path').eq('athlete_id', athleteId).order('id').range(from, to));
    named = rows.flatMap((r) => [r.signature_path, r.pdf_path]).filter((p): p is string => !!p);
  } catch (error) {
    return isSchemaMissing(error) ? null : 'health files: rows not read';
  }
  try {
    for (let i = 0; i < named.length; i += 100) {
      const { error } = await inTime(db.storage.from(HEALTH_BUCKET).remove(named.slice(i, i + 100)));
      if (error && !noBucket(error)) return 'health files: not removed';
    }
  } catch {
    return 'health files: not removed';
  }
  try {
    if (!(await inTime(sweepFolder(db, athleteId)))) console.error('[health-declaration] the folder of a deleted person was not swept');
  } catch {
    console.error('[health-declaration] the folder of a deleted person was not swept');
  }
  return null;
}

/** `<athlete>/<declaration>/<file>`. True = nothing is left; a bucket that is not there held nothing. */
async function sweepFolder(db: Db, athleteId: string): Promise<boolean> {
  const store = db.storage.from(HEALTH_BUCKET);
  for (let round = 0; round < 20; round++) {
    const { data, error } = await store.list(athleteId, { limit: 1000 });
    if (error) return noBucket(error);
    const paths: string[] = [];
    for (const e of (data ?? []) as Array<{ name: string; id?: string | null }>) {
      if (e.id !== null) { paths.push(`${athleteId}/${e.name}`); continue; }
      const inside = await store.list(`${athleteId}/${e.name}`, { limit: 1000 });
      if (inside.error) return false;
      paths.push(...((inside.data ?? []) as Array<{ name: string }>).map((f) => `${athleteId}/${e.name}/${f.name}`));
    }
    if (!paths.length) return true;
    if ((await store.remove(paths)).error) return false;
  }
  return false;
}
