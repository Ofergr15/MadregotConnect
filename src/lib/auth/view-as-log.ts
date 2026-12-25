import { createHash } from 'node:crypto';
import { after } from 'next/server';
import { describeSwallowed } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { looksLikeAthleteId } from './view-as';

// One row per "view as" (migration 465): who looked, whose account, when. Every request of a view passes here, and only
// the first one writes: this server remembers the view, and between servers the row's id does (the same view, the same
// id). Never awaited by the request and never an error for it. There is no end to write: a view ends in the browser,
// often by closing the tab, and the server is not told.

const TRIES = 3;
const MAX_REMEMBERED = 1000;
/** Views written by this server (or being written), and how many times a write failed. */
const seen = new Map<string, { done: boolean; failed: number }>();

/** For tests: a server that has just started. */
export function forgetViews(): void { seen.clear(); }

/**
 * The view's id is made in the browser when it starts (lib/view-as-person). Without one (a tab opened before this
 * release, a request by hand) it is one row an hour, so leaving the header out does not leave the view out.
 */
function rowId(viewer: string, viewed: string, viewId: string | null, now: Date): string {
  const view = looksLikeAthleteId(viewId) ? viewId.toLowerCase() : now.toISOString().slice(0, 13);
  return createHash('sha256').update(`${viewer}|${viewed}|${view}`).digest('hex');
}

export function recordViewAs(p: { viewer: string | null; viewed: string; viewId: string | null }): void {
  try {
    if (p.viewer === p.viewed) return;
    const row = { id: rowId(p.viewer ?? 'none', p.viewed, p.viewId, new Date()), viewer_athlete_id: p.viewer, viewed_athlete_id: p.viewed };
    const known = seen.get(row.id);
    if (known?.done) return;
    if (!known && seen.size >= MAX_REMEMBERED) seen.delete(seen.keys().next().value!);
    const state = known ?? { done: false, failed: 0 };
    state.done = true; // the requests that open a view come together: the first one writes
    seen.set(row.id, state);
    const write = async () => {
      try {
        if (!row.viewer_athlete_id) throw new Error('the admin has no athlete row to name');
        const { error } = await createServerClient().from('view_as_log').upsert(row, { onConflict: 'id', ignoreDuplicates: true });
        if (error) throw error;
      } catch (e) {
        if (++state.failed === 1) console.warn(`[view-as] the view was not recorded: ${describeSwallowed(e)}`);
        // No table yet: nothing to try again. Anything else: the view's next request does.
        if (!isMissingTable(e) && state.failed < TRIES) state.done = false;
      }
    };
    try { after(write); } catch { void write(); } // outside a request there is no "after the response"
  } catch (e) {
    console.warn(`[view-as] the view was not recorded: ${describeSwallowed(e)}`);
  }
}
