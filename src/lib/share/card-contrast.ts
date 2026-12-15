import { ACCENT_HEX, type ShareAccent } from '@/lib/feed/share-image';
import { readableColor, type WorkoutBackground } from '@/lib/share/workout-look';
import type { ContrastPair } from '@/lib/color/contrast';

/** The club's blue: the lightest stop of the card's brand gradient (lib/feed/share-image drawBrandGradient). */
export const CLUB_CARD_BLUE = '#1525FF';

/**
 * T-17: the pairs the pack-share card's two colour pickers are checked on (staff, quality session ›
 * "להחיל על N הדבוקות"):
 *
 *  - the background colour (bg 'color') carries the card's white numbers — graded as LARGE text
 *    (3:1): the numbers are the card's big type. The colour graded is the one the card really
 *    draws (readableColor: the pick darkened until white reads at 3:1), at its lightest stop —
 *    the gradient only darkens from there, so this is the worst place on the card.
 *  - the line colour (accent) sits on the card's background — graded as a UI part (3:1), against
 *    the same lightest stop of the colour, or of the club blue.
 *
 * A photo or a clear sticker has no one colour under the accent, so nothing is graded there.
 */
export function cardContrastPairs(p: { bg: WorkoutBackground; bgColor: string; accent: ShareAccent; accentOk: boolean }): ContrastPair[] {
  const surface = p.bg === 'color' ? readableColor(p.bgColor) : p.bg === 'club' ? CLUB_CARD_BLUE : null;
  const pairs: ContrastPair[] = [];
  if (p.bg === 'color' && surface) pairs.push({ key: 'bg-text', label: 'מספרים לבנים על הרקע (אחרי הכהיה אוטומטית)', fg: '#ffffff', bg: surface, use: 'large' });
  // A white line on a picked colour is the same pair as the white numbers: said once.
  const sameAsNumbers = p.bg === 'color' && ACCENT_HEX[p.accent].toLowerCase() === '#ffffff';
  if (p.accentOk && surface && !sameAsNumbers) pairs.push({ key: 'accent-bg', label: 'צבע הקו על הרקע', fg: ACCENT_HEX[p.accent], bg: surface, use: 'ui' });
  return pairs;
}
