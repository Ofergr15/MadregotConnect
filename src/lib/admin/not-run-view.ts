/**
 * "מי עוד לא רץ" page (task 251) — the pure bits over GET /api/admin/not-run and the
 * dry run POST /api/admin/not-run/message (#254). The page renders what these return;
 * the words are in messages/*.json (staffNotRun).
 */
import type { NotRunPerson, NotRunResult } from '@/lib/admin/not-run';

export interface DryRunPerson { id: string; name: string }
export interface DryRunResult {
  dryRun: true;
  sent: 0;
  preview: { he: { title: string; body: string }; en: { title: string; body: string } };
  recipients: number;
  push: DryRunPerson[];
  inboxOnly: DryRunPerson[];
  muted: DryRunPerson[];
  limit: { perHour: number; used: number };
}

/** "23.11" from the runner's own YYYY-MM-DD; null stays null ("none in the lookback"). */
export function shortDay(day: string | null): string | null {
  if (!day) return null;
  const [, m, d] = day.split('-');
  return `${Number(d)}.${Number(m)}`;
}

/**
 * The list as the page draws it: who has not run, per pack, and apart from them whoever has nothing connected
 * (nobody knows whether they ran). `notRun` counts only the first.
 */
export function splitNotRun(list: NotRunResult) {
  const groups = list.groups.map((g) => {
    const people = g.people.filter((p) => !p.notConnected);
    return { ...g, people, notRun: g.notRun - (g.people.length - people.length) };
  });
  const notConnected: Array<NotRunPerson & { pack: string | null }> = list.groups
    .flatMap((g) => g.people.filter((p) => p.notConnected).map((p) => ({ ...p, pack: g.name })));
  return { groups, notConnected, members: list.total.members, notRun: list.total.notRun - notConnected.length };
}

/** The filter chips: everyone, then each pack the list knows (lane order), no pack (null name) last. */
export function filterChips(list: NotRunResult | undefined): Array<{ value: string; name: string | null; all: boolean; count: number }> {
  const split = list && splitNotRun(list);
  const groups = split?.groups ?? [];
  return [
    { value: 'all', name: null, all: true, count: split?.notRun ?? 0 },
    ...groups.map((g) => ({ value: g.groupId ?? 'none', name: g.name, all: false, count: g.notRun })),
  ];
}

export type DryRunErrorKey = 'migration' | 'limit' | 'staffOnly' | 'invalid' | 'failed';

/** Which message the API's refusal maps to. */
export function dryRunErrorKey(status: number): DryRunErrorKey {
  if (status === 409) return 'migration';
  if (status === 429) return 'limit';
  if (status === 401 || status === 403) return 'staffOnly';
  if (status === 400) return 'invalid';
  return 'failed';
}

/** The body sent to the dry run: always dryRun:true; 'all' is no group. */
export function dryRunBody(text: string, group: string): { text: string; group?: string; dryRun: true } {
  return group === 'all' ? { text, dryRun: true } : { text, group, dryRun: true };
}
