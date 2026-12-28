'use client';

import { nameProblem } from '@/lib/names/latin';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ChevronRight } from 'lucide-react';
import { cn, GROUP_HEX } from '@/lib/utils';
import { LoadError } from '@/components/ui';
import { JOURNEY, JourneyCard, JourneyHero, JourneyScreen, PrimaryButton } from '@/components/onboarding/journey-ui';
import { RegisterReceived } from '@/app/register/RegisterReceived';
import { U21RegisterEntry } from '@/app/register/U21RegisterEntry';
import { DISTANCE_KM, clock, equivalent, kmh, packGoal, paceOf, parseTime, recommend, type Distance } from '@/lib/join/pace';
import { HEARD_FROM, type HeardFrom } from '@/lib/join/intake';

// One sign-up for the club and the academy (mockup ~/.cache/madregot/join-flow-mockup.html,
// Ofer 2026-10-20): the path first; the same details for both; the club then asks the
// marathon — "what matters to us is your marathon; if there is none, the others" — and
// recommends a pack from it, or the academy for anyone slower than the club. The academy
// path hands the details to the academy's own form, so every one of its questions stays.

interface Group { id: string; name: string; index: number; marathonGoal?: string | null }
type Step = 'path' | 'details' | 'marathon' | 'fallback' | 'pack';
import { JOIN_HANDOFF_KEY } from '@/lib/join/flag';
import { typeClock } from '@/lib/time-entry';
import { suggestEmail } from '@/lib/join/email-typo';
import { JOIN_DRAFT_KEY, academyDraftKey, clearDraft, readDraft, saveDraft } from '@/lib/form-draft';
import { useStepHistory } from '@/lib/use-step-history';

/** What is kept of the form while the tab is open. */
interface Draft { path: 'club' | 'academy' | null; first: string; last: string; email: string; phone: string; heard: HeardFrom | null; who: string; dist: Distance; time: string; race: string; year: string; noRace: boolean; interest: boolean }

// Bidi isolation for the Latin/number runs inside the Hebrew copy (rich-text tag <ltr>).
const ltr = (c: React.ReactNode) => <bdi dir="ltr">{c}</bdi>;

function Back({ onClick }: { onClick: () => void }) {
  const t = useTranslations('join.flow');
  return (
    <button type="button" onClick={onClick} className="-ms-2 flex min-h-[44px] items-center gap-0.5 px-2 text-[15px] font-extrabold" style={{ color: JOURNEY.ink }}>
      <ChevronRight className="h-5 w-5" />{t('back')}
    </button>
  );
}
function Field({ label, value, onChange, type = 'text', placeholder, dir, required }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; dir?: 'ltr'; required?: boolean;
}) {
  return (
    <label className="block rounded-2xl bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
      <span className="block text-[12px] font-bold" style={{ color: JOURNEY.soft }}>{label}{required ? ' *' : ''}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} type={type} placeholder={placeholder} dir={dir}
        className="mt-0.5 w-full bg-transparent text-base font-semibold text-ink-900 placeholder:font-normal placeholder:text-ink-300 focus:outline-none" />
    </label>
  );
}
function Chip({ on, children, onClick }: { on: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={cn('min-h-[44px] rounded-full px-4 text-[14px] font-extrabold shadow-[0_1px_2px_rgba(0,0,0,0.05)]', on ? 'bg-brand-600 text-white' : 'bg-white text-ink-900')}>{children}</button>
  );
}

export function JoinFlow({ initialPath }: { initialPath?: 'club' | 'academy' | null }) {
  const router = useRouter();
  const t = useTranslations('join.flow');
  const distLabel = (d: Distance) => t(`distance.${d}`);
  const [step, setStep] = useState<Step>(initialPath ? 'details' : 'path');
  const [path, setPath] = useState<'club' | 'academy' | null>(initialPath ?? null);
  const [first, setFirst] = useState(''); const [last, setLast] = useState('');
  const [email, setEmail] = useState(''); const [phone, setPhone] = useState('');
  const [heard, setHeard] = useState<HeardFrom | null>(null); const [who, setWho] = useState('');
  const [dist, setDist] = useState<Distance>('marathon');
  const [time, setTime] = useState(''); const [race, setRace] = useState(''); const [year, setYear] = useState('');
  const [noRace, setNoRace] = useState(false);
  // A near-miss domain (gmial.com) asked about once; "the address is right" is remembered.
  const [typoOk, setTypoOk] = useState('');
  const [groupId, setGroupId] = useState<string | null>(null);
  const [interest, setInterest] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  // Without the packs the last step has nothing to pick: said there, with a way to read them again.
  const [packsRead, setPacksRead] = useState<'reading' | 'ok' | 'failed'>('reading');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ state: 'new' | 'pending' | 'member'; email: string } | null>(null);

  const readPacks = useCallback(() => {
    setPacksRead('reading');
    fetch('/api/public/groups')
      .then((r) => r.json())
      // An error answers without a list.
      .then((d) => { if (!Array.isArray(d.groups)) throw new Error('no packs'); setGroups(d.groups); setPacksRead('ok'); })
      .catch(() => setPacksRead('failed'));
  }, []);
  useEffect(() => { readPacks(); }, [readPacks]);
  const packs = useMemo(() => groups
    .map((g) => ({ ...g, goal: packGoal(g.marathonGoal || g.name) }))
    .filter((g): g is Group & { goal: number } => g.goal != null)
    .sort((a, b) => a.goal - b.goal), [groups]);
  const secs = parseTime(time);
  const marathonEq = secs != null ? (dist === 'marathon' ? secs : equivalent(secs, dist, 'marathon')) : null;
  const rec = marathonEq != null ? recommend(marathonEq, packs) : null;
  const slowest = packs[packs.length - 1];
  const tooSlow = marathonEq != null && packs.length > 0 && !rec;
  // On the pack step the recommendation is chosen for them — and nothing is, when the
  // time says the academy: a pack left over from a faster attempt must not stay picked.
  const recId = rec?.id ?? null;
  useEffect(() => { if (step === 'pack') setGroupId(recId); }, [step, recId]);

  /** What is wrong with the details, in words ('typo' = asked about); null = nothing. */
  const detailsProblem = (): string | null => {
    if (!first.trim() || !last.trim()) return t('errName');
    // The club's roster is in English letters (lib/names/latin), as on Strava: a Hebrew name
    // here was dropped at the approval link, which then showed an empty form instead of
    // "הכול נכון" (sign-up E2E, 2026-10-27) — and an English one is what Strava sign-in matches.
    if (path === 'club' && nameProblem(`${first} ${last}`) === 'not-latin') return t('errNameLatin');
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return t('errEmail');
    if (suggestEmail(email) && typoOk !== email.trim()) return 'typo';
    if (phone.trim() && phone.replace(/\D/g, '').length < 9) return t('errPhone');
    return null;
  };
  const { go, resume, openedNew, finish } = useStepHistory<Step>(initialPath ? 'details' : 'path', (s) => { setError(null); setStep(s); window.scrollTo(0, 0); }, (steps) => {
    if (steps[steps.length - 1] === 'path' || steps[steps.length - 1] === 'details') return null;
    const wrong = detailsProblem();
    if (path !== 'club' || wrong) return { at: 'details', say: () => setError(wrong) };
    if (steps[steps.length - 1] === 'pack' && !noRace && !parseTime(time)) {
      const at = steps[steps.length - 2];
      return { at, say: () => setError(t(at === 'fallback' ? 'errTime' : 'errMarathonTime')) };
    }
    return null;
  });
  // A reload, or Back from the academy's form: what was typed, and the step it was typed on. Opened anew (a link, the
  // start button): whoever is here now does not meet what somebody else typed in this tab, nor on the academy's form after it.
  const [draftRead, setDraftRead] = useState(false);
  useEffect(() => {
    if (openedNew()) clearDraft(JOIN_DRAFT_KEY, JOIN_HANDOFF_KEY, academyDraftKey(null));
    const d = readDraft<Draft>(JOIN_DRAFT_KEY);
    if (d) {
      setPath(initialPath ?? d.path);
      setFirst(d.first); setLast(d.last); setEmail(d.email); setPhone(d.phone); setHeard(d.heard); setWho(d.who);
      setDist(d.dist); setTime(d.time); setRace(d.race); setYear(d.year); setNoRace(d.noRace); setInterest(d.interest);
      const at = resume();
      if (at) setStep(at);
    }
    setDraftRead(true);
  }, [initialPath, resume, openedNew]);
  useEffect(() => {
    if (!draftRead || done) return;
    saveDraft(JOIN_DRAFT_KEY, { path, first, last, email, phone, heard, who, dist, time, race, year, noRace, interest } satisfies Draft, [first, last, email, phone, heard, time]);
  }, [draftRead, done, path, first, last, email, phone, heard, who, dist, time, race, year, noRace, interest]);
  // Sent: nothing is kept.
  const finished = useRef(false);
  useEffect(() => {
    if (!done || finished.current) return;
    finished.current = true;
    clearDraft(JOIN_DRAFT_KEY, JOIN_HANDOFF_KEY);
    finish();
  }, [done, finish]);
  const toAcademy = () => {
    try { sessionStorage.setItem(JOIN_HANDOFF_KEY, JSON.stringify({ firstName: first.trim(), lastName: last.trim(), email: email.trim(), phone: phone.trim(), heard, who: who.trim() })); } catch { /* private mode: the form asks again */ }
    router.push('/academy-register?from=join');
  };
  const details = () => {
    const wrong = detailsProblem();
    if (wrong) return setError(wrong);
    if (path === 'academy') return toAcademy();
    go('marathon');
  };
  const submit = async () => {
    if (!groupId) return setError(t('errPickPack'));
    setBusy(true); setError(null);
    try {
      const res = await fetch('/api/public/signup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(), groupId, fullName: `${first.trim()} ${last.trim()}`, phone: phone.trim(), onb: 'v2',
          intake: { bestDistance: secs ? dist : null, bestSeconds: secs, race: race.trim(), year: Number(year) || null, noRace, heardFrom: heard, heardWho: who.trim(), academyInterest: interest },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error === 'invalid-email' ? t('errEmail') : res.status === 429 ? t('errTooManyTries') : t('errSignupFailed'));
      setDone({ state: data.state === 'member' || data.state === 'pending' ? data.state : 'new', email: email.trim().toLowerCase() });
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  if (done) return <RegisterReceived state={done.state} email={done.email} name={first.trim()} />;

  // Step 1's title already says "מצטרפים למדרגות", so it drops the eyebrow (#22).
  const hero = (title: string, subtitle?: string, eyebrow: string | null = t('eyebrow')) => <JourneyHero compact eyebrow={eyebrow ?? undefined} title={title} subtitle={subtitle} />;
  const typoFix = error === 'typo' ? suggestEmail(email) : null;
  const err = typoFix ? (
    <div role="alert" className="rounded-2xl bg-[#FFF4E5] px-3.5 py-3 text-center">
      <p className="text-[14px] font-bold text-ink-900">{t.rich('typoAsk', { email: typoFix, ltr: (c) => <bdi dir="ltr" className="font-black">{c}</bdi> })}</p>
      <div className="mt-2 flex gap-2">
        <button type="button" onClick={() => { setEmail(typoFix); setError(null); }} className="min-h-[44px] flex-1 rounded-xl bg-brand-600 text-[14px] font-black text-white">{t('typoFix')}</button>
        <button type="button" onClick={() => { setTypoOk(email.trim()); setError(null); }} className="min-h-[44px] flex-1 rounded-xl bg-white text-[14px] font-black text-ink-900">{t('typoKeep')}</button>
      </div>
    </div>
  ) : error && <p role="alert" className="text-center text-sm font-bold text-accent-red">{error}</p>;

  if (step === 'path') return (
    <JourneyScreen testId="join-path" hero={hero(t('pathTitle'), t('pathSubtitle'), null)}
      actions={<PrimaryButton disabled={!path} onClick={() => go('details')}>{t('continue')}</PrimaryButton>}>
      {([['club', '🏃', t('clubTitle'), t('clubDesc')],
        ['academy', '🎯', t('academyTitle'), t('academyDesc')]] as const).map(([k, e, title, d]) => (
        <button key={k} type="button" onClick={() => setPath(k)} aria-pressed={path === k}
          className={cn('flex gap-3 rounded-[20px] border-2 bg-white p-4 text-start shadow-[0_1px_2px_rgba(0,0,0,0.05)]', path === k ? 'border-brand-600 bg-[#F4F5FF]' : 'border-transparent')}>
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-page text-2xl">{e}</span>
          <span><b className="block text-[16px] font-black text-ink-900">{title}</b><small className="mt-0.5 block text-[13px] leading-relaxed" style={{ color: JOURNEY.body }}>{d}</small></span>
        </button>
      ))}
      <p className="px-1 text-[13px]" style={{ color: JOURNEY.soft }}>{t('unsure')}</p>

      {/* U21 demo entry — Ofer (Nov 19): the registration page gets a bottom
          section with no Strava/Google ask, then track selection and straight
          in. THIS is the live registration screen (JOIN_UNIFIED_FOR_ALL), so
          this is where the section renders; the page-level placements cover
          the flag-off looks. Feasibility demo: no billing, no eligibility. */}
      <U21RegisterEntry className="px-0 pb-0 pt-2" />
    </JourneyScreen>
  );

  if (step === 'details') return (
    <JourneyScreen testId="join-details" hero={hero(t('detailsTitle'), t('detailsSubtitle'))}
      actions={<>{err}<PrimaryButton onClick={details}>{t('continue')}</PrimaryButton></>}>
      <div className="flex items-center justify-between">
        <Back onClick={() => go('path')} />
        <span className="rounded-xl bg-[#EEF0FF] px-3 py-1.5 text-[13px]">{t.rich('track', { track: path === 'academy' ? t('trackAcademy') : t('trackClub'), b: (c) => <b className="font-black">{c}</b> })} · <button type="button" onClick={() => go('path')} className="font-black text-brand-600">{t('change')}</button></span>
      </div>
      <div className="grid grid-cols-2 gap-2"><Field label={path === 'club' ? t('firstNameLatin') : t('firstName')} value={first} onChange={setFirst} dir={path === 'club' ? 'ltr' : undefined} placeholder={path === 'club' ? 'Dana' : undefined} required /><Field label={path === 'club' ? t('lastNameLatin') : t('lastName')} value={last} onChange={setLast} dir={path === 'club' ? 'ltr' : undefined} placeholder={path === 'club' ? 'Levi' : undefined} required /></div>
      {path === 'club' && <p className="-mt-1 px-1 text-[13px]" style={{ color: JOURNEY.soft }}>{t.rich('latinWhy', { ltr })}</p>}
      <Field label={t('email')} value={email} onChange={setEmail} type="email" dir="ltr" required />
      <Field label={t('phone')} value={phone} onChange={setPhone} type="tel" dir="ltr" placeholder="050-0000000" />
      <p className="mt-1 px-1 text-[13px] font-extrabold" style={{ color: JOURNEY.soft }}>{t('heardQuestion')}</p>
      <div className="flex flex-wrap gap-2">{HEARD_FROM.map((h) => <Chip key={h} on={heard === h} onClick={() => setHeard(h)}>{t(`heard.${h}`)}</Chip>)}</div>
      {(heard === 'club-member' || heard === 'other' || heard === 'race') && (
        <Field label={heard === 'club-member' ? t('whoClubMember') : heard === 'race' ? t('whoRace') : t('whoOther')} value={who} onChange={setWho} />
      )}
    </JourneyScreen>
  );

  if (step === 'marathon') return (
    <JourneyScreen testId="join-marathon" hero={hero(t('marathonTitle'), t('marathonSubtitle'))}
      actions={<>{err}<PrimaryButton onClick={() => { if (!parseTime(time)) return setError(t('errMarathonTime')); setDist('marathon'); setNoRace(false); go('pack'); }}>{t('continue')}</PrimaryButton></>}>
      <Back onClick={() => go('details')} />
      <label className="block rounded-[22px] border-2 border-brand-600 bg-white p-4 text-center">
        <span className="block text-[12.5px] font-extrabold" style={{ color: JOURNEY.soft }}>{t('marathonBest')}</span>
        <input value={dist === 'marathon' ? time : ''} onChange={(e) => { setDist('marathon'); setTime(typeClock(e.target.value)); }} inputMode="numeric" placeholder="2:41:20" dir="ltr" data-large
          style={{ fontSize: 40, lineHeight: 1.1 }}
          className="mt-1 w-full bg-transparent text-center font-black tracking-tight text-ink-900 placeholder:text-ink-300 focus:outline-none" />
        {dist === 'marathon' && secs && <span className="text-[14px] font-black text-brand-600">{t.rich('marathonPace', { pace: paceOf(secs, DISTANCE_KM.marathon), ltr })}</span>}
      </label>
      <div className="grid grid-cols-2 gap-2"><Field label={t('raceWhere')} value={race} onChange={setRace} placeholder={t('raceWherePlaceholder')} /><Field label={t('raceYear')} value={year} onChange={setYear} placeholder="2026" dir="ltr" /></div>
      <button type="button" onClick={() => { setDist('half'); setTime(''); go('fallback'); }}
        className="flex flex-wrap items-center rounded-2xl border-[1.5px] border-dashed border-ink-300 bg-white px-4 py-3 text-start">
        <b className="flex-1 text-[14.5px] font-black text-ink-900">{t('noMarathon')}</b><span className="text-lg font-black text-brand-600">‹</span>
        <small className="basis-full text-[12.5px]" style={{ color: JOURNEY.body }}>{t('noMarathonSub')}</small>
      </button>
    </JourneyScreen>
  );

  if (step === 'fallback') return (
    <JourneyScreen testId="join-fallback" hero={hero(t('fallbackTitle'), t('fallbackSubtitle'))}
      actions={<>{err}<PrimaryButton onClick={() => { if (!noRace && !parseTime(time)) return setError(t('errTime')); go('pack'); }}>{t('continue')}</PrimaryButton></>}>
      <Back onClick={() => go('marathon')} />
      {(['half', '10k', '5k'] as const).map((d, i) => (
        <div key={d} className={cn('rounded-2xl border-2 bg-white p-3', dist === d && !noRace ? 'border-brand-600 bg-[#F4F5FF]' : 'border-transparent')}>
          <button type="button" onClick={() => { setDist(d); setNoRace(false); setTime(''); }} className="flex w-full items-center gap-3 text-start">
            <i className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#EEF0FF] text-[13px] font-black not-italic text-brand-600">{i + 1}</i>
            <span><b className="block text-[15px] font-black text-ink-900">{distLabel(d)}</b>{i > 0 && <small className="text-[12px]" style={{ color: JOURNEY.soft }}>{t('ifNone', { distance: distLabel((['half', '10k'] as const)[i - 1]) })}</small>}</span>
          </button>
          {dist === d && !noRace && (
            <input value={time} onChange={(e) => setTime(typeClock(e.target.value))} inputMode="numeric" dir="ltr" data-large placeholder={d === 'half' ? '1:18:40' : d === '10k' ? '36:30' : '17:45'} aria-label={t('timeIn', { distance: distLabel(d) })}
              className="mt-2 h-12 w-full rounded-xl border-[1.5px] border-[#C9CCF5] bg-white px-3 text-center text-xl font-black text-ink-900 focus:outline-none" />
          )}
        </div>
      ))}
      <button type="button" onClick={() => { setNoRace(true); setTime(''); }} aria-pressed={noRace}
        className={cn('rounded-2xl border-2 bg-white p-3 text-start', noRace ? 'border-brand-600 bg-[#F4F5FF]' : 'border-transparent')}>
        <b className="block text-[14.5px] font-black text-ink-900">{t('noRace')}</b><small className="text-[12.5px]" style={{ color: JOURNEY.body }}>{t('noRaceSub')}</small>
      </button>
    </JourneyScreen>
  );

  // step === 'pack'
  const academyFirst = noRace || tooSlow;
  // Above the packs when the time says the academy, below them otherwise.
  const academyCard = slowest && (
    <JourneyCard className="!bg-[#F1EBFF]">
      <b className="block text-[14.5px] font-black text-[#3B1F8F]">{t.rich('slowerTitle', { pace: paceOf(slowest.goal, DISTANCE_KM.marathon), ltr })}</b>
      <small className="mt-0.5 block text-[12.5px] text-[#4B3A7A]">{t('slowerDesc')}</small>
      <button type="button" onClick={toAcademy} className="mt-2 min-h-[44px] rounded-xl bg-[#7C3AED] px-3.5 text-[13.5px] font-black text-white">{t('toAcademy')}</button>
    </JourneyCard>
  );
  return (
    <JourneyScreen testId="join-pack" hero={hero(t('packTitle'), t('packSubtitle'))}
      actions={<>{err}<PrimaryButton disabled={busy || !packs.length} onClick={() => void submit()}>{busy ? t('sending') : t('send')}</PrimaryButton></>}>
      <Back onClick={() => go(dist === 'marathon' && !noRace ? 'marathon' : 'fallback')} />
      {/* The address every mail from here goes to, said back once before sending: a typo
          in the name part (grosfeldofr@) is invisible to any checker (2026-10-20). */}
      <p className="rounded-2xl bg-white px-3.5 py-2.5 text-[13.5px]" style={{ color: JOURNEY.body }} data-testid="join-email-echo">
        {t.rich('yourEmail', { email: email.trim().toLowerCase(), ltr: (c) => <bdi dir="ltr" className="font-black text-ink-900">{c}</bdi> })} · <button type="button" onClick={() => go('details')} className="font-black text-brand-600">{t('change')}</button>
      </p>
      {marathonEq != null && (
        <p className={cn('rounded-2xl px-3.5 py-2.5 text-[14px]', academyFirst ? 'bg-[#F1EBFF] text-[#3B1F8F]' : 'bg-[#FFF1E8] text-[#7A2E08]')}>
          {t.rich('recTime', { time: clock(secs!), distance: distLabel(dist), num: (c) => <b dir="ltr">{c}</b> })}
          {dist !== 'marathon' && <>{' '}{t.rich('estimatedMarathon', { time: clock(marathonEq), ltr })}</>}
          {' — '}
          {rec ? t.rich('recPack', { n: rec.index + 1, b: (c) => <b>{c}</b> }) : t.rich('recAcademy', { b: (c) => <b>{c}</b> })}
        </p>
      )}
      {!packs.length && (packsRead === 'reading'
        ? <p role="status" className="py-6 text-center text-[14px]" style={{ color: JOURNEY.soft }}>{t('packsLoading')}</p>
        : <LoadError onRetry={readPacks} title={t('packsFailed')} description={t('packsFailedSub')} className="py-6" />)}
      {academyFirst && academyCard}
      {packs.map((p) => (
        <button key={p.id} type="button" onClick={() => setGroupId(p.id)} aria-pressed={groupId === p.id}
          className={cn('flex items-center gap-3 rounded-[18px] border-2 bg-white p-3 text-start', groupId === p.id ? 'border-brand-600 bg-[#F4F5FF]' : 'border-transparent')}>
          <i className="h-[54px] w-2.5 shrink-0 rounded-md" style={{ background: (GROUP_HEX as readonly string[])[p.index] ?? '#9A9BA5' }} />
          <span className="min-w-0 flex-1">
            <b className="block text-[15.5px] font-black text-ink-900">{t(rec?.id === p.id ? 'packNameRecommended' : 'packName', { n: p.index + 1 })}</b>
            <small className="block text-[12.5px] font-bold text-ink-700">{t.rich('marathonUnder', { time: clock(p.goal).replace(/:00$/, ''), ltr })}</small>
            <small className="block text-[11.5px]" style={{ color: JOURNEY.soft }}>{t.rich('packRoughly', { tenK: clock(equivalent(p.goal, 'marathon', '10k')), half: clock(equivalent(p.goal, 'marathon', 'half')).replace(/:\d\d$/, ''), ltr })}</small>
          </span>
          <span className="min-w-[72px] shrink-0 text-center">
            <b className="block text-[26px] font-black leading-none tracking-tight text-ink-900"><bdi dir="ltr">{paceOf(p.goal, DISTANCE_KM.marathon)}</bdi></b>
            <small className="text-[11px] font-extrabold text-ink-500">{t('perKm')}</small>
            <em className="block text-[11px] font-black not-italic text-brand-600">{t('kmh', { speed: String(kmh(p.goal, DISTANCE_KM.marathon)) })}</em>
          </span>
        </button>
      ))}
      {!academyFirst && academyCard}
      <button type="button" onClick={() => setInterest((v) => !v)} aria-pressed={interest}
        className="flex min-h-[52px] items-center justify-between rounded-2xl bg-white px-3.5 text-start">
        <b className="text-[14px] font-black text-ink-900">{t('interest')}</b>
        <span className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', interest ? 'bg-brand-600' : 'bg-ink-300')}>
          <i className={cn('absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all', interest ? 'start-0.5' : 'end-0.5')} />
        </span>
      </button>
    </JourneyScreen>
  );
}
