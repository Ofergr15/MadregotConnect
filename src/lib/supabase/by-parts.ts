/** Ids per read: keeps the address short (39 characters an id; about 380 no longer get an answer) and the answer under PostgREST's 1000 rows. */
const ID_CHUNK = 100;

export const inChunks = (ids: string[]): string[][] =>
  Array.from({ length: Math.ceil(ids.length / ID_CHUNK) }, (_, i) => ids.slice(i * ID_CHUNK, (i + 1) * ID_CHUNK));

/**
 * One read about these people, a part of the list at a time, together. What a failed read means is up to `read`, and it is
 * asked for each part: it holds for the people of that part alone.
 */
export const byParts = async <T>(ids: string[], read: (part: string[]) => Promise<T[]>): Promise<T[]> =>
  (await Promise.all(inChunks([...new Set(ids)]).map(read))).flat();
