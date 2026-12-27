export interface PackSettings { name: string; paceOffsetSeconds: number; marathonGoal: string }

/** The settings that differ from the ones the form was opened with: what a save sends (PUT /api/groups keeps the rest). */
export function packChanges(was: { name: string; paceOffsetSeconds: number; marathonGoal?: string | null }, now: PackSettings): Partial<PackSettings> {
  const out: Partial<PackSettings> = {};
  if (now.name !== was.name) out.name = now.name;
  if (now.paceOffsetSeconds !== was.paceOffsetSeconds) out.paceOffsetSeconds = now.paceOffsetSeconds;
  if (now.marathonGoal !== (was.marathonGoal || '')) out.marathonGoal = now.marathonGoal;
  return out;
}
