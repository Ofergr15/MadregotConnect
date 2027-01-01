'use client';

// The required setup a new member finishes before the app opens (Ofer 2026-10-20,
// ~/.cache/madregot/join-flow-mockup.html section 5): install, a watch (or "I have
// none"), notifications, and only the details still missing — birth date, height, the
// five sizes. Weight and the photo stay optional. Whoever stopped half-way is brought
// back to the step that is left. The rule is lib/setup/gate.ts, the facts /api/setup.
//
// Drawn in the app's own iOS look (the run-together screens), not the joining journey's
// sunset: light page, white cards, one blue — and real things in it: the app icon, the
// Garmin and Strava marks, the iPhone's own share sheet.
//
// Steps aside on the profile screen, where the watch is connected, and comes back after.

import { useFirstJanAsk } from '@/components/FirstJanAsk';
import { useFeature } from '@/lib/features/use-feature';
import { postLoginPath } from '@/lib/auth/landing';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useSWRConfig } from 'swr';
import { useLocale, useTranslations } from 'next-intl';
import { Bell, CalendarClock, Check, ChevronLeft, MapPin, Watch } from 'lucide-react';
import { apiHeaders, useApi } from '@/lib/api';
import { isIosDevice, isStandalone, subscribeToPush } from '@/lib/pwa';
import { useIsComputer } from '@/lib/install/use-computer';
import { detectInstallPlatform, type InstallPlatform } from '@/lib/install/platform';
import { useAppDownload } from '@/lib/install/app-download';
import { CLOTHING_SIZES, SOCK_SIZES } from '@/lib/kit-sizes';
import { EU_SHOE_SIZES } from '@/lib/shoe-catalog';
import { remainingSteps, SETUP_ORDER, type SetupStep } from '@/lib/setup/gate';
import { useInstallStep } from '@/components/onboarding/InstallStepProvider';
import { pointManifestAt } from '@/lib/auth/install-key';
import { isViewingPerson } from '@/lib/view-as-person';
import { useNavIdentity } from '@/lib/nav-items';
import { ACADEMY_GUIDE_PATH } from '@/lib/academy/guide';
import { israelToday } from '@/lib/utils';

type SizeKey = 'shoeSize' | 'shirtSize' | 'pantsSize' | 'tightsSize' | 'socksSize';
interface SetupFacts {
  applicable: boolean;
  preview?: boolean;
  garmin?: boolean;
  strava?: boolean;
  noWatch?: boolean;
  push?: boolean;
  birthDate?: string | null;
  heightCm?: number | null;
  weightKg?: number | null;
  sizes?: Record<SizeKey, string | null>;
  /** "הכל נכון" was said once (notification_prefs.setup.detailsConfirmedAt). */
  detailsConfirmed?: boolean;
  /** "ממשיכים בדפדפן" was chosen once (notification_prefs.setup.browserAt). */
  browserChosen?: boolean;
}

const PREVIEW_KEY = 'mc:setup-preview';
const INSTALL_KEY_STORE = 'mc:install-key';
const KEY = '/api/setup';
const BLUE = '#1525FF';
const INK = '#111218';
const SOFT = '#55565F';
const LINE = '#EFEFF3';
const CARD = 'rounded-[22px] bg-white shadow-[0_1px_2px_rgba(0,0,0,.04),0_8px_20px_-12px_rgba(0,0,0,.14)]';

function firstName(): string {
  try {
    return localStorage.getItem('mc-first-name') || (localStorage.getItem('athlete_name') || '').split(/\s+/)[0] || '';
  } catch { return ''; }
}

/** Strava's official mark — the same paths as the landing page's (src/app/page.tsx). */
function StravaMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
      <path d="m15.387 17.944-2.089-4.116h-3.065L15.387 24l5.15-10.172h-3.066M10.463 8.392l2.835 5.436h4.173L10.463 0l-7 13.828h4.169" />
    </svg>
  );
}

// Copy lives in messages/{he,en}.json under `setupGate` (`setup` holds the shared setup
// strings; `academyGuide` the guide link).
function Shell({ step, title, sub, badge, children, foot }: { step: number; title: ReactNode; sub?: ReactNode; badge?: ReactNode; children?: ReactNode; foot?: ReactNode }) {
  const ts = useTranslations('setupGate');
  return (
    <div className="fixed inset-0 z-[70] overflow-y-auto bg-[#F2F2F7]" dir="rtl" role="dialog" aria-modal="true" aria-label={ts('dialogLabel')} data-testid="setup-gate">
      <div className="mx-auto flex min-h-[100dvh] max-w-[480px] flex-col px-[18px] pt-[max(14px,env(safe-area-inset-top))]" style={{ color: INK }}>
        {step > 0 && (
          <>
            <div className="mb-3.5 mt-1.5 flex gap-[5px]" aria-hidden>
              {SETUP_ORDER.map((s, i) => <i key={s} className="h-[5px] flex-1 rounded-full" style={{ background: i < step ? BLUE : '#DCDCE3' }} />)}
            </div>
            <p className="mb-1 text-[13px] font-extrabold" style={{ color: BLUE }}>{ts('stepOf', { step })}</p>
          </>
        )}
        {badge}
        {title && <h1 className="mb-2 text-[29px] font-black leading-[1.15] tracking-[-0.6px]">{title}</h1>}
        {sub && <p className="mb-[18px] text-[15.5px] leading-normal" style={{ color: SOFT }}>{sub}</p>}
        {children}
        {foot && (
          <div className="sticky bottom-0 mt-auto flex flex-col gap-1.5 bg-gradient-to-t from-[#F2F2F7] from-70% to-transparent pb-[max(24px,env(safe-area-inset-bottom))] pt-4">{foot}</div>
        )}
      </div>
    </div>
  );
}

function Primary({ children, onClick, disabled }: { children: ReactNode; onClick?: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className="flex h-14 items-center justify-center gap-2 rounded-[18px] text-[17px] font-black transition-colors"
      style={disabled ? { background: '#E3E5FF', color: BLUE } : { background: BLUE, color: '#fff', boxShadow: '0 10px 22px -10px rgba(21,37,255,.7)' }}>
      {children}
    </button>
  );
}
function Quiet({ children, onClick, disabled }: { children: ReactNode; onClick?: () => void; disabled?: boolean }) {
  return <button type="button" onClick={onClick} disabled={disabled} className="h-11 text-[15px] font-extrabold" style={{ color: SOFT }}>{children}</button>;
}

function Benefits({ rows }: { rows: Array<[ReactNode, string]> }) {
  return (
    <div className={`${CARD} px-3.5 py-1.5`}>
      {rows.map(([icon, text], i) => (
        <div key={text} className="flex items-center gap-3 py-2.5 text-[15px] font-bold" style={i ? { borderTop: `1px solid ${LINE}` } : undefined}>
          <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[11px] bg-[#EEF0FF]" style={{ color: BLUE }}>{icon}</span>
          {text}
        </div>
      ))}
    </div>
  );
}

// ── 1 · welcome + install ───────────────────────────────────────────────────
// The first thing a newly approved member sees. The real install video (recorded on an
// iPhone — share, add to home screen, open the icon, sign in with the emailed code) IS the
// install step: no separate guide after it. A browser tab can't see the install happen, so
// "הוספתי" says where to go next — the icon — and the gate picks up there.
/**
 * The same step on an iPhone once the real app can be downloaded (lib/install/app-download): the app, not the website on
 * the home screen. The link opens TestFlight only once TestFlight is on the phone, so it is pressed twice, as in the approval mail.
 */
function IphoneAppStep({ link, onSkip }: { link: string; onSkip: () => void }) {
  const ts = useTranslations('setupGate');
  const name = firstName();
  const testFlight = link.includes('testflight.apple.com');
  const steps = testFlight ? [ts('app_step1'), ts('app_step2'), ts('app_step3')] : [ts('app_store'), ts('app_step3')];
  return (
    <Shell step={1} title={`${ts('install_title')}${name ? `, ${name}` : ''}`} sub={ts('app_sub')}
      foot={(
        <>
          <a href={link} rel="noreferrer" data-testid="setup-iphone-app" className="flex h-14 items-center justify-center rounded-[18px] text-[17px] font-black text-white" style={{ background: BLUE }}>{ts('app_button')}</a>
          <Quiet onClick={onSkip}>{ts('app_skip')}</Quiet>
        </>
      )}>
      <Numbered steps={steps} />
    </Shell>
  );
}

function Numbered({ steps, testId }: { steps: string[]; testId?: string }) {
  return (
    <ol className={`${CARD} w-full self-start px-4 py-1.5`} data-testid={testId}>
      {steps.map((text, i) => (
        <li key={text} className="flex items-center gap-3 py-3 text-[16px] font-bold" style={i ? { borderTop: `1px solid ${LINE}` } : undefined}>
          <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#EEF0FF]" style={{ color: BLUE }}>{i + 1}</span>{text}
        </li>
      ))}
    </ol>
  );
}

/**
 * Android with no install window to open: the browser did not offer one (it also stays quiet when the site is installed
 * already), so the way through the browser's own menu, in words. Inside WhatsApp or Gmail nothing installs: Chrome first.
 */
export function androidSteps(platform: InstallPlatform, ua: string): string[] | null {
  if (platform === 'android-inapp') return ['android_toChrome', 'android_menu', 'android_add', 'android_open'];
  if (platform === 'android') return [/SamsungBrowser/i.test(ua) ? 'android_menuSamsung' : 'android_menu', 'android_add', 'android_open'];
  return null;
}

/** Which of the two an iPhone gets. Whoever is known to be under 21 keeps the website, as in the mails (lib/onboarding/app-link). */
export function FirstStep({ birthDate, onSkip }: { birthDate?: string | null; onSkip: () => void }) {
  const today = israelToday();
  const young = !!birthDate && birthDate.slice(0, 10) > `${Number(today.slice(0, 4)) - 21}${today.slice(4)}`;
  const link = useAppDownload(isIosDevice() && !young);
  // Not answered yet: nothing but the page, so the wrong guide never flashes.
  if (link === undefined) return <Shell step={1} title="" />;
  return link ? <IphoneAppStep link={link} onSkip={onSkip} /> : <InstallStep onSkip={onSkip} />;
}

function InstallStep({ onSkip }: { onSkip: () => void }) {
  const install = useInstallStep();
  const prompt = install.offer?.kind === 'prompt' ? install.offer.prompt : null;
  const name = firstName();
  const ts = useTranslations('setupGate');
  const [ios, setIos] = useState(true);
  const [android, setAndroid] = useState<string[] | null>(null);
  const [added, setAdded] = useState(false);
  useEffect(() => { setIos(isIosDevice()); setAndroid(androidSteps(detectInstallPlatform(), navigator.userAgent)); }, []);
  // The icon they are about to add carries this login (api/auth/install-key), so its
  // first open is already signed in. One key per tab, kept across a reload.
  useEffect(() => {
    if (isViewingPerson()) return;
    let cached: string | null = null;
    try { cached = sessionStorage.getItem(INSTALL_KEY_STORE); } catch { /* private mode */ }
    if (cached) { pointManifestAt(cached); return; }
    (async () => {
      const res = await fetch('/api/auth/install-key', { method: 'POST', headers: await apiHeaders() });
      const v = res.ok ? ((await res.json()) as { verifier?: string }).verifier : null;
      if (!v) return;
      try { sessionStorage.setItem(INSTALL_KEY_STORE, v); } catch { /* private mode */ }
      pointManifestAt(v);
    })().catch(() => { /* the icon opens on the ordinary sign-in */ });
  }, []);
  return (
    <Shell step={1} title={`${ts('install_title')}${name ? `, ${name}` : ''}`}
      sub={ts(ios ? 'install_sub' : 'install_subNoVideo')}
      badge={<span className="mb-3 inline-flex items-center gap-1.5 self-start rounded-full bg-[#E3F4EA] px-3 py-1.5 text-[13.5px] font-extrabold text-[#0E7A3C]"><Check className="h-4 w-4" strokeWidth={3} aria-hidden />{ts('install_approved')}</span>}
      foot={added ? (
        <div className={`${CARD} flex items-center gap-3 p-3.5`} role="status">
          {/* eslint-disable-next-line @next/next/no-img-element -- the app's own icon, as it sits on the home screen */}
          <img src="/images/icon-192.png" alt="" className="h-12 w-12 shrink-0 rounded-[12px] shadow" />
          <p className="text-[15px] font-bold leading-snug">{ts.rich('install_addedHint', { b: (c) => <b>{c}</b> })}</p>
        </div>
      ) : (
        <>
          {prompt
            ? <Primary onClick={() => prompt.prompt()}>{ts('install_button')}</Primary>
            : <Primary onClick={() => setAdded(true)}>{ts('install_added')}</Primary>}
          <Quiet onClick={onSkip}>{ts('install_skip')}</Quiet>
        </>
      )}>
      <div className="flex min-h-0 flex-1 justify-center">
        {ios ? (
          <div className="relative h-[min(460px,calc(100dvh-360px))] min-h-[260px] overflow-hidden rounded-[24px] bg-[#1B23A8] shadow-[0_1px_2px_rgba(0,0,0,.06),0_18px_36px_-18px_rgba(0,0,0,.35)]" style={{ aspectRatio: '540 / 960' }} data-testid="install-video">
            <video src="/videos/install-iphone.mp4" poster="/videos/install-iphone-poster.jpg" autoPlay muted loop playsInline className="block h-full w-full object-cover" />
          </div>
        ) : android && !prompt ? (
          <Numbered steps={android.map((k) => ts(k))} testId="install-android-steps" />
        ) : (
          <div className={`${CARD} flex w-full items-center gap-3.5 self-start p-4`}>
            {/* eslint-disable-next-line @next/next/no-img-element -- the app's own icon */}
            <img src="/images/icon-192.png" alt="" className="h-16 w-16 rounded-[16px] shadow-md" />
            <div><b className="block text-[17px]">{ts('appName')}</b><span className="text-[14px]" style={{ color: SOFT }}>{ts('install_desktopHint')}</span></div>
          </div>
        )}
      </div>
    </Shell>
  );
}

// ── 2 · Garmin ──────────────────────────────────────────────────────────────
// Members sign in with Strava, so by now it is connected; the step is Garmin, the one
// that can push the coach's workouts to the watch. Strava is shown as done (or as a
// connect row for the few who came in by email code).
function WatchStep({ strava, onNoWatch, busy, error }: { strava: boolean; onNoWatch: () => void; busy: boolean; error: string | null }) {
  const router = useRouter();
  const connectGarmin = () => router.push('/dashboard/profile?connectGarmin=1');
  const ts = useTranslations('setupGate');
  return (
    <Shell step={2} title={ts('watch_title')}
      sub={strava ? ts('watch_subStrava') : ts('watch_sub')}
      foot={<>
        {error && <p role="alert" className="mb-1 text-center text-[14px] font-bold text-[#AD3838]">{error}</p>}
        <Primary onClick={connectGarmin}>{ts('watch_connectGarmin')}</Primary>
        <Quiet onClick={onNoWatch} disabled={busy}>{ts('watch_noGarmin')}</Quiet>
      </>}>
      {/* eslint-disable-next-line @next/next/no-img-element -- the club's own photo */}
      <img src="/images/runners-group.jpg" alt="" className="mb-3 h-[120px] w-full rounded-[22px] object-cover" style={{ objectPosition: '50% 84%' }} />
      <div className={`${CARD} px-4 [&>*+*]:border-t [&>*+*]:border-[#EFEFF3]`}>
        <div className="flex min-h-[64px] items-center gap-3">
          <span className="flex-1"><span className="flex items-center gap-1.5 text-[19px] font-black tracking-[-0.3px]" style={{ color: '#FC4C02' }}><StravaMark className="h-[22px] w-[22px]" />STRAVA</span></span>
          {strava ? (
            <span className="flex items-center gap-1 rounded-full bg-[#E3F4EA] px-2.5 py-1 text-[13px] font-extrabold text-[#0E7A3C]"><Check className="h-[15px] w-[15px]" strokeWidth={3} aria-hidden />{ts('connected')}</span>
          ) : (
            <button type="button" onClick={() => router.push('/dashboard/profile?tab=datasource')} className="flex min-h-[44px] items-center gap-0.5 text-[14px] font-extrabold" style={{ color: BLUE }}>{ts('connect')}<ChevronLeft className="h-4 w-4" aria-hidden /></button>
          )}
        </div>
        <button type="button" onClick={connectGarmin} className="flex min-h-[74px] w-full items-center gap-3 text-start">
          <span className="flex-1">
            {/* eslint-disable-next-line @next/next/no-img-element -- the official Garmin logo (public/images/brands) */}
            <img src="/images/brands/garmin.svg" alt="Garmin" className="h-[22px] w-auto" />
            <span className="mt-1.5 block text-[13.5px] font-semibold" style={{ color: '#6B6C76' }}>{ts('watch_garminHint')}</span>
          </span>
          <span className="flex items-center gap-0.5 text-[14px] font-extrabold" style={{ color: BLUE }}>{ts('connect')}<ChevronLeft className="h-4 w-4" aria-hidden /></span>
        </button>
      </div>
      <div className="mt-3 flex items-start gap-3 rounded-[18px] border border-[#D5DAFF] bg-[#EEF0FF] p-3.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white" style={{ color: BLUE }}><Watch className="h-[18px] w-[18px]" aria-hidden /></span>
        <p className="text-[14.5px] leading-snug" style={{ color: INK }}><b className="block text-[15.5px] font-black" style={{ color: BLUE }}>{ts('watch_bothTitle')}</b>{ts('watch_bothBody')}</p>
      </div>
    </Shell>
  );
}

// ── 3 · notifications ───────────────────────────────────────────────────────
function PushStep({ onEnable, busy, error }: { onEnable: () => void; busy: boolean; error: string | null }) {
  const ts = useTranslations('setupGate');
  // The lock screen in the reader's language (he-IL as before for Hebrew).
  const tag = useLocale() === 'en' ? 'en-GB' : 'he-IL';
  const now = new Date();
  const time = now.toLocaleTimeString(tag, { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
  const day = now.toLocaleDateString(tag, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Jerusalem' });
  const notes = [
    { when: ts('push_now'), text: ts('push_note1') },
    { when: ts('push_yesterday'), text: ts('push_note2') },
  ];
  return (
    <Shell step={3} title={ts('push_title')} sub={ts('push_sub')}
      foot={<>
        {error && <p role="alert" className="mb-1 text-center text-[14px] font-bold text-[#AD3838]">{error}</p>}
        <Primary onClick={onEnable} disabled={busy}><Bell className="h-[19px] w-[19px]" strokeWidth={2.4} />{busy ? ts('push_wait') : ts('push_enable')}</Primary>
        <p className="py-2 text-center text-[13.5px] font-bold" style={{ color: SOFT }}>{ts('push_canMute')}</p>
      </>}>
      <div className="relative mb-4 overflow-hidden rounded-[26px] px-3 pb-3.5 pt-5 text-white">
        {/* eslint-disable-next-line @next/next/no-img-element -- the club's own photo as the lock-screen wallpaper */}
        <img src="/images/hero-running.jpg" alt="" className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-b from-black/45 via-black/10 to-black/30" />
        <div className="relative">
          <div className="text-center text-[52px] font-light leading-none tracking-[-1px]" dir="ltr">{time}</div>
          <div className="mb-4 mt-1 text-center text-[13.5px] font-bold opacity-90">{day}</div>
          {notes.map((n) => (
            <div key={n.when} className="mt-2 flex gap-2.5 rounded-[18px] bg-white/80 px-3 py-2.5 backdrop-blur-md" style={{ color: INK }}>
              {/* eslint-disable-next-line @next/next/no-img-element -- the app's own icon */}
              <img src="/images/icon-192.png" alt="" className="h-[34px] w-[34px] shrink-0 rounded-[9px]" />
              <div className="min-w-0 flex-1">
                <b className="flex justify-between text-[13.5px]">{ts('appName')}<em className="text-[12px] font-semibold not-italic text-[#6B6C76]">{n.when}</em></b>
                <p className="mt-0.5 text-[13px] leading-snug text-[#2A2B33]">{n.text}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
      <Benefits rows={[
        [<CalendarClock key="c" className="h-[18px] w-[18px]" />, ts('push_benefitMorning')],
        [<MapPin key="p" className="h-[18px] w-[18px]" />, ts('push_benefitChange')],
      ]} />
    </Shell>
  );
}

// ── 4 · details ─────────────────────────────────────────────────────────────
const HEIGHTS = Array.from({ length: 81 }, (_, i) => 140 + i);
const WEIGHTS = Array.from({ length: 91 }, (_, i) => 40 + i);

function Dot() { const ts = useTranslations('setupGate'); return <span className="h-[7px] w-[7px] shrink-0 rounded-full bg-orange" aria-label={ts('missing')} />; }

/** A settings-style row whose value opens the phone's own picker (date wheel, list wheel). */
function PickRow({ label, value, missing, optional, children }: { label: string; value: string | null; missing: boolean; optional?: boolean; children: ReactNode }) {
  const ts = useTranslations('setupGate');
  return (
    <label className="relative flex min-h-[52px] items-center gap-2.5 text-[16px] font-bold">
      {missing && <Dot />}
      {label}
      <span className="ms-auto flex items-center gap-1 font-extrabold" style={{ color: value ? INK : optional ? '#6B6C76' : BLUE }}>
        {value ? <bdi dir="ltr">{value}</bdi> : optional ? ts('optional') : ts('choose')}
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </span>
      {children}
    </label>
  );
}
const overlay = 'absolute inset-0 h-full w-full cursor-pointer opacity-0';

function DetailsStep({ facts, onSaved }: { facts: SetupFacts; onSaved: () => void }) {
  const start = facts.sizes || { shoeSize: null, shirtSize: null, pantsSize: null, tightsSize: null, socksSize: null };
  // Every field, not only the missing ones: what was filled at sign-up is shown with its
  // value so a wrong one can be put right here (Ofer 2026-10-20). Missing ones carry the dot.
  const ask = { birthDate: true, height: true, weight: true, sizes: Object.keys(start) as SizeKey[] };
  const [birthDate, setBirthDate] = useState(facts.birthDate || '');
  const [height, setHeight] = useState(facts.heightCm ? String(facts.heightCm) : '');
  const [weight, setWeight] = useState(facts.weightKg ? String(facts.weightKg) : '');
  const [sizes, setSizes] = useState(start);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const left = (birthDate ? 0 : 1) + (height ? 0 : 1) + Object.values(sizes).filter((v) => !v).length;
  const t = useTranslations('setup');
  const ts = useTranslations('setupGate');
  const firstJan = useFirstJanAsk(useFeature('birth_date_first_jan_check'));
  // Something came in already (the academy file, the form, the registration) and the member
  // has not said it is right yet: prefilled, they only confirm or fix (Ofer 2026-11-17).
  const known = !!facts.birthDate || !!facts.heightCm || Object.values(start).some(Boolean);
  const confirming = known && facts.detailsConfirmed === false;

  const save = async () => {
    setSaving(true); setError(null);
    try {
      const res = await fetch('/api/athletes/me', {
        method: 'PUT', headers: await apiHeaders(true),
        body: JSON.stringify({ id: localStorage.getItem('athlete_id'), birthDate, heightCm: Number(height), ...(weight ? { weightKg: Number(weight) } : {}), ...sizes }),
      });
      if (!res.ok) throw new Error(String(res.status));
      // Saved means confirmed: the step never asks again (best effort — the save is what counts).
      await fetch(KEY, { method: 'PATCH', headers: await apiHeaders(true), body: JSON.stringify({ detailsConfirmed: true }) }).catch(() => null);
      onSaved();
    } catch {
      setError(ts('saveFailed'));
    } finally { setSaving(false); }
  };

  const shown = birthDate ? birthDate.split('-').reverse().join('.') : null;
  const rows = [
    ask.birthDate && (
      <PickRow key="b" label={ts('birthDate')} value={shown} missing={!birthDate}>
        <input type="date" aria-label={ts('birthDate')} className={overlay} value={birthDate} max={israelToday()} onChange={(e) => setBirthDate(e.target.value)} />
      </PickRow>
    ),
    ask.height && (
      <PickRow key="h" label={ts('height')} value={height ? ts('heightCm', { n: height }) : null} missing={!height}>
        <select aria-label={ts('height')} className={overlay} value={height} onChange={(e) => setHeight(e.target.value)}>
          <option value="">{ts('choose')}</option>{HEIGHTS.map((h) => <option key={h} value={h}>{ts('heightCm', { n: h })}</option>)}
        </select>
      </PickRow>
    ),
    ask.weight && (
      <PickRow key="w" label={ts('weight')} value={weight ? ts('weightKg', { n: weight }) : null} missing={false} optional>
        <select aria-label={ts('weight')} className={overlay} value={weight} onChange={(e) => setWeight(e.target.value)}>
          <option value="">{ts('notNow')}</option>{WEIGHTS.map((w) => <option key={w} value={w}>{ts('weightKg', { n: w })}</option>)}
        </select>
      </PickRow>
    ),
  ].filter(Boolean);

  const saveButton = (
    <Primary onClick={() => { if (!firstJan.holds(birthDate, facts.birthDate)) void save(); }} disabled={left > 0 || saving}>{saving ? ts('saving') : left > 0 ? ts('details_leftSave', { left }) : confirming ? t('confirmAllRight') : ts('save')}</Primary>
  );

  return (
    <Shell step={4} title={left > 0 ? ts('details_left', { left }) : ts('details_allFilled')} sub={confirming ? t('confirmPrefilled') : ts('details_sub')}
      foot={<>
        {error && <p role="alert" className="mb-1 text-center text-[14px] font-bold text-[#AD3838]">{error}</p>}
        {/* Something was emptied while the question is up: no "yes" to press until it is filled. */}
        {left > 0 ? saveButton : firstJan.or(birthDate, () => void save(), saveButton)}
      </>}>
      {rows.length > 0 && (
        <div className={`${CARD} mb-3.5 px-3.5 [&>*+*]:border-t [&>*+*]:border-[#EFEFF3]`}>{rows}</div>
      )}
      {ask.sizes.length > 0 && (
        <>
          <p className="mb-[7px] ms-1.5 text-[13px] font-extrabold" style={{ color: '#6B6C76' }}>{ts('sizesTitle')}</p>
          <div className={`${CARD} mb-4 [&>*+*]:border-t [&>*+*]:border-[#EFEFF3]`}>
            {ask.sizes.map((k) => (
              <div key={k} className="px-3.5 pb-3.5 pt-3">
                <div className="mb-2 flex items-center justify-between text-[15px] font-extrabold">
                  {ts(`size_${k}`)}
                  {sizes[k] ? <Check className="h-4 w-4 text-[#0E7A3C]" strokeWidth={3} aria-label={ts('picked')} /> : <span className="text-[12.5px] text-[#C2410C]">{ts('missing')}</span>}
                </div>
                {k === 'shoeSize' ? (
                  <ShoeChips value={sizes.shoeSize} onPick={(v) => setSizes({ ...sizes, shoeSize: v })} />
                ) : (
                  <div className="flex rounded-[12px] bg-[#EEEEF2] p-[3px]" dir="ltr" role="radiogroup" aria-label={ts(`size_${k}`)}>
                    {(k === 'socksSize' ? SOCK_SIZES : CLOTHING_SIZES).map((o) => (
                      <button key={o} type="button" role="radio" aria-checked={sizes[k] === o} onClick={() => setSizes({ ...sizes, [k]: o })}
                        className="min-h-[44px] flex-1 rounded-[9px] text-[14px] font-extrabold"
                        style={sizes[k] === o ? { background: '#fff', color: BLUE, boxShadow: '0 1px 3px rgba(0,0,0,.14)' } : { color: '#45464F' }}>
                        {o}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </Shell>
  );
}

function ShoeChips({ value, onPick }: { value: string | null; onPick: (v: string) => void }) {
  // Opens on the common sizes (the row scrolls both ways for the rest).
  const ts = useTranslations('setupGate');
  useEffect(() => {
    document.getElementById(`shoe-${value || '42'}`)?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [value]);
  return (
    <div className="-mx-3.5 flex gap-1.5 overflow-x-auto px-3.5 pb-1 [scrollbar-width:none]" dir="ltr" role="radiogroup" aria-label={ts('shoeSizeLabel')}>
      {EU_SHOE_SIZES.map((o) => (
        <button key={o} id={`shoe-${o}`} type="button" role="radio" aria-checked={value === o} onClick={() => onPick(o)}
          className="h-11 min-w-[48px] shrink-0 rounded-[12px] px-2 text-[14px] font-extrabold"
          style={value === o ? { background: BLUE, color: '#fff' } : { background: '#EEEEF2', color: '#45464F' }}>
          {o}
        </button>
      ))}
    </div>
  );
}

// ── done ────────────────────────────────────────────────────────────────────
function DoneStep({ garmin, strava, installed, push, onClose, onGuide }: { garmin: boolean; strava: boolean; installed: boolean; push: boolean; onClose: () => void; onGuide?: () => void }) {
  const name = firstName();
  const tg = useTranslations('academyGuide');
  const ts = useTranslations('setupGate');
  // Only what is true: a member who came in by email code has no Strava, and one who
  // continued in Safari has no home-screen app or notifications yet (2026-10-21).
  const watch: [string, string?] = garmin
    ? [strava ? ts('done_bothConnected') : ts('done_garminConnected'), ts('done_nextRun')]
    : [strava ? ts('done_stravaConnected') : ts('done_emailCode'), ts('done_garminLater')];
  const items: Array<[string, string?]> = [
    installed ? [ts('done_installed')] : [ts('done_browser'), ts('done_installLater')],
    watch,
    ...(push ? [[ts('done_push')] as [string]] : []),
    [ts('done_details')],
  ];
  return (
    <Shell step={0} title={null} foot={<>
      <Primary onClick={onClose}>{ts('done_toApp')}</Primary>
      {/* An academy trainee: the day-one guide (lib/academy/guide.ts) — the plan, the coach, the feedback. */}
      {onGuide && (
        <button type="button" onClick={onGuide} className="flex min-h-[48px] items-center justify-center gap-0.5 text-[15.5px] font-extrabold" style={{ color: BLUE }} data-testid="setup-guide-link">
          {tg('doneLink')}<ChevronLeft className="h-4 w-4" aria-hidden />
        </button>
      )}
    </>}>
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <span className="mb-[18px] flex h-24 w-24 items-center justify-center rounded-full bg-[#E3F4EA] text-[#0E7A3C]"><Check className="h-12 w-12" strokeWidth={3} /></span>
        <h1 className="mb-1 text-[29px] font-black tracking-[-0.6px]">{ts('done_title')}{name ? `, ${name}` : ''}</h1>
        <p className="text-[15.5px]" style={{ color: SOFT }}>{ts('done_sub')}</p>
        <div className={`${CARD} mt-[18px] w-full px-3.5 py-1 text-start`}>
          {items.map(([t, s], i) => (
            <div key={t} className="flex items-center gap-2.5 py-3 text-[15.5px] font-extrabold" style={i ? { borderTop: `1px solid ${LINE}` } : undefined}>
              <span className="flex h-[26px] w-[26px] items-center justify-center rounded-full bg-[#0E7A3C] text-white"><Check className="h-[15px] w-[15px]" strokeWidth={3.2} /></span>
              {t}{s && <small className="ms-auto text-[13px] font-bold" style={{ color: '#6B6C76' }}>{s}</small>}
            </div>
          ))}
        </div>
      </div>
    </Shell>
  );
}

export function SetupGate({ onActive }: { onActive?: (on: boolean) => void }) {
  // The app's SWR cache is a custom provider (lib/swr-persist): `mutate` from 'swr' itself
  // writes to the default cache, which no screen reads — so a refresh did nothing.
  const { mutate } = useSWRConfig();
  const pathname = usePathname();
  const router = useRouter();
  const { isAcademyMember, isAcademyOnly } = useNavIdentity();
  const computer = useIsComputer();
  const ts = useTranslations('setupGate');
  // ?setup=1 turns the super user's preview on for this tab (the server refuses anyone else).
  const [preview, setPreview] = useState(false);
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('setup');
      if (q === '1') sessionStorage.setItem(PREVIEW_KEY, '1');
      if (q === '0') sessionStorage.removeItem(PREVIEW_KEY);
      setPreview(sessionStorage.getItem(PREVIEW_KEY) === '1');
    } catch { /* private mode */ }
  }, []);
  const key = preview ? `${KEY}?preview=1` : KEY;
  const { data } = useApi<SetupFacts>(key, { revalidateOnFocus: true });
  const [standalone, setStandalone] = useState(false);
  const [iosTab, setIosTab] = useState(false);
  // Steps wait for the device answer: on the first render an iPhone tab reads as "not iOS",
  // so the push step counted as walked and every reload ended on the closing screen.
  const [deviceKnown, setDeviceKnown] = useState(false);
  useEffect(() => { setStandalone(isStandalone()); setIosTab(isIosDevice()); setDeviceKnown(true); }, []);
  // "Can't install" — an install the app can't see (an Android Chrome tab) must never lock
  // somebody out. It used to live only in this state, so any remount (a full reload, the
  // update's reload, the shell's spinner) brought the install step back. Now it is also
  // stamped on the account (PATCH /api/setup {browser:true} → browserChosen); this state
  // only bridges the moment until the facts come back.
  const [installLater, setInstallLater] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [watchError, setWatchError] = useState<string | null>(null);
  // Somebody who walked at least one step sees the closing screen once it is all done.
  const [walked, setWalked] = useState(false);
  const [closed, setClosed] = useState(false);

  const steps = useMemo(() => {
    if (!data?.applicable || !deviceKnown) return [] as SetupStep[];
    return remainingSteps({
      phone: !computer,
      // Only the installed app itself counts: phone_app_opened_at is stamped by any phone
      // visit, a Safari tab included, so it would skip the install step in Safari.
      // "Continue in the browser" passes the step without claiming an install.
      installed: standalone,
      browserChosen: installLater || !!data.browserChosen,
      garmin: !!data.garmin, strava: !!data.strava, noWatch: !!data.noWatch,
      // An iPhone's Safari tab cannot be asked for notifications (only the installed app
      // can): somebody who chose "continue in the browser" is not stuck on a step that fails.
      push: !!data.push || (iosTab && !standalone),
      birthDate: data.birthDate ?? null, heightCm: data.heightCm ?? null, sizes: Object.values(data.sizes || {}),
      detailsConfirmed: data.detailsConfirmed,
    });
  }, [data, computer, standalone, installLater, iosTab, deviceKnown]);
  useEffect(() => { if (steps.length) setWalked(true); }, [steps.length]);

  const done = steps.length === 0 && walked && !closed;
  const active = (steps.length > 0 || done) && !pathname.startsWith('/dashboard/profile');
  useEffect(() => { onActive?.(active); }, [active, onActive]);
  if (!active) return null;
  const refresh = () => mutate(key);
  if (done) return <DoneStep garmin={!!data?.garmin} strava={!!data?.strava} installed={standalone} push={!!data?.push} onClose={() => {
    setClosed(true);
    // "לאפליקציה": an academy-only trainee has no club feed week, so the app opens on Today.
    const to = postLoginPath({ isAcademy: isAcademyOnly, groupId: null });
    if (isAcademyOnly && pathname !== to) router.replace(to);
  }}
    onGuide={isAcademyMember ? () => { setClosed(true); router.push(ACADEMY_GUIDE_PATH); } : undefined} />;

  const at = steps[0];
  if (at === 'install') {
    return <FirstStep birthDate={data?.birthDate} onSkip={() => {
      setInstallLater(true);
      // Best effort: should it fail, this visit still moves on (the state above).
      void (async () => {
        try {
          await fetch(KEY, { method: 'PATCH', headers: await apiHeaders(true), body: JSON.stringify({ browser: true }) });
          await refresh();
        } catch { /* holds for this visit; asked again next time */ }
      })();
    }} />;
  }
  if (at === 'watch') {
    return <WatchStep strava={!!data?.strava} busy={busy} error={watchError} onNoWatch={async () => {
      setBusy(true); setWatchError(null);
      try {
        const res = await fetch(KEY, { method: 'PATCH', headers: await apiHeaders(true), body: JSON.stringify({ noWatch: true }) });
        if (!res.ok) throw new Error(String(res.status));
        await refresh();
      } catch {
        setWatchError(ts('saveFailed')); // this step blocks the app: silence here looked like a dead button
      } finally { setBusy(false); }
    }} />;
  }
  if (at === 'push') {
    return <PushStep busy={busy} error={pushError} onEnable={async () => {
      setBusy(true); setPushError(null);
      const r = await subscribeToPush(localStorage.getItem('athlete_id') || '');
      setBusy(false);
      if (r.ok) await refresh();
      else setPushError(r.error === 'permission_denied'
        ? ts('push_blocked')
        : ts('push_failed'));
    }} />;
  }
  return data ? <DetailsStep facts={data} onSaved={refresh} /> : null;
}
