import { GALLERY_BUCKET, GALLERY_SIZES, galleryPath } from '@/lib/photos/gallery-uploads';
import { chunks, type Eraser } from './steps';

const RUN_CHAT_BUCKET = 'run-chat';
/** Folders emptied at once. */
const AT_ONCE = 8;

/** 4. The pictures that are left: the lap and workout boards of their runs' chats, what they uploaded to the gallery, and their tags. */
export async function erasePictures(e: Eraser): Promise<void> {
  // `<run id>/…png` (lib/run-chat). Only the folder of a run that is theirs by the run itself, not only by the chat's row.
  const chats = await e.rows<{ activity_id: string }>('run_chats', 'athlete_id', 'activity_id', 'id');
  const runs = chats?.length ? await e.rows('athlete_activities', 'athlete_id') : [];
  const own = new Set((runs ?? []).map((r) => r.id));
  const folders = [...new Set((chats ?? []).map((r) => r.activity_id))].filter((id) => own.has(id));
  // Many: those already emptied (an earlier try) are no longer in the bucket, and are not asked for one by one.
  const there = folders.length > 3 * AT_ONCE ? await e.folders(RUN_CHAT_BUCKET) : null;
  for (const part of chunks(there ? folders.filter((f) => there.has(f)) : folders, AT_ONCE)) await Promise.all(part.map((folder) => e.empty(RUN_CHAT_BUCKET, folder)));
  await e.blank('run_chats', 'athlete_id', { clipboard_image_url: null });

  // The files first: the rows are the only thing that says which ones are theirs. A file is named after its row and nothing else.
  const photos = await e.rows('gallery_photos', 'uploaded_by');
  for (const part of chunks((photos ?? []).map((p) => p.id), 50)) {
    const paths = part.flatMap((id) => GALLERY_SIZES.map((size) => galleryPath(id, size)));
    const gone = await e.run(`storage ${GALLERY_BUCKET}`, () => e.db.storage.from(GALLERY_BUCKET).remove(paths));
    if (gone) await e.run('gallery_photos', () => e.db.from('gallery_photos').delete().in('id', part).eq('uploaded_by', e.id));
  }
  await e.drop('photo_tags');
}
