'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { JOURNEY, JourneyCard, JourneyHero, JourneyScreen, PrimaryButton } from '@/components/onboarding/journey-ui';
import { HONEYPOT_FIELD } from '@/lib/academy/intake';
import { contactAge, needsParent, readU21Contact, U21_CONTACT_MIN_AGE, type U21ContactErrors, type U21ContactField } from '@/lib/u21/contact';

type Values = Record<U21ContactField, string>;
/** Why it was not sent. `no_answer`: it may have been, and sending again opens no second request. */
type Failure = 'offline' | 'no_answer' | 'too_many' | 'closed' | 'not_sent';

const EMPTY: Values = { fullName: '', birthDate: '', phone: '', parentPhone: '' };
const ORDER: readonly U21ContactField[] = ['fullName', 'birthDate', 'phone', 'parentPhone'];
const INPUT = {
  fullName: { type: 'text', autoComplete: 'name' },
  birthDate: { type: 'date', autoComplete: 'bday' },
  phone: { type: 'tel', autoComplete: 'tel' },
  parentPhone: { type: 'tel', autoComplete: 'off' },
} as const;

/**
 * A plain form, before the join screen is drawn. What was typed stays on the page until it is sent, whatever the answer; it is kept in
 * no storage of the browser. `ph-no-capture`, and nothing of analytics is loaded here (lib/analytics/posthog.ts).
 */
export function U21ContactForm() {
  const t = useTranslations('u21Contact');
  const mail = useTranslations('legalPages')('contactEmail');
  const [values, setValues] = useState<Values>(EMPTY);
  const [errors, setErrors] = useState<U21ContactErrors>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  const [trap, setTrap] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const sending = useRef(false);

  const age = contactAge(values.birthDate);
  const tooYoung = age !== null && age < U21_CONTACT_MIN_AGE;
  const parent = needsParent(age);

  const set = (key: U21ContactField, value: string) => {
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    setFailure(null);
  };
  const show = (found: U21ContactErrors) => {
    setErrors(found);
    const first = ORDER.find((k) => found[k]);
    if (first) setTimeout(() => document.getElementById(`u21-${first}`)?.focus(), 0);
  };

  async function send() {
    if (sending.current) return;
    setFailure(null);
    const { errors: found } = readU21Contact(values);
    if (found) return show(found);
    if (navigator.onLine === false) return setFailure('offline');
    sending.current = true;
    setBusy(true);
    try {
      const { parentPhone, ...own } = values;
      const res = await fetch('/api/u21/contact', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...own, ...(parent ? { parentPhone } : {}), [HONEYPOT_FIELD]: trap }),
      });
      const answer = (await res.json().catch(() => null)) as { ok?: boolean; code?: string; errors?: U21ContactErrors } | null;
      if (res.ok && answer?.ok === true) {
        setValues(EMPTY);
        setSent(true);
        window.scrollTo(0, 0);
      } else if (answer?.errors) show(answer.errors);
      else if (res.status === 429) setFailure('too_many');
      else if (answer?.code === 'feature_off') setFailure('closed');
      else setFailure(answer?.code && answer.code !== 'no_answer' ? 'not_sent' : 'no_answer');
    } catch {
      setFailure('no_answer');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className="ph-no-capture">
        <JourneyScreen testId="u21-contact-sent" hero={<JourneyHero compact title={t('sentTitle')} subtitle={t('sentBody')} />} actions={<PrimaryButton href="/register">{t('close')}</PrimaryButton>}>
          <JourneyCard><p role="status"><span className="block text-sm">{t('sentTrack')}</span><b className="text-xl">U21</b></p></JourneyCard>
        </JourneyScreen>
      </div>
    );
  }

  const words = (key: U21ContactField): string | null => {
    if (key === 'birthDate' && tooYoung) return null;
    const e = errors[key];
    return e && e !== 'under_16' ? t(`error.${key}.${e}`) : null;
  };
  const hint = { fullName: null, birthDate: null, phone: t('phoneHint'), parentPhone: t('parentPhoneHint') };

  return (
    <form className="ph-no-capture" noValidate onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <JourneyScreen
        testId="u21-contact"
        hero={<JourneyHero compact title={t('title')} subtitle={t('subtitle')} />}
        actions={
          <>
            {failure && <p role="alert" className="text-center text-sm font-bold" style={{ color: JOURNEY.red }}>{t(`failure.${failure}`)}</p>}
            <PrimaryButton type="submit" disabled={busy || tooYoung}>{busy ? t('sending') : failure ? t('sendAgain') : t('send')}</PrimaryButton>
          </>
        }
      >
        <p className="px-1 text-sm">{t('manual')}</p>
        {ORDER.filter((k) => k !== 'parentPhone' || parent).map((k) => {
          const wrong = words(k);
          const under = wrong ?? hint[k];
          return (
            <div key={k}>
              <label htmlFor={`u21-${k}`} className="block text-sm font-bold" style={{ color: JOURNEY.ink }}>{t(k)}</label>
              <input
                id={`u21-${k}`} {...INPUT[k]} value={values[k]} onChange={(e) => set(k, e.target.value)} dir={k === 'fullName' ? 'auto' : 'ltr'} maxLength={k === 'fullName' ? 80 : 24}
                aria-invalid={!!wrong} aria-describedby={under ? `u21-${k}-under` : undefined}
                className="mt-1 min-h-[50px] w-full rounded-2xl border bg-white px-3.5 text-end text-base text-ink-900" style={{ borderColor: wrong ? JOURNEY.red : JOURNEY.line }}
              />
              {under && <p id={`u21-${k}-under`} role={wrong ? 'alert' : undefined} className="mt-1 px-1 text-[13px]" style={{ color: wrong ? JOURNEY.red : JOURNEY.soft }}>{under}</p>}
              {k === 'birthDate' && tooYoung && (
                <p role="alert" className="mt-1 px-1 text-[13px]" style={{ color: JOURNEY.soft }}>
                  {t('under16')} <a href={`mailto:${mail}`} className="inline-flex min-h-[44px] items-center font-bold underline">{t('writeToStaff')}</a>
                </p>
              )}
            </div>
          );
        })}
        {/* A field no person sees: whoever fills it is a script (lib/academy/intake.ts). */}
        <input type="text" name={HONEYPOT_FIELD} value={trap} onChange={(e) => setTrap(e.target.value)} tabIndex={-1} autoComplete="off" aria-hidden className="absolute -start-[9999px] h-px w-px opacity-0" />
      </JourneyScreen>
    </form>
  );
}
