import { daysBetween } from '@/lib/prs/record-history';
import { israelToday } from '@/lib/utils';
import type { ClubRecordBucket } from '@/lib/prs/club-records';

/**
 * Results that would enter a club top 10 wait for an admin (item 135): the shapes the page
 * reads (design/patrick/RESULT-APPROVAL-27-12.md, "JSON contract") and what it works out from them.
 */

export type ApprovalTab = 'waiting' | 'decided';
export type DecideAction = 'approve' | 'reject' | 'reopen';

export interface ApprovalItem {
  id: string;
  version: number;
  table: string;
  bucket: string;
  seconds: number;
  places: { all: number | null; sex: number | null } | null;
  previousSeconds: number | null;
  fromSegment: boolean;
  status: string;
  decidedAt: string | null;
  decidedBy: { id: string; name: string } | null;
}

export interface ApprovalRun {
  activityId: string | null;
  name: string | null;
  startAt: string | null;
  distanceM: number | null;
  durationSec: number | null;
  source: string | null;
  deleted: boolean;
}

export interface ApprovalGroup {
  key: string;
  athlete: { id: string | null; name: string | null; avatarUrl: string | null; packIndex: number | null };
  run: ApprovalRun | null;
  items: ApprovalItem[];
  flags: string[];
  /** False on the admin's own result while another admin exists. */
  mayDecide?: boolean;
  since: string | null;
}

export interface ApprovalList { waiting: number; groups: ApprovalGroup[]; nextCursor: string | null }

export interface ApprovalDetail {
  group: ApprovalGroup;
  evidence: {
    splits: Array<{ km: number; sec: number }> | null;
    avgHr: number | null;
    maxHr: number | null;
    gpsPoints: number | null;
    hasRoute: boolean;
    raceName: string | null;
    enteredBy: { id: string; name: string } | null;
    copies: Array<{ activityId: string; source: string | null; seconds: number }> | null;
  };
  log: Array<{ at: string; by: { id: string; name: string } | null; action: string; seconds: number | null; note?: string | null }>;
}

export const LIST_URL = '/api/admin/result-approvals';
export const DECIDE_URL = `${LIST_URL}/decide`;
export const detailUrl = (itemId: string) => `${LIST_URL}/${encodeURIComponent(itemId)}`;
export function listUrl(tab: ApprovalTab, opts: { baseline?: boolean; cursor?: string } = {}): string {
  const q = new URLSearchParams({ status: tab });
  if (tab === 'decided' && opts.baseline) q.set('baseline', '1');
  if (opts.cursor) q.set('cursor', opts.cursor);
  return `${LIST_URL}?${q}`;
}

const belongs = (tab: ApprovalTab, i: ApprovalItem) => (tab === 'waiting' ? i.status === 'waiting' : i.status !== 'waiting');

/** The items of a group this tab can act on: waiting ones to decide, decided ones to open again. */
export const actable = (tab: ApprovalTab, g: ApprovalGroup) => g.items.filter((i) => belongs(tab, i));

/** The list after the server's own answer about some items. A group with nothing left for this tab leaves it. */
export function withItems(list: ApprovalList, tab: ApprovalTab, items: ApprovalItem[]): ApprovalList {
  const now = new Map(items.map((i) => [i.id, i]));
  const groups = list.groups
    .map((g) => ({ ...g, items: g.items.map((i) => now.get(i.id) ?? i) }))
    .filter((g) => g.items.some((i) => belongs(tab, i)));
  // Counted in groups, as the server counts: the next read replaces it anyway.
  const waiting = tab === 'waiting' ? Math.max(0, list.waiting - (list.groups.length - groups.length)) : list.waiting;
  return { ...list, groups, waiting };
}

/** Pages under each other, a group that moved between two reads shown once. */
export function joinPages(first: ApprovalList, more: ApprovalList[]): ApprovalGroup[] {
  const seen = new Set<string>();
  return [first, ...more].flatMap((p) => p.groups).filter((g) => !seen.has(g.key) && !!seen.add(g.key));
}

/** Whole days since `iso` on Israel's calendar; null when it can't be read. */
export function daysSince(iso: string | null, now: Date = new Date()): number | null {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  return Math.max(0, daysBetween(israelToday(at), israelToday(now)));
}

// ── The runner's own mark ─────────────────────────────────────────────────────

/** GET /api/athletes/prs → distanceBests[].approval. Absent or null = nothing to say. */
export interface PrApproval { state: string; publicSeconds: number | null }
export type PrApprovals = Record<string, PrApproval>;

const STATES = ['waiting', 'not_in_table', 'private'];

/** By distance, only the states we have words for. */
export function approvalsOf(bests: Array<{ key: string; approval?: PrApproval | null }> | undefined): PrApprovals {
  const out: PrApprovals = {};
  for (const b of bests ?? []) if (b.approval && STATES.includes(b.approval.state)) out[b.key] = b.approval;
  return out;
}

type Ranks = Record<string, { rank: number; of: number }>;

/**
 * The club place belongs to the PUBLIC result. Until the marks are known (first read, or a read that
 * failed) a place whose table time is slower than the time shown is left out: beside a waiting time
 * it would read as that time's place.
 */
export function ranksOfShownTimes(
  ranks: Ranks,
  known: boolean,
  shown: Array<{ key: string; seconds: number | null }>,
  buckets: ClubRecordBucket[] | undefined,
  athleteId: string,
): Ranks {
  if (known) return ranks;
  return Object.fromEntries(Object.entries(ranks).filter(([key]) => {
    const mine = shown.find((p) => p.key === key)?.seconds;
    const inTable = buckets?.find((b) => b.key === key)?.entries.find((e) => e.athleteId === athleteId)?.seconds;
    return mine == null || inTable == null || inTable <= mine;
  }));
}
