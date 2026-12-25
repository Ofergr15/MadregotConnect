/**
 * Taking an open test invitation back (R22-03), from the coach's board.
 *
 * What the coach is told must be what happened. A refusal says why. An answer that never came,
 * or a server error, says nothing either way, so the board is read again first: the board lists
 * open invitations only. One that is no longer on it is closed, but not surely by this tap: the
 * test may have been recorded, or the trainee moved to another coach. So that is all it says.
 */
export type WithdrawOutcome =
  | 'withdrawn'
  /** No clear answer, and the board no longer lists it. */
  | 'gone'
  /** 404 / 409: it was answered for good or withdrawn before this tap. */
  | 'closed'
  | 'not_yours'
  /** Still on the board after the second read. */
  | 'failed'
  /** No answer, and the board could not be read either. */
  | 'unknown';

export async function withdrawInvitation(deps: {
  /** The PATCH. Resolves to the HTTP status, or null when no answer arrived. */
  send: () => Promise<number | null>;
  /** The ids on the board now, or null when it could not be read. */
  openIds: () => Promise<string[] | null>;
  /** Lets a request that is still running finish before the second read. */
  wait: () => Promise<void>;
  id: string;
}): Promise<WithdrawOutcome> {
  const status = await deps.send();
  if (status !== null && status >= 200 && status < 300) return 'withdrawn';
  if (status === 404 || status === 409) return 'closed';
  if (status === 403) return 'not_yours';
  if (status !== null && status < 500) return 'failed';
  await deps.wait();
  const open = await deps.openIds();
  if (!open) return 'unknown';
  return open.includes(deps.id) ? 'failed' : 'gone';
}
