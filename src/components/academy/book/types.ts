import type { ParsedWorkout } from '@/lib/ai/types';
import type { LibraryKind, LibraryStep } from '@/lib/academy/library';
import type { BookStep } from '@/lib/academy/book-steps';
import type { SeniorPick } from '@/lib/academy/senior-pick';
import type { Lane } from '@/lib/academy/group-lane';
import type { PaceAdjust } from '@/lib/academy/pace-kinds';
import type { MessageApproval } from '@/lib/plan-builder/message-approval';

/** GET /api/academy/day-plan */
export interface DayPlanData {
  date: string;
  weekStart: string;
  dayOfWeek: number;
  trainee: {
    id: string;
    name: string;
    bandNumber: number | null;
    lane: Lane;
    bandLane: Lane | null;
    thresholdSec: number | null;
    /** 'band' = no test yet, `thresholdSec` is the band's reference (day-send.ts). */
    paceBasis?: 'test' | 'band' | 'coach' | null;
    /** The coach's pace update in force that week (`{}` = none). Every pace drawn goes through it. */
    paceAdjust?: PaceAdjust;
    hasGarmin: boolean;
  };
  /** Every `paceAdjust` was not read: {} is then not "none". */
  paceAdjustUnread?: true;
  lanesDiffer: boolean;
  hasClubWeek: boolean;
  senior: SeniorPick;
  existing: ParsedWorkout[];
  /** The server checks a send's `expected` (lib/academy/day-expected). Absent: it would ignore it, so it is not sent. */
  checksExpected?: boolean;
  /** Item 142: the message of a send to more than one waits for an approval; 'unread' = not known. Absent: it does not. */
  messageApproval?: MessageApproval;
  /** That day, already in their plan, as an editable draft — re-open, fix, resend. */
  existingEdit?: SeniorPick['today'] | null;
  others: Array<{ id: string; name: string; thresholdSec: number | null; paceBasis?: 'test' | 'band' | 'coach' | null; paceAdjust?: PaceAdjust; hasGarmin: boolean; lane: Lane | null; busy: boolean }>;
}

/** The workout on its way from a source to the watch. */
export interface Draft {
  source: 'senior' | 'book' | 'quick';
  name: string;
  notes: string | null;
  /** The book entry it came from, for the use count. Null for anything else. */
  entryId: string | null;
  kind: LibraryKind;
  /** As it came from its source — what "↺ כמו בתוכנית" goes back to. */
  original: BookStep[] | null;
  /** The editable model; null when the source is richer than the adjust screen draws. */
  model: BookStep[] | null;
  /** The stored shape, used as-is when there is no model. */
  steps: LibraryStep[];
}

export interface SendResult {
  athleteId: string;
  name: string;
  status: 'sent' | 'saved' | 'skipped' | 'failed';
  reason?: string;
  detail?: string | null;
  /** With 'failed' and 'push-failed': saved, and kept off the watch on purpose (lib/watch/monitor-only.ts). */
  monitorOnly?: true;
  /** 'band' when the trainee has no test yet and was priced from their band. */
  paceBasis?: 'test' | 'band' | 'coach';
  /** Item 142: saved, and their message waits for an approval, or could not be put to the owner and is not sent. */
  messageWaits?: true;
  messageLost?: true;
}
