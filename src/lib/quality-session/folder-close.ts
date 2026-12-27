import type { createServerClient } from '@/lib/supabase/server';
import type { drive_v3 } from 'googleapis';
import { resolveClubScope, type FeatureKey } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { driveWriter, folderPublicRole, setFolderPublicRole } from '@/lib/google-drive/writer';
import { addDaysToDateStr, israelNow, israelToday } from '@/lib/utils';
import { isDriveMissingError, readFolderLedger, WATCH_UNTIL_HOUR } from './photos-server';

/**
 * A day's upload folder is for uploading until the photo job's last look at it, 15:00 the next day. From then on its
 * link only opens it: the folder's public permission in Drive goes from writer to reader. An editor opens it again with
 * one tap on "תחילת שבוע" (openDayFolder), until 15:00 the day after that tap. Files are never touched.
 *
 * Behind `photo_folder_closes`, ONE switch for the club, off. Off = nothing closes; a folder that was closed can still be opened.
 */
export const FOLDER_CLOSE_SWITCH = 'photo_folder_closes' satisfies FeatureKey;

/**
 * app_settings: date → where that folder's link stands. Its own key, not a field in the folders' note
 * (FOLDER_LEDGER_KEY): the photo job writes that whole note back after minutes of work, and drops a day after two weeks.
 */
export const FOLDER_ACCESS_KEY = 'session_photo_folder_access';
export interface FolderAccess {
  folderId: string;
  closedAt?: string;
  /** Opened again by an editor: stays open until then, Israel wall clock "YYYY-MM-DDTHH:MM". */
  openUntil?: string;
  /** Not closed yet because Drive refused: how many times, when last, and why (reasonOf). */
  failures?: number;
  triedAt?: string;
  lastError?: string;
  /** Drive says "not found" since then: gone, or no longer shared with us. That is not "closed", so it is not noted as closed. */
  missingSince?: string;
}
type AccessNote = Record<string, FolderAccess>;
type Db = ReturnType<typeof createServerClient>;

/** After Drive refused, the next try. */
const RETRY_MS = 55 * 60_000;
/** A folder that is not found: once a day, for two weeks. */
const MISSING_RETRY_MS = 24 * 3_600_000 - 5 * 60_000;
const MISSING_FOR_MS = 14 * 24 * 3_600_000;
/** Folders closed in one tick; the rest wait five minutes. */
const PER_TICK = 5;
/** Closed days are remembered this long, for the "open again" button. */
const KEEP_DAYS = 60;

const pad = (n: number) => String(n).padStart(2, '0');
const localNow = (now: Date) => { const { hour, minute } = israelNow(now); return `${israelToday(now)}T${pad(hour)}:${pad(minute)}`; };
const nextDayEnd = (date: string) => `${addDaysToDateStr(date, 1)}T${pad(WATCH_UNTIL_HOUR)}:00`;

async function readNote(supabase: Db): Promise<{ note: AccessNote; row: { value: string; updated_at: string | null } | null }> {
  const { data, error } = await supabase.from('app_settings').select('value, updated_at').eq('key', FOLDER_ACCESS_KEY).maybeSingle();
  // The whole note is written back: not read is not empty.
  if (error) throw error;
  const row = data as { value: string; updated_at: string | null } | null;
  const v: unknown = JSON.parse(row?.value || '{}');
  return { note: v && typeof v === 'object' && !Array.isArray(v) ? v as AccessNote : {}, row };
}
export const readFolderAccess = async (supabase: Db): Promise<AccessNote> => (await readNote(supabase)).note;

/** What went wrong, as a code and a short word. Never the whole message: Drive writes the folder's id in it, and the id opens the folder. */
export function reasonOf(err: unknown): string {
  const e = err as { code?: unknown; status?: unknown; errors?: Array<{ reason?: unknown }>; response?: { data?: { error?: { errors?: Array<{ reason?: unknown }> } } } } | null;
  const word = (v: unknown) => (typeof v === 'number' || (typeof v === 'string' && /^[A-Za-z0-9_]{1,24}$/.test(v)) ? String(v) : '');
  const reason = e?.errors?.[0]?.reason ?? e?.response?.data?.error?.errors?.[0]?.reason;
  return [word(e?.code ?? e?.status), word(reason)].filter(Boolean).join(' ') || 'unknown';
}

/** Not found for two weeks: not asked about any more. */
const gaveUp = (a: FolderAccess | undefined, now: Date) => !!a?.missingSince && now.getTime() - Date.parse(a.missingSince) > MISSING_FOR_MS;

/**
 * One day's line, saved only while the note is still the one that was read; else made again on the newer one, so the job
 * closing one day never undoes an "open again" of another. `next(was)` null = leave it as it is.
 */
async function writeDay(supabase: Db, date: string, next: (was: FolderAccess | undefined) => FolderAccess | null, now: Date): Promise<void> {
  for (let i = 0; i < 8; i++) {
    const { note, row } = await readNote(supabase);
    const line = next(note[date]);
    if (!line) return;
    note[date] = line;
    const oldest = addDaysToDateStr(israelToday(now), -KEEP_DAYS);
    // A folder still to be closed is never forgotten.
    const value = JSON.stringify(Object.fromEntries(Object.entries(note).filter(([d, a]) => d >= oldest || !(a.closedAt || gaveUp(a, now)))));
    // Never the stamp that was read, even within one millisecond: it is what tells two writes apart.
    const updated_at = new Date(Math.max(Date.now(), (Date.parse(row?.updated_at ?? '') || 0) + 1)).toISOString();
    if (!row) {
      const { error } = await supabase.from('app_settings').insert({ key: FOLDER_ACCESS_KEY, value, updated_at });
      if (!error) return;
      if (error.code !== '23505') throw error;
      continue;
    }
    const write = supabase.from('app_settings').update({ value, updated_at }).eq('key', FOLDER_ACCESS_KEY);
    const { data: won, error } = await (row.updated_at ? write.eq('updated_at', row.updated_at) : write.is('updated_at', null)).select('key');
    if (error) throw error;
    if (won?.length) return;
  }
  throw Object.assign(new Error('folder access note busy'), { code: 'note_busy' });
}

/**
 * When a folder closes: 15:00 the day after its own day. A folder made later than that (photos of an old race) gets the
 * same time counted from the day it was made, and one that was opened again keeps its own.
 */
export function closesAt(date: string, createdAt: string | undefined, access?: FolderAccess): string {
  const made = createdAt && Number.isFinite(Date.parse(createdAt)) ? israelToday(new Date(createdAt)) : date;
  const own = nextDayEnd(made > date ? made : date);
  return access?.openUntil && access.openUntil > own ? access.openUntil : own;
}

/** One tick: close what is due. Drive not configured, or the switch off or not read: nothing. */
export async function closeDayFolders(supabase: Db, now = new Date()): Promise<string[]> {
  const drive = driveWriter();
  if (!drive) return [];
  const sw = await readClubEnablementRows([FOLDER_CLOSE_SWITCH], supabase);
  if (sw.failed || !resolveClubScope(FOLDER_CLOSE_SWITCH, sw.rows ?? [])) return [];

  const [ledger, access] = await Promise.all([readFolderLedger(supabase), readFolderAccess(supabase)]);
  const nowLocal = localNow(now);
  // "לא צריך תיקייה" leaves a folder that was made in Drive, so it is closed too. A day that left the
  // folders' note before it closed is found in ours.
  const due = [...new Set([...Object.keys(ledger), ...Object.keys(access)])].sort().flatMap((date) => {
    const folderId = ledger[date]?.folderId || access[date]?.folderId;
    // What is noted about another folder of that day says nothing about this one.
    const line = access[date]?.folderId === folderId ? access[date] : undefined;
    if (!folderId || line?.closedAt || gaveUp(line, now)) return [];
    if (closesAt(date, ledger[date]?.createdAt, line) > nowLocal) return [];
    if (line?.triedAt && now.getTime() - Date.parse(line.triedAt) < (line.missingSince ? MISSING_RETRY_MS : RETRY_MS)) return [];
    return [{ date, folderId, line }];
  }).slice(0, PER_TICK);

  const fired: string[] = [];
  for (const { date, folderId, line } of due) {
    try {
      await closeOne(supabase, drive, date, folderId, line, now);
      fired.push(`sessionFolderClosed:${date}`);
    } catch (err) {
      const failures = (line?.failures ?? 0) + 1;
      const missing = isDriveMissingError(err);
      const why = reasonOf(err);
      console.error(`[session-folders] ${date}: not closed for uploads (attempt ${failures}), tried again in ${missing ? 'a day' : 'an hour'}: ${why}`);
      fired.push(`sessionFolderCloseFailed:${date}`);
      await writeDay(supabase, date, (was) => ({
        folderId, ...(was?.folderId === folderId && was.openUntil ? { openUntil: was.openUntil } : {}), failures, triedAt: now.toISOString(), lastError: why,
        ...(missing ? { missingSince: line?.missingSince ?? now.toISOString() } : {}),
      }), now).catch((e) => console.error(`[session-folders] ${date}: the failure was not noted: ${reasonOf(e)}`));
    }
  }
  return fired;
}

async function closeOne(supabase: Db, drive: drive_v3.Drive, date: string, folderId: string, seen: FolderAccess | undefined, now: Date): Promise<void> {
  await setFolderPublicRole(drive, folderId, 'reader');
  // Asked again, not assumed: a folder can stay open through the one it is in.
  const role = await folderPublicRole(drive, folderId);
  if (role !== null && role !== 'reader') throw Object.assign(new Error('still open'), { code: 'still_open' });
  let reopened = false;
  await writeDay(supabase, date, (was) => {
    // An editor opened it while Drive was answering: theirs wins.
    reopened = was?.openUntil !== seen?.openUntil;
    return reopened ? null : { folderId, closedAt: now.toISOString() };
  }, now);
  if (reopened) await setFolderPublicRole(drive, folderId, 'writer');
}

export class FolderNotClosedError extends Error {}

/**
 * "לפתוח שוב להעלאה": uploads through the link again, until 15:00 tomorrow. Noted first and changed in Drive after, so a
 * folder is never open with nobody to close it. Drive refused, or its answer was lost: this throws, and since the folder may
 * be open all the same, it is noted as neither, so the next tick closes it and the button comes back.
 */
export async function openDayFolder(supabase: Db, date: string, now = new Date()): Promise<{ openUntil: string }> {
  const was = (await readFolderAccess(supabase))[date];
  if (!was?.closedAt) throw new FolderNotClosedError(date);
  const drive = driveWriter();
  if (!drive) throw new Error('drive not configured');
  const openUntil = nextDayEnd(israelToday(now));
  await writeDay(supabase, date, () => ({ folderId: was.folderId, openUntil }), now);
  try {
    await setFolderPublicRole(drive, was.folderId, 'writer');
  } catch (err) {
    // Not noted either: it stands as open until 15:00 tomorrow, and the job closes it then.
    await writeDay(supabase, date, () => ({ folderId: was.folderId }), now)
      .catch((e) => console.error(`[session-folders] ${date}: not noted for closing: ${reasonOf(e)}`));
    throw err;
  }
  return { openUntil };
}
