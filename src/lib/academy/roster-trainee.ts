/** An academy row that is a trainee now: let in (not a waiting applicant) and still in the club. */
export function isRosterTrainee(a: { is_academy?: boolean | null; approved?: boolean | null; status?: string | null }): boolean {
  if (!a.is_academy) return false;
  if (a.approved === false) return false;
  return a.status !== 'disconnected' && a.status !== 'removed';
}
