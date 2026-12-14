/**
 * `YYYY-MM-DD` that is a day on the calendar — "2026-02-30", "2026-13-01" and "2026-99-99"
 * are not (task 265). A bare /^\d{4}-\d{2}-\d{2}$/ lets them through: Postgres then refuses the
 * DATE cast (22008 → the route's 500) and JS Date silently rolls them into the next month.
 */
export function isCalendarDate(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}
