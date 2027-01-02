import Link from 'next/link';

import { JourneyHero, JourneyScreen, NextCard } from '@/components/onboarding/journey-ui';
import { HandoffFinish } from './HandoffFinish';

/**
 * The last page of a Strava login that started inside the app.
 *
 * We are running in iOS's in-app browser sheet — the one a standalone PWA is
 * forced to open for a cross-origin navigation. The login is done and parked in
 * login_handoffs; the app underneath is polling for it and will pick it up the
 * instant it is in the foreground again. All that is left is telling the member
 * to close this sheet, because nothing on the page can close it for them: the ✕
 * belongs to iOS, not to the document.
 *
 * Deliberately a server component with the Hebrew inline (as /auth/resolve does):
 * no session, no client hooks, no translation bundle. It renders on the first
 * paint even on a bad connection, which matters because it is the only
 * instruction the member gets.
 *
 * <HandoffFinish> is what decides the instruction is TRUE. This page used to be
 * served to every browser that finished a Strava login, including ones with no ✕
 * to press — see that file. It stays server-rendered; the client component only
 * takes over when this browser can finish the login itself.
 */
export default function AuthHandoffPage() {
  return (
    <>
      <JourneyScreen
        hero={<JourneyHero title="התחברת בהצלחה" />}
        actions={
          // The way out when there is no ✕ to press and no app underneath — a
          // closed sheet whose app was killed, or a browser we misread. Signing in
          // again from '/' stores a verifier in THIS partition, so the second
          // attempt finishes here instead of parking for nobody. Quiet on purpose:
          // closing the sheet is still the right move in the common case.
          <Link href="/" className="flex min-h-[46px] items-center justify-center text-[16px] text-[#55555B] underline underline-offset-2">
            לא רואים כפתור סגירה? המשיכו כאן
          </Link>
        }
      >
        <NextCard label="עכשיו" title="סוגרים את החלון הזה">
          לוחצים על ✕ למעלה, והאפליקציה ממשיכה לבד.
        </NextCard>
      </JourneyScreen>
      <HandoffFinish />
    </>
  );
}
