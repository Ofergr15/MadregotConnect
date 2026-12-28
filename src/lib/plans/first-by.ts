/**
 * Which draft a trainee's first week was written from (drawing 156), kept at the end of `weekly_plans.original_input`: the text before it is
 * the coach's own and stays. Nobody is shown it: the one screen that shows this text (api/plans/history) takes it off (`withoutFirstBy`).
 */
const MARK = /\n?\[programme ([^\]\s]+)\]$/;
export const withoutFirstBy = (text: string | null): string | null => (text && MARK.test(text) ? text.replace(MARK, '') || null : text);
export const withFirstBy = (text: string | null, draftId: string): string => `${withoutFirstBy(text) ?? ''}\n[programme ${draftId}]`;
export const firstByOf = (text: string | null | undefined): string | null => text?.match(MARK)?.[1] ?? null;
