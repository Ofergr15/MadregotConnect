import type { createServerClient } from '@/lib/supabase/server';
import {
  MAIN_SHA_URL, RELEASE_BRANCH, isSha, notesUrlAt,
  type ApprovalRow, type ReleaseNote,
} from '@/lib/release-notes';

// Server half of the release train (lib/release-notes.ts): what main is right
// now, the notes at a given commit, and the owner's standing approval.

type Db = ReturnType<typeof createServerClient>;

/**
 * How long the "what's new" page waits for GitHub, both calls together (tickets 189/188:
 * the page took over 5 s when GitHub was slow, and with no timeout it could hang). Past it
 * the page answers without main: bundled notes, no `mainSha`, so nothing can be approved
 * from a list that was not read.
 */
export const GITHUB_PAGE_BUDGET_MS = 2500;

/** main's head commit, or null when GitHub can't be reached (or `signal` fires first). */
export async function mainHead(signal?: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch(MAIN_SHA_URL, {
      headers: { Accept: 'application/vnd.github.sha' },
      next: { revalidate: 60 },
      signal,
    });
    const sha = res.ok ? (await res.text()).trim() : '';
    return isSha(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** The notes file as it is at `ref`; null when that commit can't be read (or `signal` fires first). */
export async function notesAt(ref: string, signal?: AbortSignal): Promise<ReleaseNote[] | null> {
  try {
    const res = await fetch(notesUrlAt(ref), { next: { revalidate: 3600 }, signal });
    if (!res.ok) return null;
    const json = await res.json();
    return Array.isArray(json) ? (json as ReleaseNote[]) : null;
  } catch {
    return null;
  }
}

/**
 * main's head and the notes pinned to it, under one deadline. The notes are read AT that
 * commit (what the owner approves is exactly what he was shown), so the second call needs
 * the first's answer; what runs in parallel is this chain against the route's database
 * reads. Null when either call fails or the deadline passes: a sha without its notes is
 * dropped too, never paired with the bundled list.
 */
export async function mainNotes(signal: AbortSignal = AbortSignal.timeout(GITHUB_PAGE_BUDGET_MS)): Promise<{ sha: string; notes: ReleaseNote[] } | null> {
  const sha = await mainHead(signal);
  if (!sha) return null;
  const notes = await notesAt(sha, signal);
  return notes ? { sha, notes } : null;
}

export const onProduction = () => process.env.VERCEL_GIT_COMMIT_REF === RELEASE_BRANCH;
export const deployedSha = () => process.env.VERCEL_GIT_COMMIT_SHA ?? null;

let shippedMarkedFor: string | null = null;

/**
 * Once a production deploy is serving, its approval (and any older one it
 * supersedes) is spent, so the release run never re-ships it and the panel stops
 * showing it as waiting. Once per server instance; a failed read or write is not
 * remembered, so the next request tries again.
 */
export async function markShipped(db: Db): Promise<void> {
  const sha = deployedSha();
  if (!onProduction() || !sha || shippedMarkedFor === sha) return;
  const { data, error } = await db.from('release_approvals').select('id').eq('sha', sha).order('id', { ascending: false }).limit(1).maybeSingle();
  if (error) return;
  if (data) {
    const { error: writeError } = await db.from('release_approvals').update({ shipped_at: new Date().toISOString() })
      .is('shipped_at', null).lte('id', (data as { id: number }).id);
    if (writeError) return;
  }
  shippedMarkedFor = sha;
}

/** The approval the next release run ships, if there is one. */
export async function activeApproval(db: Db): Promise<ApprovalRow | null> {
  const { data, error } = await db.from('release_approvals')
    .select('id, sha, note_ids, approved_at')
    .is('shipped_at', null)
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return null;
  return (data as ApprovalRow | null) ?? null;
}


