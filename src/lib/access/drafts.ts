import { randomUUID } from 'crypto';
import type { createServerClient } from '@/lib/supabase/server';
import type { ContentKind } from '@/lib/access/grants';
import { sendHour } from '@/lib/publish/passed-hour';
import { storedRow } from './stored-json';
import { errorCode } from '@/lib/errors/swallowed';

type Db = ReturnType<typeof createServerClient>;

// ═════════════════════════════════════════════════════════════════════════════
// "מפרסם באישור" (mockups/access-hub.html, Ofer 10-23): someone at level 2 publishes,
// and what they sent is kept as it was — the route and the request body — until an
// admin approves it. Approving replays the same request as that admin
// (/api/admin/content/drafts), so it goes out exactly as if the admin had sent it,
// with the times worked out at approval. One JSON list in app_settings, no migration.
// ═════════════════════════════════════════════════════════════════════════════

export const DRAFTS_KEY = 'content_drafts';
export type DraftPath = '/api/admin/publish/message' | '/api/admin/cheers' | '/api/admin/surveys' | '/api/admin/club-stories';
export interface Draft {
  id: string; kind: ContentKind; path: DraftPath; body: unknown;
  byId: string | null; byName: string | null; at: string; title: string;
  /**
   * An approver started publishing it. It goes when that ends well, so one that is still here is either
   * going out now, or (`unclear`, or older than HOLD_MS) nobody knows whether it went out.
   */
  publishing?: { at: string; unclear?: true };
}
/** Longer than any request can run: a mark older than this belongs to one that died. */
const HOLD_MS = 5 * 60_000;

/**
 * Refused drafts that went back to their writer (`native_draft_returned`): the request as it was sent, with the reason.
 * A list of its own, not a mark on the one above: whatever reads that one, an older server too, takes every draft in it
 * for one that still waits for an approval.
 */
export const RETURNED_KEY = 'content_drafts_returned';
export const MAX_REASON = 300;
export interface ReturnedDraft extends Omit<Draft, 'publishing'> { returnedAt: string; reason: string | null; /** which refusal kept it */ mark: string }
/** So many of one writer, and so many in all: the oldest go. */
const MINE_MAX = 20;
const RETURNED_MAX = 200;

export async function readDrafts(db: Db): Promise<Draft[]> {
  const { data } = await db.from('app_settings').select('value').eq('key', DRAFTS_KEY).maybeSingle();
  try { const v = JSON.parse((data as { value?: string } | null)?.value || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
/**
 * No limit on how many wait in all (one writer has WAITING_MAX): the 101st used to push the oldest out, and neither its writer nor an approver was told.
 * The one way the list is changed: on top of what is stored, and only if nobody wrote it since (else
 * read again). A failed read throws, or the others' drafts would be replaced. `list` absent = no write.
 */
function changeDrafts<T>(db: Db, change: (list: Draft[]) => { list?: Draft[]; out: T }): Promise<T> {
  return changeList(db, DRAFTS_KEY, Infinity, change);
}
async function changeList<D, T>(db: Db, key: string, max: number, change: (list: D[]) => { list?: D[]; out: T }): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await storedRow(db, key, (v): v is D[] => Array.isArray(v));
    const { list, out } = change(row?.value ?? []);
    if (!list) return out;
    const next = { value: JSON.stringify(list.slice(0, max)), updated_at: new Date(Math.max(Date.now(), Date.parse(row?.updatedAt ?? '') + 1 || 0)).toISOString() };
    if (!row) {
      const { error } = await db.from('app_settings').insert({ key, ...next });
      if (!error) return out;
      if (error.code !== '23505') throw error;
      continue;
    }
    const same = db.from('app_settings').update(next).eq('key', key);
    const { data, error } = await (row.updatedAt === null ? same.is('updated_at', null) : same.eq('updated_at', row.updatedAt)).select('key');
    if (error) throw error;
    if (data?.length) return out;
  }
  throw new Error('content drafts: changed by others on every try');
}

/** The line an admin reads in "מחכה לאישורך": the text, the question, the cheer. */
export function draftTitle(path: DraftPath, body: unknown): string {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const t = path === '/api/admin/surveys' ? b.question_he : path === '/api/admin/club-stories' ? (b.title || b.text) : b.text;
  return String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 90);
}

/** So many of one writer may wait. The next is refused and kept nowhere; those that wait stay. */
export const WAITING_MAX = 200;
export class TooManyDrafts extends Error { override name = 'TooManyDrafts'; }

export async function addDraft(db: Db, d: Omit<Draft, 'id' | 'at' | 'title'>): Promise<Draft> {
  const draft: Draft = { ...d, id: randomUUID(), at: new Date().toISOString(), title: draftTitle(d.path, d.body) };
  await changeDrafts(db, (list) => {
    if (list.filter((x) => x.byId === d.byId).length >= WAITING_MAX) throw new TooManyDrafts(`${WAITING_MAX} of this writer wait`);
    return { list: [draft, ...list], out: null };
  });
  return draft;
}

const stillRunning = (d: Draft) => !!d.publishing && !d.publishing.unclear && Date.now() - Date.parse(d.publishing.at) < HOLD_MS;
export type Refused = 'gone' | 'busy' | 'unclear';
/** A message that was to go out at an hour that is over. */
export const hourPassed = (d: Pick<Draft, 'path' | 'body'>) => d.path === '/api/admin/publish/message' && sendHour(d.body) === 'passed';

/**
 * Marks the draft as going out, before it does: of two approvers one gets it, and one that may
 * already be out is handed over again only to somebody who asked for exactly that (`again`). The same for a message whose
 * hour has passed: `passed`, and it stays as it was, unless it may go out at once (`now`).
 */
export function claimDraft(db: Db, id: string, again: boolean, now: boolean): Promise<Draft | Refused | 'passed'> {
  return changeDrafts<Draft | Refused | 'passed'>(db, (list) => {
    const d = list.find((x) => x.id === id);
    if (!d) return { out: 'gone' };
    if (stillRunning(d)) return { out: 'busy' };
    if (d.publishing && !again) return { out: 'unclear' };
    if (!now && hourPassed(d)) return { out: 'passed' };
    const mine: Draft = { ...d, publishing: { at: new Date().toISOString() } };
    return { list: list.map((x) => (x.id === id ? mine : x)), out: mine };
  });
}

/** How the claimed draft ended: `out` leaves the list, `back` waits as before, `unclear` waits marked. */
export function settleDraft(db: Db, claimed: Draft, end: 'out' | 'back' | 'unclear'): Promise<void> {
  return changeDrafts<void>(db, (list) => {
    if (!list.some((x) => x.id === claimed.id && x.publishing?.at === claimed.publishing?.at)) return { out: undefined };
    if (end === 'out') return { list: list.filter((x) => x.id !== claimed.id), out: undefined };
    const { publishing, ...plain } = claimed;
    const next: Draft = end === 'back' ? plain : { ...plain, publishing: { at: publishing!.at, unclear: true } };
    return { list: list.map((x) => (x.id === claimed.id ? next : x)), out: undefined };
  });
}

/** Turned down: off the list, unless it is going out right now. */
export function rejectDraft(db: Db, id: string): Promise<Draft | Refused> {
  return changeDrafts<Draft | Refused>(db, (list) => {
    const d = list.find((x) => x.id === id);
    if (!d) return { out: 'gone' };
    if (stillRunning(d)) return { out: 'busy' };
    return { list: list.filter((x) => x.id !== id), out: d };
  });
}

/** The waiting draft as it is now, or why it cannot be turned down. A failed read throws. */
export async function waitingDraft(db: Db, id: string): Promise<Draft | 'gone' | 'busy'> {
  const d = (await storedRow(db, DRAFTS_KEY, (v): v is Draft[] => Array.isArray(v)))?.value?.find((x) => x.id === id);
  return !d ? 'gone' : stillRunning(d) ? 'busy' : d;
}

/**
 * Turned down, and back with its writer. The copy is kept BEFORE the draft leaves the waiting list: a save that fails
 * between the two loses nothing. One that then turned out to be handled by somebody else takes its own copy away again.
 */
export async function returnDraft(db: Db, d: Draft, reason: string | null): Promise<Draft | Refused> {
  const plain: Draft = { ...d };
  delete plain.publishing;
  const kept: ReturnedDraft = { ...plain, returnedAt: new Date().toISOString(), reason, mark: randomUUID() };
  await changeList<ReturnedDraft, null>(db, RETURNED_KEY, RETURNED_MAX, (list) => {
    let mine = 0;
    return { list: [kept, ...list].filter((x) => x.byId !== d.byId || ++mine <= MINE_MAX), out: null };
  });
  const takeBack = () => changeList<ReturnedDraft, null>(db, RETURNED_KEY, RETURNED_MAX, (list) => ({ list: list.filter((x) => x.mark !== kept.mark), out: null }))
    .catch((err) => console.error(`[content/drafts] ${d.id} kept as returned, it was not:`, errorCode(err)));
  try {
    const taken = await rejectDraft(db, d.id);
    if (typeof taken === 'string') await takeBack();
    return taken;
  } catch (err) {
    // The change may be stored with only its answer lost: then this copy is all that is left of the draft.
    let now: Draft | 'gone' | 'busy';
    try { now = await waitingDraft(db, d.id); } catch { throw err; }   // not known: a draft that still waits is hidden from its writer anyway
    if (now === 'gone') return d;
    await takeBack();
    throw err;
  }
}

/** It was published after all (an earlier refusal was only half saved): it is not one that came back. */
export function dropReturned(db: Db, id: string): Promise<void> {
  return changeList<ReturnedDraft, void>(db, RETURNED_KEY, RETURNED_MAX, (list) => {
    const left = list.filter((x) => x.id !== id);
    return left.length === list.length ? { out: undefined } : { list: left, out: undefined };
  });
}

/** What went back to this writer, newest first. One that (still) waits for an approval is not there. A failed read throws. */
export async function returnedTo(db: Db, athleteId: string): Promise<ReturnedDraft[]> {
  const mine = ((await storedRow(db, RETURNED_KEY, (v): v is ReturnedDraft[] => Array.isArray(v)))?.value ?? []).filter((x) => x.byId === athleteId);
  if (!mine.length) return [];
  const waiting = new Set((await storedRow(db, DRAFTS_KEY, (v): v is Draft[] => Array.isArray(v)))?.value?.map((x) => x.id));
  const seen = new Set<string>();
  return mine.filter((x) => !waiting.has(x.id) && !seen.has(x.id) && seen.add(x.id));
}

/** The writer is done with it. Only their own; one that is not there is done already. */
export function clearReturned(db: Db, athleteId: string, id: string): Promise<void> {
  return changeList<ReturnedDraft, void>(db, RETURNED_KEY, RETURNED_MAX, (list) => {
    const left = list.filter((x) => x.id !== id || x.byId !== athleteId);
    return left.length === list.length ? { out: undefined } : { list: left, out: undefined };
  });
}
