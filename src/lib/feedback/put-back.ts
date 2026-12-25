/**
 * After a change was refused: only the fields that change sent go back to what is stored, and only where the screen still
 * shows the refused value. A newer change to another field, or to the same one, stays.
 */
export function putBack<T extends object>(now: T, sent: Partial<T>, stored: T): T {
  const back = { ...now };
  for (const key of Object.keys(sent) as Array<keyof T>) {
    if (Object.is(now[key], sent[key])) back[key] = stored[key];
  }
  return back;
}
