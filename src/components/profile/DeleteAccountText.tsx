'use client';

import { useFormatter, useTranslations } from 'next-intl';
import type { AskDelete } from '@/lib/account/ask-delete';

/** Whom to write to: the app's address (TECH_EMAIL in lib/email, which a browser file can't import). */
export const DELETE_CONTACT = 'app@madregot.app';

/**
 * What a member is told before asking the club to delete the account, the button, and the answer. The words are here and
 * in `profile.deleteAsk` (messages), nowhere else. They say what the club's step does today (`anonymise_athlete`,
 * docs/data-retention.md), not more.
 *
 * When `self_delete_everything` is on AND the website uses that deletion: `stays` goes, except the run numbers, and what
 * it named moves to `goes`; `request` goes too, because nothing waits for the club any more. The manual step alone
 * changes nothing here.
 */
export function DeleteAccountText({ state, onSend }: { state: 'idle' | 'sending' | AskDelete; onSend: () => void }) {
  const t = useTranslations('profile');
  const format = useFormatter();
  const answer = typeof state === 'string' ? null : state;
  if (answer && answer.state !== 'error') {
    const since = answer.state === 'already' && answer.since ? new Date(answer.since) : null;
    const text = answer.state === 'reported' ? t('deleteReported')
      : answer.state === 'sent' ? t('deleteSent')
      : since ? t('deleteAlreadySince', { date: format.dateTime(since, { day: 'numeric', month: 'long' }) }) : t('deleteAlready');
    return <p role="status" className="text-sm leading-relaxed text-ink-500">{text}</p>;
  }
  return (
    <>
      <div className="space-y-3 text-sm leading-relaxed text-ink-500">
        <p>{t('deleteAsk.request')}</p>
        <p><b className="text-ink-900">{t('deleteAsk.goesTitle')}</b> {t('deleteAsk.goes')}</p>
        <p><b className="text-ink-900">{t('deleteAsk.staysTitle')}</b> {t('deleteAsk.stays')}</p>
        <p>{t('deleteAsk.contact')} <a href={`mailto:${DELETE_CONTACT}`} dir="ltr" className="font-bold underline">{DELETE_CONTACT}</a></p>
      </div>
      {answer && <p role="alert" className="text-sm text-accent-red">{t('deleteFailed')}</p>}
      <button
        type="button"
        disabled={state === 'sending'}
        onClick={onSend}
        className="min-h-[52px] w-full rounded-2xl bg-accent-red text-base font-extrabold text-white disabled:opacity-60"
      >
        {t('deleteSend')}
      </button>
    </>
  );
}
