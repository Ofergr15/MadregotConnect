/** What a log keeps of a failure that is about somebody's health: its code or its kind. The text of a database error can quote the row. */
export const logCode = (error: unknown): string =>
  (error as { code?: string } | null)?.code ?? (error as Error | null)?.name ?? 'unknown';
