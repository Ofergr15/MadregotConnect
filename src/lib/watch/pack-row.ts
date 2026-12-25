/**
 * The rule for a delivery row of a PACK SEND: one library workout to a whole pack (POST /api/coach/packs/overview).
 *
 * It belongs to no plan and to no one-day session, and it stands beside both on its date. So it never answers "did the
 * workout of that day arrive": whoever asks that drops these rows (`notPackSend`). Without it, a pack's workout hid a
 * club workout that never reached the watch, and the 20:00 reminder and the send after a reconnect said nothing.
 *
 * An Apple row written before 25.12.2026 has the plain key of its day and can't be told apart from a one-day session.
 */
const PREFIX = 'pack:';

/** One library workout on one date. Not the pack: a runner who gets it through two packs has it once. */
export const packSendKey = (libraryItemId: string, date: string): string => `${PREFIX}${libraryItemId}:${date}`;

export const isPackKey = (key: string | null | undefined): key is string => !!key?.startsWith(PREFIX);

export const notPackSend = (row: { workout_key?: string | null }): boolean => !isPackKey(row.workout_key);

/** Apple keeps a row per part of the workout, and the part's own key says its hour on the watch. */
export const packPartKey = (packKey: string, partKey: string): string => `${packKey}:${partKey}`;
export const isPartOf = (packKey: string, row: { workout_key?: string | null }): boolean => !!row.workout_key?.startsWith(`${packKey}:`);

/** For a query: `.like('workout_key', PACK_KEYS)`. */
export const PACK_KEYS = `${PREFIX}%`;
