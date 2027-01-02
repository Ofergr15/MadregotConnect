/**
 * What a member reads when connecting Garmin did not work: a key in `profile`, never the server's own text (it is
 * Hebrew only, or English only when the failure was not expected). The routes answer with a sentence and a status and
 * no code, so the sentence is recognised here; one that is not known reads as the general failure.
 */
export type GarminErrorKey =
  | 'garminRateLimited' | 'garminLocked' | 'garminBadDetails' | 'garminBadCode' | 'garminStartAgain' | 'garminMissing' | 'garminFailed';

const KNOWN: Array<[string, GarminErrorKey]> = [
  // These two come with a code, and the page says `garminBusy` for it first (lib/garmin/use-busy-text).
  ['החיבור ל-Garmin לא מצליח כרגע', 'garminRateLimited'],
  ['לנסות שוב בעוד דקה', 'garminRateLimited'],
  ['נחסם', 'garminLocked'],
  ['קוד אימות שגוי', 'garminBadCode'],
  ['לא קיבלה את האימייל', 'garminBadDetails'],
  ['בדקו את הפרטים', 'garminBadDetails'],
  ['את ההתחברות מחדש', 'garminStartAgain'],
  ['יש להזין', 'garminMissing'],
];

export function garminErrorKey(status: number, data: unknown): GarminErrorKey {
  const said = String((data as { error?: unknown } | null)?.error ?? '');
  const known = KNOWN.find(([part]) => said.includes(part));
  if (known) return known[1];
  return status === 429 ? 'garminRateLimited' : 'garminFailed';
}
