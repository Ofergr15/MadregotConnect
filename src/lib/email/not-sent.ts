/**
 * The mail service's answers that say it turned the mail down: names from the `resend` package's own list of error codes.
 * Not here: its own faults (`application_error`, `internal_server_error`), our time limit (`outbound_timeout`) and an answer
 * with no name. send.ts writes those as `refused` too, and the mail may have gone.
 */
const TURNED_DOWN = new Set([
  'validation_error', 'invalid_from_address', 'missing_api_key', 'invalid_api_key', 'restricted_api_key',
  'daily_quota_exceeded', 'monthly_quota_exceeded', 'rate_limit_exceeded',
]);

/** An `email_log` row of a mail that certainly did not go. Anything else, `failed` included, may have. Select `status` and `error_code`. */
export function certainlyNotSent(row: { status?: string | null; error_code?: string | null }): boolean {
  return row.status === 'skipped' || (row.status === 'refused' && TURNED_DOWN.has(row.error_code ?? ''));
}
