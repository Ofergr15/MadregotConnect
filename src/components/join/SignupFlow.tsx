'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronDown, ChevronLeft, ChevronRight, Check } from 'lucide-react';
import { cn, israelToday } from '@/lib/utils';
import { typeClock } from '@/lib/time-entry';
import { suggestEmail } from '@/lib/join/email-typo';
import { HEARD_FROM } from '@/lib/join/intake';
import { clock, packGoal, type Distance } from '@/lib/join/pace';
import { clearDraft, readDraft, saveDraft, withoutMedical } from '@/lib/form-draft';
import { useStepHistory } from '@/lib/use-step-history';
import { helpWhatsAppHref } from '@/lib/help-whatsapp';
import { numberOnly } from '@/lib/academy/intake';
import { getSupabase } from '@/lib/supabase/client';
import { signOutEverywhere } from '@/lib/auth/sign-out';
import { trackOnb } from '@/lib/onboarding/track';
import { DOOR_GRID, DoorSide, FOCUS, INPUT, PRIMARY, WhoWeAre } from './door';
import { AlreadyIn } from '@/components/auth/AccountChoice';
import { EntryGuide, NextSteps, useGuide, wayOf } from './AfterSignup';
import { TrackIcon } from './TrackIcon';
import {
  EMPTY, HEALTH_STORED, PACK_RANGES, TRACK_NAME, academyBody, ageNow, clubBody, isAcademy, isMinor, problemsIn, stepsOf, u21Body,
  SIGNED_IN_AS_KEY, type Answers, type FlowStep, type Known, type Problems, type Track,
} from '@/lib/join/signup-flow';

/**
 * The website's sign-up in the 31.12 design (switch `web_signup_v3`): the club, the two academies and U21 on one page. It draws and sends;
 * the rules are lib/join/signup-flow.ts, and the three routes it sends to are the ones the older forms use. A personal academy invitation
 * (/academy-register?i=…, AcademySwitch) opens it too: with the two academy tracks only, and what the card knows filled in.
 *
 * `ph-no-capture`: health answers and the details of minors are typed here.
 */
interface Draft { track: Track | null; a: Partial<Answers>; noMarathon: boolean }
interface Pack { id: string; name: string; index: number; marathonGoal?: string | null }
type End = 'new' | 'pending' | 'member' | 'u21' | 'accepted' | 'addressKept';
export interface Invite { token: string; known: Known }
const SIGN_IN_ENDS: End[] = ['member', 'accepted', 'addressKept'];
type Failure = 'tooMany' | 'closed' | 'failed';

const STRIPE = ['#16A34A', '#E3A008', '#FF5315'];
const LINE = '#CFCDC6';
const INK = '#1D1E26';
const RED = '#B42318';
const CARD = 'rounded-[25px] bg-white shadow-[0_0_0_.5px_rgba(29,30,38,.08),0_1px_2px_rgba(29,30,38,.04),0_4px_14px_rgba(29,30,38,.05)]';
const TIME = 'w-full bg-transparent text-center text-[40px] font-extrabold leading-tight tracking-tight text-ink-900 placeholder:text-[#9A9890] focus:outline-none';
/** The academy asks for a half marathon or 10 km, the club for the marathon first. */
const startOf = (track: Track | null): Answers => (isAcademy(track) ? { ...EMPTY, dist: 'half' } : EMPTY);
const pick = (on: boolean) => cn('rounded-[20px] border-2 bg-white font-bold text-ink-900', FOCUS, on ? 'border-[#1D1E26]' : 'border-transparent');

interface Props {
  initialTrack: Track | null;
  u21: boolean;
  src?: string;
  invite?: Invite;
  /** They came from a sign-in that found no account. */
  noAccount?: boolean;
}

export function SignupFlow({ initialTrack, u21, src = 'join', invite, noAccount = false }: Props) {
  const t = useTranslations('signupFlow');
  // One draft for each invitation: what one person typed never goes into another's link.
  const DRAFT = invite ? `signup-flow-draft:${invite.token}` : 'signup-flow-draft';
  const locale = useLocale();
  const asked = initialTrack === 'u21' && !u21 ? null : initialTrack;
  const first: FlowStep = asked === 'u21' ? 'contact' : asked ? 'details' : 'track';

  const [step, setStep] = useState<FlowStep>(first);
  const [track, setTrack] = useState<Track | null>(asked);
  const [a, setA] = useState<Answers>(() => startOf(asked));
  const [noMarathon, setNoMarathon] = useState(false);
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [typoOk, setTypoOk] = useState('');
  /** The address as it was when המשך was pressed and it looked mistyped. */
  const [typoIn, setTypoIn] = useState('');
  const [busy, setBusy] = useState(false);
  const [end, setEnd] = useState<End | null>(null);
  const guide = useGuide();
  /** Somebody is signed in on this device: their name, maybe empty. null = nobody, or they chose to fill the form. */
  const [member, setMember] = useState<string | null>(null);
  const sending = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const today = israelToday();

  const set = <K extends keyof Answers>(k: K, v: Answers[K]) => { setFailure(null); setA((was) => ({ ...was, [k]: v })); };

  // The club's packs, and whether the academy takes anybody now. Neither holds the page up.
  const [packs, setPacks] = useState<Pack[]>([]);
  const [packsRead, setPacksRead] = useState<'reading' | 'ok' | 'failed'>('reading');
  const readPacks = useCallback(() => {
    setPacksRead('reading');
    fetch('/api/public/groups').then((r) => r.json())
      .then((d) => { if (!Array.isArray(d.groups)) throw new Error('no packs'); setPacks((d.groups as Pack[]).filter((g) => g.index >= 0).sort((x, y) => x.index - y.index)); setPacksRead('ok'); })
      .catch(() => setPacksRead('failed'));
  }, []);
  const [academyOpen, setAcademyOpen] = useState(true);
  useEffect(() => {
    readPacks();
    trackOnb('register_view', { once: true, meta: { v3: true } });
    fetch(`/api/academy/registration${invite?.token ? `?invite=${invite.token}` : ''}`, { cache: 'no-store' }).then((r) => r.json()).then((d) => setAcademyOpen(d?.canRegister !== false)).catch(() => {});
  }, [readPacks, invite?.token]);

  const shown = useRef(false);
  const { go, resume, openedNew, finish } = useStepHistory<FlowStep>(first, (s) => {
    // Back from the other distances: it is the marathon that is asked again.
    if (s === 'marathon') { setNoMarathon(false); setA((was) => (was.dist === 'marathon' && !was.noRace ? was : { ...was, dist: 'marathon', noRace: false, time: '' })); }
    setTried(false); setFailure(null); setStep(s); window.scrollTo(0, 0);
  });
  // Whoever hears the page and does not see it is told where they are now.
  useEffect(() => { if (shown.current) title.current?.focus({ preventScroll: true }); shown.current = true; }, [step, end]);

  // A reload, or Back from another page: what was typed, and the step it was typed on. Not kept: the health answers, the body's
  // numbers, and anything at all of the U21 form, which minors fill.
  const [draftRead, setDraftRead] = useState(false);
  useEffect(() => {
    if (openedNew()) clearDraft(DRAFT);
    const d = readDraft<Draft>(DRAFT);
    if (d && (!asked || asked === d.track)) {
      setTrack(d.track); setA({ ...startOf(d.track), ...d.a }); setNoMarathon(d.noMarathon);
      const at = resume();
      if (at && stepsOf(d.track, d.noMarathon).includes(at)) setStep(at);
    }
    // A member here already: on Android the installed site opens every link of ours, the sign-up's too. Said before the form, not after it.
    else if (!invite && !noAccount && localStorage.getItem('athlete_id')) {
      void getSupabase().auth.getSession().then(({ data }) => { if (data.session) setMember(localStorage.getItem('athlete_name') || ''); }).catch(() => {});
    }
    const signedIn = noAccount ? readDraft<Known>(SIGNED_IN_AS_KEY) : null;
    // That sign-in opened no account, so it is not left open behind the form. Only what /auth/resolve left says there was one.
    if (signedIn) void signOutEverywhere().catch(() => {});
    const known = invite?.known ?? signedIn;
    if (known) setA((was) => ({ ...was, first: was.first || known.first || '', last: was.last || known.last || '', email: was.email || known.email || '', phone: was.phone || known.phone || '' }));
    setDraftRead(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, []);
  useEffect(() => {
    if (!draftRead || end || track === 'u21') return;
    const { history: _h, health: _x, healthMore: _m, parentPhone: _p, ...kept } = withoutMedical(a as unknown as Record<string, unknown>);
    saveDraft(DRAFT, { track, a: kept, noMarathon }, [a.first, a.last, a.email, a.phone, a.heard, a.time]);
  }, [draftRead, end, track, a, noMarathon, DRAFT]);

  const steps = stepsOf(track ?? (invite ? 'teams' : null), noMarathon);
  const at = steps.indexOf(step);
  const academy = isAcademy(track);
  const minor = !academy && isMinor(ageNow(a, today));
  const problems: Problems = useMemo(() => (tried && track ? problemsIn(step, track, a, today) : {}), [tried, track, step, a, today]);
  const wrong = (k: keyof Problems) => (problems[k] ? t(`problem.${problems[k]}`) : null);
  const list = Object.values(problems);
  const typo = step === 'details' && typoIn && typoIn === a.email.trim() && typoOk !== typoIn ? suggestEmail(typoIn) : null;

  const choose = (next: Track) => {
    if (isAcademy(next) !== academy || next === 'u21') setA((was) => ({ ...was, time: '', dist: isAcademy(next) ? 'half' : 'marathon', noRace: false }));
    setNoMarathon(false);
    setTrack(next);
    go(next === 'u21' ? 'contact' : 'details');
  };
  const focusFirst = () => setTimeout(() => document.querySelector<HTMLElement>('[data-signup] :is([aria-invalid="true"], [data-invalid] button)')?.focus(), 0);

  const next = () => {
    if (!track) return;
    if (Object.keys(problemsIn(step, track, a, today)).length) { setTried(true); focusFirst(); return; }
    if (step === 'details' && suggestEmail(a.email) && typoOk !== a.email.trim()) { setTypoIn(a.email.trim()); return; }
    if (at < steps.length - 1) { go(steps[at + 1]); return; }
    // The last step sends all of them: after a reload an earlier one may be missing what is never kept.
    const back = steps.find((s) => s !== 'track' && Object.keys(problemsIn(s, track, a, today)).length);
    if (back) { go(back); setTried(true); return; }
    void send(track);
  };

  const send = async (to: Track) => {
    if (sending.current) return;
    sending.current = true; setBusy(true); setFailure(null);
    try {
      const [url, body] = to === 'club' ? ['/api/public/signup', clubBody(a, today)]
        : to === 'u21' ? ['/api/u21/contact', u21Body(a, today)]
          : ['/api/academy/register', academyBody(to, a, { src, inviteToken: invite?.token })];
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => null) as { state?: string; code?: string; error?: string; alreadyIn?: boolean; addressKept?: boolean } | null;
      if (!res.ok || !data) {
        if (data?.error === 'invalid-email') { go('details'); setA((was) => ({ ...was, email: '' })); setTried(true); return; }
        setFailure(res.status === 429 ? 'tooMany' : (to !== 'club' && res.status === 403) || data?.code === 'feature_off' ? 'closed' : 'failed');
        return;
      }
      clearDraft(DRAFT, SIGNED_IN_AS_KEY);
      // Said only to the holder of the card's own link, whose form was sent after staff accepted them.
      setEnd(data.addressKept ? 'addressKept' : data.alreadyIn ? 'accepted' : to === 'u21' ? 'u21' : to === 'club' && (data.state === 'member' || data.state === 'pending') ? data.state : 'new');
      finish();
      window.scrollTo(0, 0);
    } catch {
      setFailure('failed');
    } finally { sending.current = false; setBusy(false); }
  };

  const h1 = (words: string, more?: string) => <h1 ref={title} tabIndex={-1} className={cn('mx-6 mt-6 text-[30px] font-bold leading-[1.15] tracking-tight text-ink-900 focus:outline-none', more)}>{words}</h1>;
  const under = (k: keyof Problems) => wrong(k) && <p id={`su-${k}-wrong`} className="mt-2 text-[15px] font-semibold" style={{ color: RED }}>{wrong(k)}</p>;
  const edge = (k: keyof Problems) => ({ borderColor: problems[k] ? RED : LINE });

  type TextKey = 'first' | 'last' | 'fullName' | 'weight' | 'height' | 'city' | 'email' | 'phone' | 'parentPhone' | 'heardOther';
  const field = (k: TextKey, label: string, o: { required?: boolean; type?: string; mode?: 'numeric' | 'decimal'; example?: string; auto?: string; ltr?: boolean } = {}) => (
    <div className="mt-[18px] min-w-0">
      <label htmlFor={`su-${k}`} className="mb-2 block text-[17px] font-semibold leading-tight text-ink-900">{label}{o.required ? ' *' : ''}</label>
      <input
        id={`su-${k}`} name={k} type={o.type ?? 'text'} inputMode={o.mode} autoComplete={o.auto ?? 'off'} placeholder={o.example} maxLength={120}
        value={a[k]} onChange={(e) => set(k, o.mode ? numberOnly(e.target.value, o.mode === 'decimal') : e.target.value)}
        dir={o.ltr ? 'ltr' : a[k] ? 'auto' : undefined} aria-required={o.required || undefined} aria-invalid={!!problems[k]} aria-describedby={problems[k] ? `su-${k}-wrong` : undefined}
        className={cn(INPUT, 'h-14 text-start', o.ltr && 'rtl:text-end')} style={edge(k)}
      />
      {under(k)}
    </div>
  );

  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, i, 15)))), [locale]);
  const thisYear = Number(today.slice(0, 4));
  const part = (k: 'day' | 'month' | 'year', options: Array<[string, string]>) => (
    <div className="relative min-w-0">
      <select
        aria-label={t(k)} value={a[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={!!problems.birth && (!a[k] || problems.birth !== 'birthMissing')}
        aria-describedby={problems.birth ? 'su-birth-wrong' : undefined}
        className={cn(INPUT, 'h-14 appearance-none truncate !ps-3.5 pe-7 !text-[17px]', !a[k] && '!text-[#6B6B70]')}
        style={{ borderColor: problems.birth && (!a[k] || problems.birth !== 'birthMissing') ? RED : LINE }}
      >
        <option value="">{t(k)}</option>
        {options.map(([v, words]) => <option key={v} value={v}>{words}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute end-2.5 top-[18px] h-5 w-5 text-ink-900" aria-hidden="true" />
    </div>
  );
  const birth = (
    <div role="group" aria-labelledby="su-birth" className="mt-[18px]">
      <div id="su-birth" className="mb-2 text-[17px] font-semibold leading-tight text-ink-900">{t('birth')} *</div>
      <div className="grid grid-cols-[82px_minmax(0,1fr)_94px] gap-2">
        {part('day', Array.from({ length: 31 }, (_, i) => [String(i + 1), String(i + 1)]))}
        {part('month', months.map((m, i) => [String(i + 1), m]))}
        {part('year', Array.from({ length: 80 }, (_, i) => [String(thisYear - 10 - i), String(thisYear - 10 - i)]))}
      </div>
      {under('birth')}
    </div>
  );
  const chip = (on: boolean, words: string, onClick: () => void, key: string, bad = false) => (
    <button key={key} type="button" aria-pressed={on} onClick={onClick}
      className={cn('min-h-[48px] rounded-full border-[1.5px] bg-white px-[18px] text-[17px] text-ink-900', FOCUS, on ? 'font-bold' : 'font-medium')}
      style={{ borderColor: on ? INK : bad ? RED : LINE, boxShadow: on ? `inset 0 0 0 1px ${INK}` : undefined }}>{words}</button>
  );
  const timeBox = (label: string, example: string) => (
    <div className="rounded-[20px] border-2 bg-white p-4 text-center focus-within:outline focus-within:outline-[3px] focus-within:outline-[#D9A400]/60" style={{ borderColor: problems.time ? RED : INK }}>
      <label htmlFor="su-time" className="text-base font-semibold text-[#55555B]">{label}</label>
      <input id="su-time" dir="ltr" inputMode="numeric" autoComplete="off" placeholder={example} value={a.time} onChange={(e) => set('time', typeClock(e.target.value, 5))}
        aria-invalid={!!problems.time} className={cn(TIME, 'mt-1.5')} />
    </div>
  );
  const area = (k: 'history' | 'healthMore', label: string) => (
    <div className="mt-6">
      <label htmlFor={`su-${k}`} className="mb-2 block text-[17px] font-semibold text-ink-900">{label} *</label>
      <textarea id={`su-${k}`} rows={3} maxLength={1500} value={a[k]} onChange={(e) => set(k, e.target.value)} aria-required aria-invalid={!!problems[k]}
        className={cn(INPUT, 'resize-none py-3.5 !text-[17px] leading-snug')} style={edge(k)} />
    </div>
  );
  const section = (words: string, body: React.ReactNode) => (
    <section className={cn(CARD, 'mx-6 mt-[18px] px-5 pb-[22px] pt-5')}><h2 className="text-xl font-bold leading-tight text-ink-900">{words}</h2>{body}</section>
  );

  const draw: Record<FlowStep, () => React.ReactNode> = {
    track: () => (
      <>
        {/* Every track is seen without scrolling, on a small phone with the browser's bars too: nothing goes above this list. */}
        {h1(t('title'), 'short:mt-3 short:text-[26px]')}
        <div className={cn(CARD, 'mx-4 mt-4 overflow-hidden short:mt-2.5')}>
          {((invite ? ['teams', 'online'] : ['club', 'teams', 'online', ...(u21 ? ['u21' as const] : [])]) as Track[]).map((k, i) => {
            const shut = isAcademy(k) && !academyOpen;
            return (
              <button key={k} type="button" disabled={shut} onClick={() => choose(k)}
                className={cn('flex min-h-[84px] w-full items-center gap-4 px-[18px] py-2.5 text-start short:min-h-[66px] short:py-1.5 transition-colors enabled:hover:bg-[#FAF9F6] enabled:active:bg-[#F1EFE9]', FOCUS, 'focus-visible:!-outline-offset-4', i > 0 && 'border-t border-[#E9E7E1]')}>
                <TrackIcon track={k} />
                <span className="min-w-0 flex-1">
                  <bdi dir="ltr" className="block text-[17px] font-bold leading-tight text-ink-900 rtl:text-right">{TRACK_NAME[k]}</bdi>
                  <span className="mt-0.5 block text-[15px] text-[#55555B]">{shut ? t('academyClosed') : t(`sub.${k}`)}</span>
                </span>
                {!shut && <ChevronLeft className="h-5 w-5 shrink-0 text-[#8A8780] ltr:rotate-180" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
        {noAccount && <p role="status" className="mx-6 mt-4 text-base leading-snug text-[#55555B]">{t('noAccount')}</p>}
      </>
    ),
    details: () => (
      <>
        <h1 ref={title} tabIndex={-1} className="sr-only">{t('bar.details')}</h1>
        <div className={cn(CARD, 'mx-6 mt-4 flex items-center gap-3 !rounded-[20px] px-3.5 py-2.5')}>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-[#55555B]">{t('trackChosen')}</div>
            <bdi dir="ltr" className="block text-lg font-bold leading-tight text-ink-900 rtl:text-right">{track && TRACK_NAME[track]}</bdi>
          </div>
          <button type="button" onClick={() => go('track')} className={cn('min-h-[44px] shrink-0 rounded-full border-[1.5px] border-[#1D1E26] px-3.5 text-base font-bold text-ink-900', FOCUS)}>{t('changeTrack')}</button>
        </div>
        {section(t('who'), <>
          {academy
            ? <>{field('first', t('first'), { required: true, example: t('firstExample'), auto: 'given-name' })}{field('last', t('last'), { required: true, example: t('lastExample'), auto: 'family-name' })}</>
            : <>{field('first', t('firstLatin'), { required: true, example: 'Dana', auto: 'given-name', ltr: true })}{field('last', t('lastLatin'), { required: true, example: 'Cohen', auto: 'family-name', ltr: true })}</>}
          {birth}
          {minor && field('parentPhone', t('parentPhone'), { required: true, type: 'tel', example: '050-0000000', ltr: true })}
          <div role="group" aria-labelledby="su-gender" aria-describedby={problems.gender ? 'su-gender-wrong' : undefined} data-invalid={problems.gender ? '' : undefined} className="mt-[18px]">
            <div id="su-gender" className="mb-2 text-[17px] font-semibold leading-tight text-ink-900">{t('gender')} *</div>
            <div className="flex gap-2.5">{(['female', 'male'] as const).map((g) => chip(a.gender === g, t(g), () => set('gender', g), g, !!problems.gender))}</div>
            {under('gender')}
          </div>
          {academy && <>
            <div className="grid grid-cols-2 gap-3">
              {field('weight', t('weight'), { required: true, mode: 'decimal', example: '62', ltr: true })}
              {field('height', t('height'), { required: true, mode: 'numeric', example: '170', ltr: true })}
            </div>
            {field('city', t('city'), { required: true, example: t('cityExample'), auto: 'address-level2' })}
          </>}
        </>)}
        {section(t('contactTitle'), <>
          {field('email', t('email'), { required: true, type: 'email', example: 'name@mail.com', auto: 'email', ltr: true })}
          {field('phone', t('phoneOptional'), { type: 'tel', example: '050-0000000', auto: 'tel', ltr: true })}
        </>)}
        {section(t('heardTitle'), <>
          <div className="mt-3.5 flex flex-wrap gap-2.5">{HEARD_FROM.map((h) => chip(a.heard === h, t(`heard.${h}`), () => set('heard', a.heard === h ? null : h), h))}</div>
          {a.heard === 'other' && field('heardOther', t('heardOther'))}
        </>)}
      </>
    ),
    contact: () => (
      <>
        {h1(t('u21Title'))}
        <p className="mx-6 mt-1.5 text-base text-[#55555B]">{t('u21Sub')}</p>
        <section className={cn(CARD, 'mx-6 mt-[18px] px-5 pb-[22px] pt-0.5')}>
          {field('fullName', t('fullName'), { required: true, example: t('fullNameExample'), auto: 'name' })}
          {birth}
          {field('phone', t('phone'), { required: true, type: 'tel', example: '050-0000000', auto: 'tel', ltr: true })}
          {minor && field('parentPhone', t('parentPhone'), { required: true, type: 'tel', example: '050-0000000', ltr: true })}
        </section>
      </>
    ),
    marathon: () => (
      <>
        {h1(t('marathonTitle'))}
        <div className="px-6 pt-[18px]">
          {timeBox(t('marathonLabel'), '2:41:20')}
          <button type="button" onClick={() => { setA((was) => ({ ...was, time: '', dist: 'half', noRace: false })); setNoMarathon(true); go('fallback'); }}
            className={cn('mt-[18px] flex min-h-[64px] w-full items-center justify-between gap-3 rounded-[20px] border-[1.5px] border-dashed border-[#BDBAB0] px-4 py-3 text-start text-[17px] font-bold text-ink-900', FOCUS)}>
            {t('noMarathon')}<ChevronLeft className="h-5 w-5 shrink-0 ltr:rotate-180" aria-hidden="true" />
          </button>
        </div>
      </>
    ),
    fallback: () => (
      <>
        {h1(t('fallbackTitle'))}
        <div className="flex flex-col gap-2.5 px-6 pt-[18px]">
          {(['half', '10k', '5k'] as const).map((d) => {
            const on = a.dist === d && !a.noRace;
            return (
              <div key={d} className={cn('rounded-[20px] border-2 bg-white', on ? 'border-[#1D1E26]' : 'border-transparent')}>
                <button type="button" aria-pressed={on} onClick={() => setA((was) => ({ ...was, dist: d, noRace: false, time: on ? was.time : '' }))} className={cn('min-h-[58px] w-full rounded-[18px] px-4 text-start text-[17px] font-bold text-ink-900', FOCUS)}>{t(`distance.${d}`)}</button>
                {on && (
                  <div className="px-4 pb-4">
                    <input aria-label={t('timeIn', { distance: t(`distance.${d}`) })} dir="ltr" inputMode="numeric" autoComplete="off" placeholder={{ half: '1:18:40', '10k': '36:30', '5k': '17:45' }[d]}
                      value={a.time} onChange={(e) => set('time', typeClock(e.target.value, 5))} aria-invalid={!!problems.time}
                      className={cn(INPUT, 'h-14 !text-[28px] !font-extrabold text-center')} style={edge('time')} />
                  </div>
                )}
              </div>
            );
          })}
          <button type="button" aria-pressed={a.noRace} onClick={() => setA((was) => ({ ...was, noRace: true, time: '' }))}
            className={cn('min-h-[60px] rounded-[20px] px-4 text-start text-[17px] font-bold text-ink-900', FOCUS, a.noRace ? 'border-2 border-[#1D1E26] bg-white' : 'border-[1.5px] border-dashed border-[#BDBAB0]')}>{t('noRace')}</button>
        </div>
      </>
    ),
    pack: () => (
      <>
        {h1(t('packTitle'))}
        <div className="px-6 pt-4">
          <div className="flex min-h-[56px] items-center justify-between gap-2 rounded-2xl bg-white px-4 py-1.5 text-base text-ink-900">
            <span className="min-w-0 [overflow-wrap:anywhere]">{t('yourEmail')}<br /><bdi dir="ltr">{a.email.trim().toLowerCase()}</bdi></span>
            <button type="button" onClick={() => go('details')} className={cn('min-h-[44px] shrink-0 rounded-full border-[1.5px] border-[#1D1E26] px-5 font-bold', FOCUS)}>{t('change')}</button>
          </div>
          <div className="mt-3.5 flex flex-col gap-2.5">
            {packsRead === 'reading' && <p role="status" className="py-4 text-center text-base text-[#55555B]">{t('packsLoading')}</p>}
            {packsRead === 'failed' && (
              <button type="button" onClick={readPacks} className={cn('rounded-[20px] border-[1.5px] border-dashed border-[#BDBAB0] px-4 py-3 text-start', FOCUS)}>
                <b className="block text-[17px] font-bold text-ink-900">{t('packsFailed')}</b><span className="text-[15px] text-[#55555B]">{t('packsFailedSub')}</span>
              </button>
            )}
            {[...packs.map((p) => ({
              id: p.id, color: STRIPE[p.index] ?? '#8A8780', name: t('packName', { n: p.index + 1 }), sub: t('packGoal'),
              range: PACK_RANGES[p.index] ?? goalOf(p),
            })), { id: 'unsure', color: '#BDBAB0', name: t('unsure'), sub: t('unsureSub'), range: '' }].map((o) => (
              <button key={o.id} type="button" aria-pressed={a.pack === o.id} onClick={() => set('pack', o.id)} className={cn(pick(a.pack === o.id), 'flex min-h-[78px] items-center gap-3 px-4 py-3 text-start')}>
                <span aria-hidden="true" className="w-2 shrink-0 self-stretch rounded" style={{ background: o.color }} />
                <span className="min-w-0 flex-1"><span className="block text-xl font-extrabold leading-tight">{o.name}</span><span className="mt-0.5 block text-[14px] font-normal text-[#55555B]">{o.sub}</span></span>
                {o.range && <bdi dir="ltr" className="shrink-0 text-2xl font-extrabold">{o.range}</bdi>}
              </button>
            ))}
          </div>
        </div>
      </>
    ),
    run: () => (
      <>
        {h1(t('runTitle'))}
        <div className="px-6 pt-[18px]">
          <div className="mb-3 grid grid-cols-2 gap-2.5">
            {(['10k', 'half'] as const).map((d) => <button key={d} type="button" aria-pressed={a.dist === d} onClick={() => setA((was) => ({ ...was, dist: d, time: was.dist === d ? was.time : '' }))} className={cn(pick(a.dist === d), 'min-h-[56px] text-center text-[17px]')}>{t(`distance.${d}`)}</button>)}
          </div>
          {timeBox(t('runLabel'), a.dist === 'half' ? '1:45:00' : '48:30')}
          {area('history', t('history'))}
        </div>
      </>
    ),
    health: () => (
      <>
        {h1(t('healthTitle'))}
        <div className="px-6 pt-[18px]">
          <div className="flex flex-col gap-2.5">
            {HEALTH_STORED.map((_, i) => <button key={i} type="button" aria-pressed={a.health === i} onClick={() => setA((was) => ({ ...was, health: i, healthMore: was.health === i ? was.healthMore : '' }))} className={cn(pick(a.health === i), 'min-h-[60px] px-4 text-start text-[17px]')}>{t(`healthOption.${i}`)}</button>)}
          </div>
          {!!a.health && area('healthMore', t(`healthMore.${a.health}`))}
        </div>
      </>
    ),
  };

  const message = failure ? t(`failure.${failure}`) : list.length > 2 ? t('missingMany', { n: list.length }) : list.map((k) => t(`problem.${k}`)).join(' · ');
  const last = at === steps.length - 1;
  const signIn = '/?signin=1';
  const help = helpWhatsAppHref(t('addressAsk'));

  if (member !== null) return <AlreadyIn name={member} onStay={() => window.location.assign('/feed')} onForm={() => setMember(null)} />;
  return (
    <div className={cn('ph-no-capture min-h-viewport bg-[#F6F5F1] font-normal text-ink-900', DOOR_GRID)} data-signup data-testid="signup-flow">
      <div className="mx-auto flex min-h-viewport w-full max-w-[520px] flex-col">
        <div className="relative h-[calc(84px+env(safe-area-inset-top))] shrink-0 overflow-hidden lg:hidden">
          <Image src="/images/signup-stairs.jpg" alt="" fill priority sizes="520px" className="object-cover object-[50%_40%]" />
          {!end && <div className="absolute inset-x-0 top-0 bg-gradient-to-b from-[#FBF6EC]/95 to-[#FBF6EC]/0 px-2 pb-3 pt-[calc(6px+env(safe-area-inset-top))]"><Back at={at} steps={steps} go={go} words={t('back')} /></div>}
        </div>
        {/* A form, so Enter and the phone's "go" key move on. */}
        <form noValidate onSubmit={(e) => { e.preventDefault(); if (!end && step !== 'track') next(); }}
          className="relative -mt-6 flex flex-1 flex-col rounded-t-[28px] bg-[#F6F5F1] lg:mt-0 lg:rounded-none lg:pt-4">
          {!end && <Image src="/images/madregot-club-logo.png" alt="MADREGOT CLUB" width={168} height={44} className="mx-auto mb-2 hidden h-11 w-auto lg:block" />}
          {!end && <div className="hidden px-2.5 lg:block"><Back at={at} steps={steps} go={go} words={t('back')} /></div>}
          {end && guide.open ? <EntryGuide way={wayOf(ageNow(a, today))} onBack={guide.hide} /> : end ? (
            <div className="px-6 pt-[26px] text-center">
              <Image src="/images/madregot-club-logo.png" alt="MADREGOT CLUB" width={168} height={44} className="mx-auto h-11 w-auto" />
              <h1 ref={title} tabIndex={-1} className="mt-[18px] text-[30px] font-bold leading-[1.15] tracking-tight focus:outline-none">{t(`end.${end}.title`)}</h1>
              <p role="status" className="mt-2 text-[17px] leading-relaxed text-[#55555B]">{t(`end.${end}.line`)}{end !== 'u21' && end !== 'addressKept' && <><br /><bdi dir="ltr">{a.email.trim().toLowerCase()}</bdi></>}</p>
              {(end === 'new' || end === 'pending') && <NextSteps way={wayOf(ageNow(a, today))} onGuide={guide.show} />}
            </div>
          ) : (
            <>
              <ol aria-label={t('progress', { n: at + 1, total: steps.length, name: t(`bar.${step}`) })} className="flex gap-1 px-4 pt-[18px]">
                {steps.map((s, i) => (
                  <li key={s} aria-current={i === at ? 'step' : undefined} className="min-w-0 flex-1 text-center">
                    <span aria-hidden="true" className="block h-1.5 rounded-[3px]" style={{ background: i < at ? INK : i === at ? '#D9A400' : '#E2DFD6' }} />
                    <span className={cn('mt-1.5 flex items-center justify-center gap-1 whitespace-nowrap text-xs leading-tight', i === at ? 'font-bold text-ink-900' : 'font-medium text-[#55555B]')}>
                      {i < at && <Check className="h-3 w-3 text-[#15803D]" strokeWidth={3.5} role="img" aria-label={t('stepDone')} />}{t(`bar.${s}`)}
                    </span>
                  </li>
                ))}
              </ol>
              {/* On a phone, on the screen they landed on. A computer has it beside the form, on every step. */}
              {step === first && step !== 'track' && <WhoWeAre className="mx-6 mt-5 lg:hidden" />}
              {draw[step]()}
              {step === 'track' && <WhoWeAre className="mx-6 mt-5 lg:hidden" />}
            </>
          )}
          <div className="h-5 flex-1" />
          <div hidden={!!end && guide.open} className="sticky bottom-0 z-10 bg-[#F6F5F1] px-6 pb-[max(14px,env(safe-area-inset-bottom))] pt-3">
            {typo && !end && (
              <div role="alert" className="mb-2.5 rounded-xl bg-[#FFF4DC] px-3.5 py-3 text-center">
                <p className="text-base font-semibold">{t.rich('typoAsk', { email: typo, ltr: (c) => <bdi dir="ltr" className="font-bold">{c}</bdi> })}</p>
                <div className="mt-2 flex gap-2">
                  <button type="button" onClick={() => { set('email', typo); setTypoIn(''); }} className={cn('min-h-[44px] flex-1 rounded-xl bg-[#1D1E26] font-bold text-white', FOCUS)}>{t('typoFix')}</button>
                  <button type="button" onClick={() => { setTypoOk(a.email.trim()); go(steps[at + 1]); }} className={cn('min-h-[44px] flex-1 rounded-xl bg-white font-bold', FOCUS)}>{t('typoKeep')}</button>
                </div>
              </div>
            )}
            {message && !end && <p role="alert" className="mb-2.5 rounded-xl bg-[#FBE9E7] px-3.5 py-2.5 text-base font-semibold leading-snug text-[#A12A1B]">{message}</p>}
            {!end && step !== 'track' && !typo && <button type="submit" disabled={busy} className={PRIMARY}>{busy ? t('sending') : !last ? t('next') : track === 'u21' ? t('sendDetails') : t('send')}</button>}
            {end && SIGN_IN_ENDS.includes(end) && <Link href={signIn} className={PRIMARY}>{t('signIn')}</Link>}
            {end === 'addressKept' && help && <a href={help} target="_blank" rel="noopener noreferrer" className={cn('mx-auto mt-1 flex min-h-[44px] w-fit items-center px-3 text-base text-[#55555B] underline', FOCUS)}>{t('writeUs')}</a>}
            {!(end && SIGN_IN_ENDS.includes(end)) && end !== 'u21' && <Link href={signIn} className={cn('mx-auto mt-1 flex min-h-[44px] w-fit items-center px-3 text-base text-[#55555B] underline', FOCUS)}>{t('memberAsk')}</Link>}
          </div>
        </form>
      </div>
      <DoorSide />
    </div>
  );
}

/** A pack that has no range of its own yet: its goal as the club wrote it. */
function goalOf(p: Pack): string {
  const goal = packGoal(p.marathonGoal || p.name);
  return goal ? clock(goal).replace(/:00$/, '') : '';
}

/** From the first step it leaves for the site's front page. */
function Back({ at, steps, go, words }: { at: number; steps: FlowStep[]; go: (s: FlowStep) => void; words: string }) {
  const cls = cn('inline-flex h-12 items-center gap-1 rounded-xl px-3 text-[17px] font-semibold text-ink-900', FOCUS);
  const inside = <><ChevronRight className="h-6 w-6 ltr:rotate-180" aria-hidden="true" />{words}</>;
  if (at <= 0) return <Link href="/" className={cls}>{inside}</Link>;
  // The other distances were opened from the marathon question, which stands in the same place on the bar.
  return <button type="button" onClick={() => go(steps[at] === 'fallback' ? 'marathon' : steps[at - 1])} className={cls}>{inside}</button>;
}
