import type { SupabaseClient } from '@supabase/supabase-js';
import type { StreamChat } from 'stream-chat';
import { listChannels } from '@/lib/account/chat-erase';
import { DELETED_PROOF_COLUMNS, isProvenDeleted, type DeletedProofRow } from '@/lib/account/deleted-proof';
import { isClosedRow } from '@/lib/auth/closed-row';
import { isSuperUser } from '@/lib/constants';
import { CLUB_SCOPE_ID } from '@/lib/features/flags';
import { ENABLEMENTS_TABLE } from '@/lib/features/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { chatOf, readChatRecord, type ChatKind } from './chat-record';
import { putBackInChats } from './chat-return';
import { closeChatsOf, type StillRemoved } from './end-chat';

// One-off: close the chats of everybody who was removed from the club BEFORE `removed_member_chat_closes` was turned on. A removal from
// then on does it by itself (./end-chat). Only rows with the status `removed`: never a paused, waiting or active member.
// No message is deleted. Each chat is written down first (./chat-record), and whoever returns is put back (./chat-return).
// CLI: scripts/close-removed-chats.mts. Counts only are printed, never a name or an id.

interface Person { id: string; deleted: boolean; channels: string[] }
export interface CloseRemovedPlan {
  removed: number;
  /** They never opened a chat. */
  noChat: number;
  /** Closed already, by an earlier run or at the removal. */
  done: number;
  /** Could not be read in full: left alone, the next run asks again. */
  notRead: number;
  deletedAccounts: number;
  places: Record<ChatKind, number>;
  chats: Record<ChatKind, number>;
  todo: Person[];
}

const USERS = 100;
const READ_AT_ONCE = 5;
const READ_MS = 60_000;
/** People between two looks at the switch. */
export const BATCH = 5;
const PAUSE_MS = 1000;
const PERSON_MS = 60_000;
export const LIMIT = 25;
export const LIMIT_MAX = 200;
const none = (): Record<ChatKind, number> => ({ pack: 0, run: 0, academy: 0, other: 0 });
type Row = DeletedProofRow & { status: string | null };
/** The only project `--execute` works on. */
export const PRODUCTION_HOST = 'zrrklhonqtzycayjdbor.supabase.co';

/** READ ONLY. Throws when the list of members or of chat users was not read: a look never says "0" because a read failed. */
export async function planCloseRemoved(db: SupabaseClient, stream: StreamChat): Promise<CloseRemovedPlan> {
  const rows = (await fetchAllRows<Row>((from, to) => db.from('athletes').select(DELETED_PROOF_COLUMNS).eq('status', 'removed').order('id').range(from, to) as never)).filter((r) => isClosedRow(r));
  const users = new Set<string>();
  for (let i = 0; i < rows.length; i += USERS) {
    const { users: found } = await stream.queryUsers({ id: { $in: rows.slice(i, i + USERS).map((r) => r.id) } }, [{ id: 1 }], { limit: USERS });
    for (const u of found) users.add(u.id);
  }
  const plan: CloseRemovedPlan = { removed: rows.length, noChat: 0, done: 0, notRead: 0, deletedAccounts: 0, places: none(), chats: none(), todo: [] };
  const distinct = new Set<string>();
  const known = rows.filter((r) => users.has(r.id));
  plan.noChat = rows.length - known.length;
  for (let i = 0; i < known.length; i += READ_AT_ONCE) {
    const read = await Promise.all(known.slice(i, i + READ_AT_ONCE).map(async (r) => {
      try {
        const [cids, record] = await Promise.all([listChannels(stream, Date.now() + READ_MS, r.id), readChatRecord(db, r.id)]);
        if (record === 'failed') return null;
        return { id: r.id, deleted: isProvenDeleted(r), channels: cids.map((c) => c.slice(c.indexOf(':') + 1)), closed: !!record };
      } catch { return null; }
    }));
    for (const p of read) {
      if (!p) { plan.notRead += 1; continue; }
      // In no chat any more. Somebody who can come back also needs their old token refused, once.
      if (!p.channels.length && (p.closed || p.deleted)) { plan.done += 1; continue; }
      if (p.deleted) plan.deletedAccounts += 1;
      for (const c of p.channels) {
        const { kind } = chatOf(c);
        plan.places[kind] += 1;
        if (!distinct.has(c)) { distinct.add(c); plan.chats[kind] += 1; }
      }
      plan.todo.push({ id: p.id, deleted: p.deleted, channels: p.channels });
    }
  }
  return plan;
}

/** Is the switch on for the club, and did the owner turn it on? Nobody else can on the screen; a row written by hand is not his. */
export async function ownerSaidGo(db: SupabaseClient): Promise<'yes' | 'off' | 'not the owner' | 'not read'> {
  try {
    const { data, error } = await db.from(ENABLEMENTS_TABLE).select('enabled, set_by').eq('feature', 'removed_member_chat_closes').eq('scope_type', 'club').eq('scope_id', CLUB_SCOPE_ID).maybeSingle();
    if (error) return 'not read';
    const row = data as { enabled?: boolean; set_by?: string | null } | null;
    if (row?.enabled !== true) return 'off';
    if (!row.set_by) return 'not the owner';
    if (isSuperUser(row.set_by)) return 'yes';
    if (row.set_by.includes('@')) return 'not the owner';
    const who = await db.from('athletes').select('email').eq('id', row.set_by).maybeSingle();
    if (who.error) return 'not read';
    return isSuperUser((who.data as { email?: string | null } | null)?.email) ? 'yes' : 'not the owner';
  } catch { return 'not read'; }
}

export interface CloseRemovedResult { closed: number; places: number; returned: number; /** Of `returned`: some of their chats still wait for their next token. */ waiting: number; failed: number; stopped: null | 'asked' | 'switch'; why: string[] }

export async function applyCloseRemoved(
  db: SupabaseClient, stream: StreamChat, people: Person[],
  opts: { stop?: () => boolean; pause?: (ms: number) => Promise<void>; tick?: (done: number) => void } = {},
): Promise<CloseRemovedResult> {
  const out: CloseRemovedResult = { closed: 0, places: 0, returned: 0, waiting: 0, failed: 0, stopped: null, why: [] };
  const why = new Set<string>();
  const pause = opts.pause ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms); }));
  for (let i = 0; i < people.length; i += 1) {
    if (opts.stop?.()) { out.stopped = 'asked'; break; }
    if (i % BATCH === 0) {
      if (i) await pause(PAUSE_MS);
      if ((await ownerSaidGo(db)) !== 'yes') { out.stopped = 'switch'; break; }
    }
    const p = people[i];
    // Asked again right before: somebody let back in since the look keeps their chats.
    const now = await readRow(db, p.id);
    if (now === 'not read') { out.failed += 1; why.add('member not read'); continue; }
    if (!now || !isClosedRow(now)) { out.returned += 1; continue; }
    const failed: string[] = [];
    // And before each page of their chats, and at the end: it can take a minute.
    const still: StillRemoved = async () => { const r = await readRow(db, p.id); return r === 'not read' ? r : r && isClosedRow(r) ? 'yes' : 'back'; };
    const { left, returned } = await closeChatsOf(stream, db, p.id, failed, { until: Date.now() + PERSON_MS, keep: !isProvenDeleted(now), still });
    out.places += left;
    if (returned) {
      const record = await readChatRecord(db, p.id);
      if (record && record !== 'failed') await putBackInChats(stream, db, p.id, record, Date.now() + PERSON_MS);
      else if (record) failed.push('record not read');
      const rest = await readChatRecord(db, p.id);
      if (!failed.length) {
        if (rest === 'failed' || rest?.channels.length) out.waiting += 1;
        out.returned += 1;
        opts.tick?.(i + 1);
        continue;
      }
    }
    if (failed.length) { out.failed += 1; failed.forEach((f) => why.add(f)); } else out.closed += 1;
    opts.tick?.(i + 1);
  }
  out.why = [...why];
  return out;
}

async function readRow(db: SupabaseClient, id: string): Promise<Row | null | 'not read'> {
  try {
    const { data, error } = await db.from('athletes').select(DELETED_PROOF_COLUMNS).eq('id', id).maybeSingle();
    return error ? 'not read' : (data as Row | null);
  } catch { return 'not read'; }
}

const byKind = (n: Record<ChatKind, number>) => `packs ${n.pack} | runs ${n.run} | academy ${n.academy} | other ${n.other}`;

/** Exit code: 0 done, 1 something was not read or not done, 2 not confirmed or not allowed. */
export async function runCloseRemovedCli(p: {
  db: SupabaseClient; stream: StreamChat; /** The project behind `db`. */ host: string; argv: readonly string[]; log: (line: string) => void; ask: (question: string) => Promise<string>;
  stop?: () => boolean; pause?: (ms: number) => Promise<void>;
}): Promise<number> {
  let limit = LIMIT;
  for (const a of p.argv) {
    if (a === '--execute') continue;
    const n = Number(/^--limit=(\d{1,3})$/.exec(a)?.[1]);
    if (!(n >= 1 && n <= LIMIT_MAX)) { p.log(`Unknown option. Only --execute and --limit=1…${LIMIT_MAX} exist; without --execute this is a look only.`); return 1; }
    limit = n;
  }
  if (p.argv.includes('--execute') && p.host !== PRODUCTION_HOST) { p.log(`Not started: ${p.host} is not the production project (${PRODUCTION_HOST}). Nothing was changed.`); return 2; }
  let plan: CloseRemovedPlan;
  try { plan = await planCloseRemoved(p.db, p.stream); } catch { p.log('Not read in full. Nothing was changed.'); return 1; }
  p.log(`removed from the club: ${plan.removed} | never opened a chat: ${plan.noChat} | closed already: ${plan.done} | not read, left alone: ${plan.notRead}`);
  p.log(`to close: ${plan.todo.length} people, of them deleted accounts: ${plan.deletedAccounts}`);
  p.log(`places they are taken out of: ${byKind(plan.places)}`);
  p.log(`different chats: ${byKind(plan.chats)}`);
  const go = await ownerSaidGo(p.db);
  p.log(`the owner's switch removed_member_chat_closes: ${go === 'yes' ? 'on, turned on by the owner' : go}`);
  if (!p.argv.includes('--execute')) { p.log('LOOK ONLY: nothing was changed.'); return plan.notRead ? 1 : 0; }
  if (go !== 'yes') { p.log('Not started: the owner turns the switch on first. Nothing was changed.'); return 2; }
  const some = plan.todo.slice(0, limit);
  if (!some.length) { p.log('Nobody to close.'); return plan.notRead ? 1 : 0; }
  const yes = `${some.length} ${p.host}`;
  if ((await p.ask(`This closes the chats of ${some.length} removed people on ${p.host} now, ${plan.todo.length - some.length} stay for the next run. Type "${yes}" to go on: `)).trim() !== yes) {
    p.log('Not confirmed. Nothing was changed.'); return 2;
  }
  const done = await applyCloseRemoved(p.db, p.stream, some, { stop: p.stop, pause: p.pause, tick: (n) => { if (n % BATCH === 0) p.log(`… ${n} of ${some.length}`); } });
  if (done.stopped) p.log(done.stopped === 'asked' ? 'Stopped, as asked. What was done is done; run it again to go on.' : 'Stopped: the switch is no longer on. What was done is done.');
  const chats = !done.returned ? '' : done.waiting ? ` (some chats of ${done.waiting} come back when they next open the app)` : ' (with their chats)';
  p.log(`closed: ${done.closed} | places left: ${done.places} | back in the club meanwhile: ${done.returned}${chats} | not finished: ${done.failed}${done.why.length ? ` (${done.why.join(', ')})` : ''}`);
  p.log(`still to close: ${plan.todo.length - done.closed - done.returned}`);
  return done.failed || done.stopped || plan.notRead ? 1 : 0;
}
