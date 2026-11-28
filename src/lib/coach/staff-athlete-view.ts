/**
 * The staff-only part of the athlete page (task 254): private coach notes (#302) and pain
 * follow-ups (#283). Pure bits; the component is components/staff/StaffAthletePanel.
 *
 * The boundary is the APIs (scoped staff; the runner and every member get 403 before a
 * read). This module is the second wall: the panel renders — and asks for anything — only
 * when the viewer's own verified /api/auth/me says staff, and never on their own page.
 */
import type { FollowupStatus } from '@/lib/feedback/pain-followup';

export interface MeLite { role?: string; roles?: string[]; isSuper?: boolean; athleteId?: string | null }

/**
 * The note length cap, client-side. lib/coach/notes.ts holds the server's NOTE_MAX but imports
 * server-only modules, so a client component cannot import it; a test pins the two equal.
 */
export const NOTE_MAX = 2000;

const STAFF = new Set(['admin', 'coach', 'academy_coach', 'academy_manager']);

/** Strict: unknown (still loading, or failed) is NOT staff — nothing is fetched until it is. */
export function viewerIsStaff(me: MeLite | null | undefined): boolean {
  if (!me) return false;
  if (me.isSuper) return true;
  return [me.role, ...(me.roles ?? [])].some((r) => !!r && STAFF.has(r));
}

/** The panel shows for staff looking at someone else. */
export function showStaffPanel(me: MeLite | null | undefined, viewerId: string | null | undefined, athleteId: string): boolean {
  return viewerIsStaff(me) && !!athleteId && viewerId !== athleteId;
}

export interface FollowupItem {
  id: string; athleteId: string; areaLabel: string; severity: number; createdAt: string;
  followupStatus: FollowupStatus; followupUpdatedAt: string | null;
}

/** The caller's queue, narrowed to this runner, newest first. */
export function followupsFor(items: FollowupItem[] | undefined, athleteId: string): FollowupItem[] {
  return (items ?? []).filter((i) => i.athleteId === athleteId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** "28.11" in Israel. */
export function shortDate(iso: string): string {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric' }).formatToParts(new Date(iso));
  return `${p.find((x) => x.type === 'day')?.value}.${p.find((x) => x.type === 'month')?.value}`;
}

export function errorKey(status: number): 'forbidden' | 'migration' | 'failed' {
  if (status === 401 || status === 403) return 'forbidden';
  if (status === 503) return 'migration';
  return 'failed';
}
