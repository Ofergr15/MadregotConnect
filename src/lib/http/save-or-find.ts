import { gotNoAnswer } from '@/lib/no-answer';

/**
 * A NEW ITEM WHOSE SAVE GOT NO ANSWER. It may be there, and the second press made a second one (and told the club
 * twice). So it is looked for before the screen says anything, and again before the next press sends.
 * One per form, kept in a ref.
 */
export type Saved<T> =
  /** `found`: seen on the server after a lost answer; else the server's own answer. */
  | { state: 'saved'; body: unknown; found?: undefined }
  | { state: 'saved'; found: T; body?: undefined }
  | { state: 'refused'; status: number; body: { error?: string; message?: string } }
  /** Not known, or an earlier version of what is on screen did arrive. Nothing more was sent. */
  | { state: 'unclear' };

export interface NewItem<T> {
  /** What the person wrote: the same again is the same item. */
  key: string;
  send: () => Promise<Response>;
  /** Is it there? undefined = no. Throws when it could not be read. */
  find: () => Promise<T | undefined>;
}

export function saveOrFind<T>() {
  let open: Pick<NewItem<T>, 'key' | 'find'> | null = null;
  const look = async (): Promise<Saved<T> | null> => {
    const found = await open!.find();
    if (found === undefined) return null;
    open = null;
    return { state: 'saved', found };
  };
  return {
    /** A new form: what was left open is not about it. */
    forget() { open = null; },
    async save(item: NewItem<T>): Promise<Saved<T>> {
      if (open) {
        const same = open.key === item.key;
        try {
          const there = await look();
          if (there) return same ? there : { state: 'unclear' };
        } catch { return { state: 'unclear' }; }
      }
      const res = await item.send().catch(() => null);
      const body = res ? await res.json().catch(() => null) : null;
      if (res && !gotNoAnswer(res, body) && (res.ok || res.status < 500 || typeof body?.error === 'string')) {
        open = null;
        return res.ok ? { state: 'saved', body } : { state: 'refused', status: res.status, body: body ?? {} };
      }
      open = { key: item.key, find: item.find };
      try { return (await look()) ?? { state: 'unclear' }; } catch { return { state: 'unclear' }; }
    },
  };
}
