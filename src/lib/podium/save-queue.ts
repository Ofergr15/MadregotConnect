/**
 * The cart's saves, one after another: each sends the whole cart, so one that overlaps the next can land last and take
 * out what was just added. A waiting autosave gives way to a newer save of the same cart; a send (`must`) never does.
 */
export function saveQueue() {
  let last: Promise<unknown> = Promise.resolve();
  let n = 0;
  const newest = new Map<string, number>();
  /** `run` gets whether a newer save of this cart is waiting behind it. Answers 'replaced' when it gave way. */
  return function add<T>(cart: string, must: boolean, run: (newerWaits: () => boolean) => Promise<T>): Promise<T | 'replaced'> {
    const id = ++n;
    newest.set(cart, id);
    const newerWaits = () => newest.get(cart) !== id;
    const turn = last.then<T | 'replaced'>(() => (!must && newerWaits() ? ('replaced' as const) : run(newerWaits)));
    last = turn.catch(() => undefined); // a save that failed does not hold up the ones behind it
    return turn;
  };
}
