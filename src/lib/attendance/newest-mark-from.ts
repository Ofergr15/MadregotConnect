/**
 * The first practice day (YYYY-MM-DD, Israel) on which the newest mark made by hand decides who came, whoever made it: a coach
 * (practice_presence) or a pack leader (pack_attendance). See newest-mark.ts.
 *
 * null = off, whatever the switch `attendance_newest_mark` says. Days before it keep the answers they have on every screen, so set
 * it to a day that has not begun yet, best the first of a month: a month that was already shown must not change. Once that day has
 * passed it is not moved.
 */
export const NEWEST_MARK_FROM: string | null = null;
