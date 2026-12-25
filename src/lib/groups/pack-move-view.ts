/**
 * The pack-move screen (task 252) over POST /api/admin/pack-move (#260): the pure bits.
 * The flow is always two steps — a dry run that returns the watch-effect summary, shown
 * in full, then the same body with dryRun:false only after the coach confirms it.
 */
import type { MoveSummary } from '@/lib/groups/pack-move-api';

export interface MoveRequest { athleteId: string; toGroupId: string | null; dryRun: boolean; reason?: string }

export function moveRequest(athleteId: string, toGroupId: string | null, dryRun: boolean, reason = ''): MoveRequest {
  const r = reason.trim();
  return r ? { athleteId, toGroupId, dryRun, reason: r } : { athleteId, toGroupId, dryRun };
}

/** The watch line as a message key + params (messages: staffPackMove.watch_*). */
export function watchLine(s: MoveSummary): { key: string; days: number[] } {
  return { key: `watch_${s.watch.reason}`, days: s.watch.reason === 'resend' ? s.watch.resendDays : [] };
}

/** What the watch will not show after the move: old workouts that stay, new ones that aren't sent. */
export function lackingLines(s: MoveSummary): { key: string; days: number[] }[] {
  return [{ key: s.from.id ? 'watch_left' : 'watch_left_sent', days: s.watch.leftDays ?? [] }, { key: 'watch_missing', days: s.watch.missingDays ?? [] }].filter((l) => l.days.length);
}

export type MoveErrorKey = 'migration' | 'already' | 'removed' | 'notFound' | 'staffOnly' | 'academyOnly' | 'viewingAs' | 'invalid' | 'failed';

export function moveErrorKey(status: number, body: { error?: string } | null): MoveErrorKey {
  const e = body?.error ?? '';
  if (status === 409 && /^migration-/.test(e)) return 'migration';
  if (status === 409 && /Already/.test(e)) return 'already';
  if (status === 409 && /removed/.test(e)) return 'removed';
  if (status === 404) return 'notFound';
  if (status === 403 && /viewing as/.test(e)) return 'viewingAs';
  if (status === 403 && /academy/.test(e)) return 'academyOnly';
  if (status === 401 || status === 403) return 'staffOnly';
  if (status === 400) return 'invalid';
  return 'failed';
}

/** Runners a coach can move: active (not removed / invited-only), by name. */
export function movableRunners<T extends { id: string; name: string | null; status?: string | null }>(roster: T[], q: string): T[] {
  const s = q.trim().toLowerCase();
  return roster
    .filter((a) => a.status !== 'removed' && (a.name ?? '').trim())
    .filter((a) => !s || (a.name ?? '').toLowerCase().includes(s))
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'he'));
}
