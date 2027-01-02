import { errorCode } from '@/lib/errors/swallowed';
import { academyPlaces } from './from-request';
import { requireAcademyManager } from './pairing-server';
import { recommendPlace, type PlaceRecommendation } from './recommend-place';
import { readAcademySettings } from './settings-server';

/**
 * For somebody who asked for the club and is slower than all its packs: where in the academy. null = this caller does not run the academy (the
 * names of its coaches are not for them), or it was not read. Never fails the list it is added to.
 */
export async function academyAdvice(request: Request): Promise<((intake: unknown) => PlaceRecommendation) | null> {
  try {
    if ((await requireAcademyManager(request)).denied) return null;
    const [{ packs, coaches }, { onlineCoachId }] = await Promise.all([academyPlaces(), readAcademySettings()]);
    return (intake) => {
      // The club's form keeps the birth date apart (lib/join-flow/joiner).
      const birthDate = (intake as { joiner?: { birthDate?: unknown } } | null)?.joiner?.birthDate;
      return recommendPlace({ intake: { ...(intake as object | null), birthDate }, track: 'teams', packs, coaches, onlineCoachId });
    };
  } catch (err) {
    console.error('academy recommendation not read:', errorCode(err));
    return null;
  }
}
