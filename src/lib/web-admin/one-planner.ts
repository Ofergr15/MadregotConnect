import { ADMIN_BASE } from '@/components/web-admin/nav';

// One planner on the website: the week table, for everybody (the switches of planner-door.ts, all three on for this person). The
// address says whom the week is for: nothing = the club, `athleteId` = one trainee, `to` = a pack, a level of the academy or a
// coach's trainees (docs/contracts/group-weeks.md). Every other page that used to write a week leads to one of these.

export type WeekFor = { athleteId?: string | null; to?: string | null };

const TO_RE = /^(pack:[123]|level:\d{1,2}|coach:[0-9a-f-]{36})$/i;
/** A group of the address, or null: nobody else's words reach a request. */
export const groupOf = (raw: string | null | undefined): string | null => (raw && TO_RE.test(raw) ? raw : null);

/** The one planner, open on this week for these people. Without a week it opens the one that is planned now. */
export function plannerUrl(who: WeekFor = {}, week?: string | null): string {
  const q = new URLSearchParams();
  if (week) q.set('week', week);
  if (who.athleteId) q.set('athleteId', who.athleteId);
  else if (who.to) q.set('to', who.to);
  const s = q.toString();
  return `${ADMIN_BASE}/workouts${s ? `?${s}` : ''}`;
}

export interface GroupTargets {
  packs: Array<{ to: string; pack: number; withFourth?: number; runners: number; own: boolean }>;
  levels: Array<{ to: string; name: string; trainees: number }>;
  coaches: Array<{ to: string; name: string; mine: boolean; trainees: number }>;
}
