import { escapeLike } from '@/lib/db/like';

/**
 * Finding rows by an email address, in any case, and by nothing else.
 *
 * `ilike` cannot do it alone: PostgREST turns every `*` in the value into `%`, and nothing escapes it (`\*` arrives as
 * `\%`, a literal percent sign). A `*` is legal in an address, so `*@gmail.com` matched everybody at Gmail. So the
 * database only narrows the rows down, and the comparison is made here. For an update or a delete: read with this, then
 * act on the ids.
 */
type Filterable = { ilike(column: string, pattern: string): PromiseLike<{ data: unknown; error: unknown }> };
type ReadError = { code?: string; message: string };

/** PostgREST cuts an answer off at 1000 rows. A full page may be missing the row that was asked for. */
const PAGE = 1000;

/** The rows whose address, lowercased, is exactly this one. */
export function exactlyAt<T>(rows: readonly T[], column: string, address: string): T[] {
  const wanted = address.toLowerCase();
  return rows.filter((r) => {
    const value = (r as Record<string, unknown>)[column];
    return typeof value === 'string' && value.toLowerCase() === wanted;
  });
}

/** `query` must select `column`. A read that failed, or was cut off, is an `error`: never "nobody has it". */
export async function rowsAtAddress<T>(query: unknown, column: string, address: string): Promise<{ data: T[]; error: ReadError | null }> {
  const { data, error } = await (query as Filterable).ilike(column, escapeLike(address));
  if (error) return { data: [], error: error as ReadError };
  const rows = (data ?? []) as T[];
  if (rows.length >= PAGE) return { data: [], error: { message: 'too many rows to compare' } };
  return { data: exactlyAt(rows, column, address), error: null };
}
