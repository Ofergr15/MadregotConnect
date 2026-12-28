import { notifySignInChanged } from '@/lib/email';
import { msg } from '@/lib/notifications/catalog';
import { notifyAthlete } from '@/lib/push';

export type SignInChange = 'password' | 'link' | 'apple';

/**
 * "The way into your account changed", to the member's own phones, their notifications and their mail: a password was chosen
 * (`password`), the staff sent a link for one (`link`), an Apple account was connected (`apple`). No category: nothing they switched
 * off stops it. Never throws; logs no address.
 */
export async function tellSignInChanged(who: { athleteId: string; email: string; name: string | null }, change: SignInChange): Promise<void> {
  const failed = (what: string, err: unknown) => console.error(`[sign-in changed] the ${what} was not sent`, { athleteId: who.athleteId, code: (err as { code?: string } | null)?.code ?? 'failed' });
  await Promise.all([
    (async () => {
      const sent = await notifyAthlete({
        athleteId: who.athleteId, actorAthleteId: who.athleteId, kind: 'sign_in_changed', url: '/dashboard/profile', tag: `sign-in-changed-${change}`,
        copy: (locale) => ({ title: msg(locale, `signInChanged.${change}.title`), body: msg(locale, `signInChanged.${change}.body`) }),
      });
      if (sent.lost) failed('notice', null);
    })().catch((err) => failed('notice', err)),
    (async () => {
      const mail = await notifySignInChanged({ ...who, change });
      if (!mail.ok && mail.status !== 'skipped') failed('mail', mail);
    })().catch((err) => failed('mail', err)),
  ]);
}
