/** An academy row that is a trainee now: let in (not a waiting applicant) and still in the club. */
export function isRosterTrainee(a: { is_academy?: boolean | null; approved?: boolean | null; status?: string | null }): boolean {
  if (!a.is_academy) return false;
  if (a.approved === false) return false;
  return a.status !== 'disconnected' && a.status !== 'removed';
}

/** An applicant of the academy's own form whom nobody let in yet. Staff may already set their pack and coach; being accepted is another step. */
export function waitsForAnswer(a: { is_academy?: boolean | null; approved?: boolean | null; status?: string | null; onboarding_status?: string | null }): boolean {
  return a.is_academy === true && a.approved === false && a.onboarding_status === 'academy_pending' && a.status !== 'removed' && a.status !== 'disconnected';
}
