// Web weekly summary (task 247) — the pure half of /dashboard/my-week. It paints the same card the
// app gets (GET /api/week-story/card, #312) on the ACTIVITY week, Monday–Sunday, and only decides
// how numbers read and which weeks are reachable. Pinned by weekCardWeb.test.ts.

import type { WeekCard } from './ios-card';
import { addDays } from './model';

export type { WeekCard };

/** The Monday of the activity week holding `day` (YYYY-MM-DD). */
export function mondayOf(day: string): string {
  const wd = new Date(`${day}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(day, wd === 0 ? -6 : 1 - wd);
}

/** A `?week=` value the route accepts: a real Monday, not in the future. Anything else = default week. */
export function cleanWeekParam(raw: string | null, today: string): string | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(`${raw}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw || d.getUTCDay() !== 1) return null;
  return raw > today ? null : raw;
}

/** The next week is reachable only while its Monday is not after the current week's Monday. */
export function nextWeek(weekStart: string, today: string): string | null {
  const next = addDays(weekStart, 7);
  return next <= mondayOf(today) ? next : null;
}
export const prevWeek = (weekStart: string) => addDays(weekStart, -7);

/** "5:33" — rounded to the second first, so 332.6 s never reads "5:60". */
export function paceLabel(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return '';
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "3:48:20" / "48:20" for the week's moving time. */
export function durationLabel(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** One decimal, no trailing ".0" — "41.1", "30". */
export const kmLabel = (km: number) => String(Math.round(km * 10) / 10);

/** Share of the plan as a whole percent, capped like the server (150%). */
export function planPct(share: number): number {
  return Math.round(Math.min(Math.max(share, 0), 1.5) * 100);
}

/** Bar heights 0..1 for the 7 days, Monday first; a zero day is a stub, the biggest day is 1. */
export function dayBars(dayKm: readonly number[]): number[] {
  const days = Array.from({ length: 7 }, (_, i) => Math.max(0, Number(dayKm[i]) || 0));
  const top = Math.max(...days);
  return days.map((k) => (top > 0 ? k / top : 0));
}

/** Change vs last week, as a signed whole percent; null without a last week to compare. */
export function vsLastWeekPct(km: number, lastWeekKm: number | null): number | null {
  if (lastWeekKm == null || lastWeekKm <= 0) return null;
  return Math.round(((km - lastWeekKm) / lastWeekKm) * 100);
}

/** "+12%" / "−8%" / "0%" — with a real minus sign, wrapped LTR by the caller. */
export function signedPct(n: number): string {
  return n > 0 ? `+${n}%` : n < 0 ? `−${Math.abs(n)}%` : '0%';
}
