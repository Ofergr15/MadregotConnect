// Which words a delivered workout was sent with.
//
// lib/watch/changes and the academy's "already there" check build today's workout again and set it beside
// the one that was sent. When the converter's own words change, every workout sent before the deploy would
// read as edited by a coach, though nobody touched it. So a row sent with the new words is marked, and a row
// with an earlier mark, or none, is compared in the words of its time (`text` in ./converter). Raise NOW with every change of words.

/** The key in workout_data. lib/watch/changes and withoutAccountMark leave it out of a comparison. */
export const WATCH_TEXT = 'watchText';
const NOW = 4;

/**
 * The words of an earlier version. 'before': no mark. 'second': mark 2, where any time in a note hid the effort's word,
 * and "מרתוני" and "ספי" did not count as saying it. 'third': mark 3, before a club workout waited for the lap button (lib/plans/lap-waits).
 */
export type EarlierWords = 'before' | 'second' | 'third';
export const EARLIER_WORDS: readonly EarlierWords[] = ['third', 'second', 'before'];

export const withTextMark = <T extends object>(workout: T): T => ({ ...workout, [WATCH_TEXT]: NOW });

/** `build` makes today's workout, in today's words or in the earlier ones. */
export function isWhatWasSent(build: (text?: EarlierWords) => unknown, sent: unknown, same: (now: unknown, sent: unknown) => boolean): boolean {
  if (same(build(), sent)) return true;
  const mark = (sent as Record<string, unknown> | null)?.[WATCH_TEXT];
  if (mark === NOW) return false;
  return same(build(mark === 3 ? 'third' : mark === 2 ? 'second' : 'before'), sent);
}
