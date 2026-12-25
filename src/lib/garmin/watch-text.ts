// Which words a delivered workout was sent with.
//
// lib/watch/changes and the academy's "already there" check build today's workout again and set it beside
// the one that was sent. When the converter's own words change, every workout sent before the deploy would
// read as edited by a coach, though nobody touched it. So a row sent with the new words is marked, and a row
// without the mark is compared in the words of its time (`text: 'before'` in ./converter).

/** The key in workout_data. lib/watch/changes and withoutAccountMark leave it out of a comparison. */
export const WATCH_TEXT = 'watchText';
const NOW = 2;

export const withTextMark = <T extends object>(workout: T): T => ({ ...workout, [WATCH_TEXT]: NOW });

/** `build` makes today's workout, in today's words or in the earlier ones. */
export function isWhatWasSent(build: (text?: 'before') => unknown, sent: unknown, same: (now: unknown, sent: unknown) => boolean): boolean {
  if (same(build(), sent)) return true;
  return (sent as Record<string, unknown> | null)?.[WATCH_TEXT] !== NOW && same(build('before'), sent);
}
