// A day can hold two runs, and each has its own review: academy_workout_feedback is unique on athlete, day and run.
// Reads that take "the review of the day" pick it here. A review whose run was deleted or synced again names no run
// (activity_id SET NULL), and stands for the whole day.

export interface ReviewKey { activity_id?: string | null; sent_at?: string | null }

/** Newest first; one that was never sent last. */
export function newestFirst<T extends ReviewKey>(rows: readonly T[]): T[] {
  const at = (r: T) => (r.sent_at ? Date.parse(r.sent_at) || 0 : 0);
  return [...rows].sort((a, b) => at(b) - at(a));
}

/** The review of `runId`: its own, else one that names no run. Never another run's. */
export function reviewOfRun<T extends ReviewKey>(rows: readonly T[], runId: string): T | null {
  const sorted = newestFirst(rows);
  return sorted.find((r) => r.activity_id?.toLowerCase() === runId.toLowerCase()) ?? sorted.find((r) => !r.activity_id) ?? null;
}
