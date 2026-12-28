/**
 * `clientId`: an optional uuid a client makes once for one thing somebody writes, and sends again with it when the answer was
 * lost. It BECOMES the row's id (as publishing a run together does), so no column is needed, and the primary key settles two
 * at the same instant.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The id as it is stored, or null: none was sent, or it is not a uuid. */
export const clientIdOf = (raw: unknown): string | null => (typeof raw === 'string' && UUID_RE.test(raw) ? raw.toLowerCase() : null);

type Answer = { data: unknown; error: unknown };

/**
 * Insert a row once per client id. `mine` reads the row of that id ONLY when it is the writer's own (the filter is in the
 * query), and `same` says that it is this very thing: another text under an old id is a new row, so words are never lost.
 * Somebody else's id, or a row that could not be read, is saved as without an id. No id: one plain insert.
 */
export async function insertOnce<R>(
  id: string | null,
  insert: (id: { id?: string }) => PromiseLike<Answer>,
  mine: (id: string) => PromiseLike<Answer>,
  same: (row: R) => boolean,
): Promise<{ data: R | null; error: unknown; repeat: boolean }> {
  const done = (r: Answer, repeat = false) => ({ data: r.data as R | null, error: r.error, repeat });
  if (!id) return done(await insert({}));
  const first = await insert({ id });
  if ((first.error as { code?: string } | null)?.code !== '23505') return done(first);
  const held = await Promise.resolve(mine(id)).catch((): Answer => ({ data: null, error: true }));
  if (!held.error && held.data && same(held.data as R)) return done(held, true);
  return done(await insert({}));
}
