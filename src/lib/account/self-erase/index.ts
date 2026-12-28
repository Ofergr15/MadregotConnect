import { withCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { eraseNames } from './names';
import { erasePictures } from './pictures';
import { erasePlaces } from './places';
import { eraser, type Eraser } from './steps';
import { eraseWords } from './words';

/**
 * What a member's own deletion left behind, behind `self_delete_everything` (off). Only api/account/delete comes here, never a
 * deletion by staff and never the nightly job.
 *
 * It runs BEFORE the login goes: while the name is still on the row, and while they can ask again. A step that failed is in
 * `failed`, the deletion stops there with the login alive, and asking again repeats every step safely. Then once more for the
 * places alone, after the watch and Strava were cut off: a run could arrive in between.
 *
 * Not here: the run-together chat, the AI chat and the words on a shared workout. They are chats (lib/account/chat-erase), and go
 * only with the lock on the chats open too.
 *
 * Stays: the numbers of the runs with no name, personal plans, tests, race results as numbers. docs/data-retention.md has the list.
 */
const PARTS: Array<(e: Eraser) => Promise<void>> = [erasePlaces, eraseWords, eraseNames, erasePictures];

async function erase(db: SupabaseClient, athleteId: string, parts: typeof PARTS, until?: number): Promise<string[]> {
  const e = eraser(db, athleteId, until);
  if (!e) return ['everything: not a person\'s id'];
  for (const part of parts) {
    try { await part(e); } catch (err) { e.failed.push(`${part.name}: ${withCode(err)}`); }
  }
  if (e.left.length) console.error(`[account/delete] ${e.id}: left as it was, needs the technical team:`, e.left.join(', '));
  return e.failed;
}

/** `until`: no call starts after it. What was done stays done and is not done again, so the next try gets further. */
export const eraseEverything = (db: SupabaseClient, athleteId: string, until?: number) => erase(db, athleteId, PARTS, until);
export const erasePlacesAgain = (db: SupabaseClient, athleteId: string, until?: number) => erase(db, athleteId, [erasePlaces], until);
