/** What a row says once the runner connected another Garmin account. Plain words: no account, no hash. Pure, for screens too. */
export const EARLIER_ACCOUNT = 'sent to an earlier Garmin account';

/** A workout that is on an account the runner is not connected to any more: nothing to replace or delete on this one. */
export function onEarlierAccount(row: { status?: string | null; error_message?: string | null }): boolean {
  return row.status === 'failed' && row.error_message === EARLIER_ACCOUNT;
}
