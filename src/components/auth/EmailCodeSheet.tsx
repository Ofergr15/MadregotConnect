'use client';
import { postLoginPath } from '@/lib/auth/landing';
import { returnToOr } from '@/lib/auth/return-to';

// "No Strava? Sign in with a code by email" — the way in for a member without
// Strava (lib/auth/email-code). Two steps in one sheet: the address, then the six
// digits. `autocomplete="one-time-code"` lets iOS offer the code from the mail
// notification, so on an iPhone it is usually one tap.
// Drawn like the website's sign-up (components/join/SignupFlow), since 31.12.

import { helpWhatsAppHref } from '@/lib/help-whatsapp';
import Image from 'next/image';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { getSupabase } from '@/lib/supabase/client';
import { useStravaLogin } from '@/lib/auth/use-strava-login';
import type { LoginErrorText } from '@/lib/auth/login-error';
import { cn } from '@/lib/utils';
import { DOOR_GRID, DoorSide, FOCUS, INPUT, PRIMARY } from '@/components/join/door';

const LINK = cn('inline-flex min-h-[44px] items-center rounded-xl px-1 text-base text-[#55555B] underline disabled:opacity-60', FOCUS);

/** `notice`: why a sign-in that left this page (Strava) came back without a session. */
export function EmailCodeSheet({ open, onOpenChange, notice }: { open: boolean; onOpenChange: (o: boolean) => void; notice?: LoginErrorText | null }) {
  const t = useTranslations('emailCodeSheet');
  const locale = useLocale();
  const help = helpWhatsAppHref(t('helpMessage'));
  const router = useRouter();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server gives one answer for every address (`signin_neutral_answer`): one sentence then says all there is to say.
  const [neutral, setNeutral] = useState(false);
  const strava = useStravaLogin();

  const post = (body: object) => fetch('/api/auth/email-code', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!email.trim()) return setError(t('missingEmail'));
    setError(null);
    setBusy(true);
    try {
      const res = await post({ action: 'send', email: email.trim() });
      if (res.status === 429) throw new Error(t('tooMany'));
      if (res.status === 503) throw new Error(t('notActive'));
      if (res.status === 502) throw new Error(t('sendFailed'));
      if (!res.ok) throw new Error(t('badAddress'));
      const said = (await res.json().catch(() => null)) as { neutral?: boolean } | null;
      setNeutral(said?.neutral === true);
      setStep('code');
      setCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('generic'));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e?: React.FormEvent) => {
    e?.preventDefault();
    // Said here, so a short code never costs one of the tries.
    if (code.length !== 6) return setError(t('missingCode'));
    setError(null);
    setBusy(true);
    try {
      const res = await post({ action: 'verify', email: email.trim(), code });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error === 'wrong-code'
          ? (data.left ? t('wrongCodeLeft', { left: data.left }) : t('wrongCode'))
          : t('expired'));
      }
      // The same adoption as every other login on this page (see /api/admin/login).
      if (data.session?.access_token && data.session?.refresh_token) {
        await getSupabase().auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
      }
      localStorage.setItem('athlete_id', data.athleteId);
      localStorage.setItem('athlete_name', data.name || '');
      localStorage.setItem('athlete_email', data.email);
      if (data.groupId) localStorage.setItem('athlete_group_id', data.groupId);
      else localStorage.removeItem('athlete_group_id');
      router.push(returnToOr(postLoginPath({ role: data.role, isAcademy: data.isAcademy, groupId: data.groupId })));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('generic'));
    } finally {
      setBusy(false);
    }
  };

  const back = () => {
    if (step === 'email') return onOpenChange(false);
    setStep('email');
    setError(null);
  };
  const wrong = error || (step === 'email' ? strava.error : null);
  const alert = wrong && <p id="signin-wrong" role="alert" className="mt-2 text-[15px] font-semibold leading-snug text-[#B42318]">{wrong}</p>;
  const edge = { borderColor: wrong ? '#B42318' : '#CFCDC6' };
  const backButton = (
    <button type="button" onClick={back} className={cn('inline-flex h-12 items-center gap-1 rounded-xl px-3 text-[17px] font-semibold text-ink-900', FOCUS)}>
      <ChevronRight className="h-6 w-6 ltr:rotate-180" aria-hidden="true" />{t('back')}
    </button>
  );
  const h1 = 'mt-4 text-center text-[30px] font-bold leading-[1.15] tracking-tight text-ink-900';
  const small = 'text-[15px] leading-relaxed text-[#55555B]';

  // Another screen takes the place of this one, and its scroll with it.
  useEffect(() => { if (open) window.scrollTo(0, 0); }, [open, step]);
  if (!open) return null;
  return (
    // A page of its own in the normal flow, not a layer over another page: Safari's floating bar shows what lies
    // under a fixed layer, and a bottom drawer was pushed off-screen by the keyboard ("everything jumps up", 25.11).
    <main dir={locale === 'he' ? 'rtl' : 'ltr'} className={cn('min-h-viewport bg-[#F6F5F1] font-normal text-ink-900', DOOR_GRID)}>
      <div className="mx-auto flex min-h-viewport w-full max-w-[520px] flex-col">
        {/* The photo takes the height the form leaves free, on every phone. */}
        <div className="relative h-[clamp(96px,calc(100svh-530px),300px)] shrink-0 overflow-hidden lg:hidden">
          <Image src="/images/signup-stairs.jpg" alt="" fill priority sizes="520px" className="object-cover object-[50%_60%]" />
          <div className="absolute inset-x-0 top-0 bg-gradient-to-b from-[#FBF6EC]/95 to-[#FBF6EC]/0 px-2 pb-3 pt-[calc(6px+env(safe-area-inset-top))]">{backButton}</div>
        </div>
        <div className="relative -mt-6 flex flex-1 flex-col rounded-t-[28px] bg-[#F6F5F1] px-6 pt-[26px] lg:mt-0 lg:justify-center lg:rounded-none lg:px-10 lg:pt-4">
          <Image src="/images/madregot-club-logo.png" alt="MADREGOT CLUB" width={168} height={44} className="mx-auto h-11 w-auto" />
          <div className="-ms-3 mt-3 hidden lg:block">{backButton}</div>
          {step === 'email' ? (
            <form noValidate onSubmit={send}>
              <h1 className={h1}>{t('title')}</h1>
              {notice && (
                <div role="alert" className="mt-4 rounded-xl bg-[#FBE9E7] px-3.5 py-2.5 text-base font-semibold leading-snug text-[#A12A1B]">
                  {notice.text}
                  {notice.debug && <p className="mt-1 text-sm font-normal">{t.rich('reportCode', { code: notice.debug, bdi: (c) => <bdi dir="ltr">{c}</bdi> })}</p>}
                </div>
              )}
              <label htmlFor="signin-email" className="mb-2 mt-5 block text-[17px] font-semibold leading-tight">{t('emailLabel')}</label>
              <input
                id="signin-email" type="email" inputMode="email" autoComplete="email" dir="ltr" required
                value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@mail.com"
                aria-invalid={!!wrong} aria-describedby={wrong ? 'signin-wrong' : undefined}
                className={cn(INPUT, 'h-14')} style={edge}
              />
              {alert}
              <button type="submit" disabled={busy} className={cn(PRIMARY, 'mt-3.5')}>{busy ? t('sending') : t('sendCode')}</button>
              <div className="my-4 flex items-center gap-3 text-[15px] text-[#55555B]"><span className="h-px flex-1 bg-[#DAD8D1]" />{t('or')}<span className="h-px flex-1 bg-[#DAD8D1]" /></div>
              {/* 12 of 62 members joined through Strava and have no real email on file (25.11), so
                  Strava sign-in stays available here as the fallback for them. */}
              <button type="button" disabled={busy || strava.loading} onClick={strava.signIn}
                className={cn('flex min-h-[56px] w-full items-center justify-center rounded-[18px] border-[1.5px] border-[#1D1E26] bg-white px-5 text-[17px] font-bold text-ink-900 disabled:opacity-60', FOCUS)}>
                {t('strava')}
              </button>
              <p className={cn(small, 'mt-2.5 text-center')}>{t('stravaHint')}</p>
            </form>
          ) : (
            <form noValidate onSubmit={verify}>
              <h1 className={h1}>{t('codeTitle')}</h1>
              <p className="mt-2 text-center text-base leading-normal text-[#55555B]">
                {t.rich(neutral ? 'neutral' : 'sentTo', { email: email.trim(), bdi: (chunks) => <bdi dir="ltr" className="font-semibold text-ink-900">{chunks}</bdi> })}
              </p>
              {/* For everybody: the page never says who is known. Seen without a tap (Ofer, 2027-01-01). */}
              <div className="mt-3 rounded-2xl bg-white px-4 pb-1 pt-3 text-base leading-normal text-ink-900">
                <p>{t('waitingApproval')}</p>
                <a href="/register" className={cn('inline-flex min-h-[44px] items-center font-semibold underline', FOCUS)}>{t('toJoin')}</a>
              </div>
              <input
                aria-label={t('codeLabel')} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7} dir="ltr" required autoFocus
                value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, '').slice(0, 6))} placeholder="000000"
                aria-invalid={!!wrong} aria-describedby={wrong ? 'signin-wrong' : undefined}
                className={cn('mt-[18px] h-[76px] w-full rounded-[20px] border-2 bg-white pl-2.5 text-center text-4xl font-bold tracking-[10px] text-ink-900 placeholder:text-[#9A9890]', FOCUS)}
                style={{ borderColor: wrong ? '#B42318' : '#1D1E26' }}
              />
              {alert}
              <button type="submit" disabled={busy} className={cn(PRIMARY, 'mt-3.5')}>{busy ? t('checking') : t('signIn')}</button>
              <div className="mt-2 flex justify-between">
                <button type="button" onClick={() => send()} disabled={busy} className={LINK}>{t('resend')}</button>
                <button type="button" onClick={back} className={LINK}>{t('otherEmail')}</button>
              </div>
              {/* Nothing comes for an address the club doesn't have — say what to do then,
                  rather than leave them waiting (Chen Becher, 2026-10-20). Folded, so the screen stays the code alone. */}
              <details className={cn(small, 'mt-3 rounded-2xl bg-white px-4')}>
                <summary className={cn('flex min-h-[48px] cursor-pointer list-none items-center justify-between text-base font-semibold text-ink-900 [&::-webkit-details-marker]:hidden', FOCUS)}>
                  {t('noCode')}<ChevronDown className="h-5 w-5" aria-hidden="true" />
                </summary>
                {!neutral && <p>{t('notArrived')}</p>}
                {help && <a href={help} target="_blank" rel="noopener noreferrer" className={cn('inline-flex min-h-[44px] items-center font-semibold text-ink-900 underline', FOCUS)}>{t('whatsapp')}</a>}
              </details>
            </form>
          )}
          {/* For everybody, whatever the address: the screen never says whether it is known. */}
          <div className="mt-3 pb-[max(14px,env(safe-area-inset-bottom))] text-center">{step === 'email' && <a href="/register" className={LINK}>{t('toJoin')}</a>}</div>
        </div>
      </div>
      <DoorSide />
    </main>
  );
}
