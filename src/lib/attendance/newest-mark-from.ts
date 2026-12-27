/**
 * The first practice day (YYYY-MM-DD, Israel) on which the newest mark made by hand decides who came, whoever made it: a coach
 * (practice_presence) or a pack leader (pack_attendance). See newest-mark.ts.
 *
 * null = off, whatever the switch `attendance_newest_mark` says. Days before it keep the answers they have on every screen, so set
 * it to a day that has not begun yet, best the first of a month: a month that was already shown must not change. Once the switch is
 * on and that day has passed it is not moved. While the switch is off, when opened later, move this day forward first.
 * It may be opened only when every pack leader has the app of build 47.
 */
export const NEWEST_MARK_FROM: string | null = '2027-02-01';
