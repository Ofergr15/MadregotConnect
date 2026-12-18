/**
 * The book's vocabulary — the words for the things `lib/academy/library.ts` names in English.
 *
 * Its own file because both the list and the editor need it, and the two must agree: a coach
 * picks `קצב סף` in the form and then has to recognise the same two words on the row they just
 * wrote. When the list held these and the editor imported them from it, the editor's import
 * made a cycle the moment the list needed the editor back.
 *
 * The words themselves live in messages/{he,en}.json under `academyBookVocab` (i18n sweep 4):
 * `kind_<LibraryKind>` and `zone_<zone>`.
 */

import { useTranslations } from 'next-intl';
import type { LibraryKind } from '@/lib/academy/library';

/**
 * The efforts with a name of their own.
 *
 * `threshold` is `קצב סף` — the phrase the mockup writes into the list row itself, and the one
 * Ofer uses out loud. An effort with no name of its own falls through to its percentage, which
 * is the mockup's second row (`102% מהסף`) and the general case: the book can hold any
 * intensity, not only the six the editor offers.
 */
export const NAMED_ZONES = ['easy', 'marathon_pace', 'tempo', 'threshold', 'interval', 'sprint'] as const;

const isNamedZone = (zone: string): boolean => (NAMED_ZONES as readonly string[]).includes(zone);

export interface BookVocab {
  /** A kind's name: `intervals` → `אינטרוולים`. */
  kind: (kind: LibraryKind) => string;
  /** An effort's own name, or null when it has none (the caller prints its percentage). */
  zone: (zone: string | null | undefined) => string | null;
}

export function useBookVocab(): BookVocab {
  const t = useTranslations('academyBookVocab');
  return {
    kind: (kind) => t(`kind_${kind}`),
    zone: (zone) => (zone && isNamedZone(zone) ? t(`zone_${zone}`) : null),
  };
}
