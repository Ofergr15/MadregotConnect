/**
 * Who counts as an academy trainee — one rule for every number about the academy (staff bug 33: the members
 * screen, the stats and the summary card each counted different people).
 *
 * In the academy, let in (an application still waiting for approval is not a trainee yet; an absent or null
 * `approved` is a row older than the approval gate), and still in the club.
 */
export function isAcademyTrainee(a: { is_academy?: boolean | null; approved?: boolean | null; status?: string | null }): boolean {
  return !!a.is_academy && a.approved !== false && a.status !== 'removed';
}
