'use client';

// The installed app's first open (onboarding v2). The icon was added from the
// member's own join link, so it opens here with their token: "hi Noa", one tap
// sends a code to the address the club already has, the code goes in, and they
// are inside — signed in once, in the app itself, where an iPhone keeps the login
// and can show notifications. Strava stays available underneath.
//
// Without a link (or with one nobody knows) this is the email-code sign-in: the
// address is typed here and the same /api/auth/email-code flow runs on it. It
// never sends anyone to "/" — that is the marketing page.
//
// The journey's one look (components/onboarding/journey-ui). "ההתקנה הצליחה" and
// the install step's ✓ are claimed ONLY when this really runs installed.

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { INSTALL_KEY } from '@/lib/auth/install-key';
import { helpWhatsAppHref } from '@/lib/help-whatsapp';
import { getSupabase } from '@/lib/supabase/client';
import { AccountChoice } from '@/components/auth/AccountChoice';
import { apiFetcher, apiHeaders } from '@/lib/api';
import { postLoginPath } from '@/lib/auth/landing';
import { ONBOARDING_V2_KEY } from '@/lib/install/v2';
import { useIsComputer } from '@/lib/install/use-computer';
import { isIosDevice, isStandalone } from '@/lib/pwa';
import { trackOnb } from '@/lib/onboarding/track';
import {
  JOURNEY, JourneyCard, JourneyHero, JourneyScreen, JourneyTracker, PrimaryButton, SecondaryButton,
} from '@/components/onboarding/journey-ui';

type Who = { firstName: string | null; maskedEmail: string; mine?: boolean };

/** Whose link this is; null when nobody's. Signed in, the answer also says whether it is this account's. */
async function askWho(token: string, signedIn: boolean): Promise<Who | null> {
  const headers = signedIn ? await apiHeaders(true) : { 'Content-Type': 'application/json' };
  const res = await fetch('/api/auth/email-code', { method: 'POST', headers, body: JSON.stringify({ action: 'who', token }) });
  return res.ok ? res.json() : null;
}

/** How long "שליחת קוד חדש" waits after a send. */
const RESEND_SECONDS = 30;

export default function WelcomePage() {
  const router = useRouter();
  const tCode = useTranslations('emailCodeSheet');
  // On a computer nothing was installed: no "installed 🎉", no install step.
  const computer = useIsComputer();
  const [standalone, setStandalone] = useState(false);
  const [ios, setIos] = useState(false);
  const [token, setToken] = useState('');
  const [who, setWho] = useState<Who | null>(null);
  // The link is somebody else's than the account signed in here: whose, and who is in.
  const [otherIn, setOtherIn] = useState<{ name: string; linkOf: string } | null>(null);
  const [unknown, setUnknown] = useState(false);
  // The unknown-link sign-in: the address typed here.
  const [typedEmail, setTypedEmail] = useState('');
  const [sent, setSent] = useState(false);
  // The server gives one answer for every typed address (`signin_neutral_answer`).
  const [neutral, setNeutral] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The last verify failed: red frame on the code field until they type again.
  const [wrong, setWrong] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const help = helpWhatsAppHref('היי, אני בכניסה לאפליקציה של מדרגות והקוד במייל לא מגיע');

  const goIn = useRef(async () => {
    // Already signed in (the installed app's next opens): an academy-only trainee lands on Today.
    const me = await apiFetcher<{ academyOnly?: boolean }>('/api/auth/me').catch(() => null);
    router.replace(postLoginPath({ isAcademy: !!me?.academyOnly, groupId: null }));
  });

  useEffect(() => {
    setStandalone(isStandalone());
    setIos(isIosDevice());
    const q = new URLSearchParams(window.location.search);
    const t = q.get('t') || '';
    // `k`: the icon was added from the setup's install step while signed in in Safari
    // (api/auth/install-key) — its first open signs in by itself, once.
    const k = q.get('k') || '';
    setToken(t);
    trackOnb('welcome_open', { token: t || null, once: true });
    // This IS the new flow's app: the rest of v2 (the notifications picture) follows it here.
    // Not for the setup's icon: the required setup (components/setup/SetupGate) owns that run.
    if (!k) { try { localStorage.setItem(ONBOARDING_V2_KEY, '1'); } catch { /* private mode */ } }
    (async () => {
      const supabase = getSupabase();
      const { data } = await supabase.auth.getSession();
      if (data.session && localStorage.getItem('athlete_id')) {
        // Android opens every link in the installed app, where somebody else may be signed in: then
        // they choose. A link nobody knows, or no answer, goes in as before. So does an iPhone's icon, which
        // may carry an old link and never receives a new one.
        const link = t && !(isStandalone() && isIosDevice()) ? await askWho(t, true).catch(() => null) : null;
        if (link && link.mine === false) {
          setOtherIn({ name: localStorage.getItem('athlete_name') || '', linkOf: link.firstName || link.maskedEmail });
          return;
        }
        goIn.current();
        return;
      }
      if (INSTALL_KEY.test(k)) {
        const res = await fetch('/api/auth/claim-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verifier: k }) });
        const got = res.ok ? await res.json().catch(() => null) : null;
        if (got?.session?.access_token && got.session.refresh_token) {
          const { error } = await supabase.auth.setSession({ access_token: got.session.access_token, refresh_token: got.session.refresh_token });
          if (!error) { router.replace('/auth/resolve'); return; }
        }
        // Spent or expired: the ordinary sign-in below, nothing lost.
      }
      if (!t) { setUnknown(true); return; }
      const link = await askWho(t, false);
      if (!link) { setUnknown(true); return; }
      setWho(link);
    })().catch(() => setUnknown(true));
  }, [router]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  // By the link when there is one the API knows; by the typed address otherwise
  // (the route reads `email` only when no token is given).
  const post = (body: object) => fetch('/api/auth/email-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(unknown ? { email: typedEmail.trim(), ...body } : { token, ...body }),
  });

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError(null); setWrong(false); setBusy(true);
    try {
      const res = await post({ action: 'send' });
      if (res.status === 429) throw new Error('נשלחו כבר כמה קודים. נסו שוב בעוד רבע שעה.');
      if (res.status === 400) throw new Error('הכתובת לא נראית תקינה.');
      if (!res.ok) throw new Error('לא הצלחנו לשלוח. נסו שוב.');
      const said = (await res.json().catch(() => null)) as { neutral?: boolean } | null;
      setNeutral(said?.neutral === true);
      setSent(true); setCode(''); setCooldown(RESEND_SECONDS);
    } catch (err) { setError(err instanceof Error ? err.message : 'משהו השתבש'); } finally { setBusy(false); }
  };

  const verify = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError(null); setBusy(true);
    let failed = false;
    try {
      const res = await post({ action: 'verify', code });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error === 'wrong-code' && data.left ? (data.left === 1 ? 'הקוד לא נכון. נשאר ניסיון אחד.' : `הקוד לא נכון. נשארו עוד ${data.left} ניסיונות.`) : 'הקוד לא נכון או שפג תוקפו. אפשר לנסות שוב, או לבקש קוד חדש. כדאי לבדוק שהמייל נכון.');
      if (data.session?.access_token && data.session?.refresh_token) {
        await getSupabase().auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
      }
      localStorage.setItem('athlete_id', data.athleteId);
      localStorage.setItem('athlete_name', data.name || '');
      // The name they gave on the form, for the first-run welcome inside the app.
      if (who?.firstName) localStorage.setItem('mc-first-name', who.firstName);
      localStorage.setItem('athlete_email', data.email);
      if (data.groupId) localStorage.setItem('athlete_group_id', data.groupId); else localStorage.removeItem('athlete_group_id');
      router.replace(postLoginPath({ role: data.role, isAcademy: data.isAcademy, groupId: data.groupId }));
    } catch (err) {
      failed = true;
      setError(err instanceof Error ? err.message : 'משהו השתבש');
      // A wrong code is cleared, framed red and focused again, so the next try is a
      // fresh six digits rather than editing the wrong ones.
      setWrong(true); setCode('');
    } finally {
      setBusy(false);
      if (failed) requestAnimationFrame(() => codeRef.current?.focus());
    }
  };

  if (otherIn) return <AccountChoice {...otherIn} next={`/welcome?t=${encodeURIComponent(token)}`} onStay={() => void goIn.current()} />;

  // The address the code goes to: masked by the link, or the one they typed.
  const to = unknown ? typedEmail.trim() : who?.maskedEmail || '';
  const tip = computer ? 'אפשר להעתיק מהמייל ולהדביק כאן' : ios ? 'באייפון הוא יופיע מעל המקלדת, לוחצים עליו' : null;
  // A phone browser tab installed nothing: the step stays, drawn neutral, no ✓ on it.
  const installSkipped = !computer && !standalone;

  const hero = (
    <JourneyHero
      eyebrow={standalone && !computer ? 'ההתקנה הצליחה 🎉' : 'מועדון הריצה של מדרגות'}
      title={who?.firstName ? `שלום, ${who.firstName} 👋` : 'ברוכים הבאים 👋'}
      subtitle={unknown && !sent ? 'נכנסים עם המייל שאיתו נרשמתם' : 'נשאר רק להיכנס, פעם אחת'}
    />
  );

  if (sent) {
    return (
      <form onSubmit={verify}>
        <JourneyScreen
          testId="welcome"
          hero={hero}
          actions={
            <>
              <PrimaryButton type="submit" disabled={busy || code.length !== 6}>{busy ? 'בודקים…' : 'כניסה'}</PrimaryButton>
              <SecondaryButton outline onClick={() => send()} disabled={busy || cooldown > 0} className="mt-1">
                {cooldown > 0 ? `שליחת קוד חדש (0:${String(cooldown).padStart(2, '0')})` : 'שליחת קוד חדש'}
              </SecondaryButton>
              <p className="pt-1 text-center text-[13px]" style={{ color: JOURNEY.soft }}>
                לא הגיע? כדאי לבדוק בספאם
                {help && <> · <a href={help} target="_blank" rel="noopener noreferrer" className="font-bold underline">כתבו לנו בווטסאפ</a></>}
              </p>
              {/* The same for every typed address. A personal link's person has joined already. */}
              {unknown && (
                <>
                  <p className="text-center text-[13px]" style={{ color: JOURNEY.soft }}>לא הגיע קוד? אם ההרשמה עוד מחכה לאישור, קוד יישלח רק אחרי האישור.</p>
                  <SecondaryButton href="/register">עוד לא הצטרפתם? לבקשת הצטרפות</SecondaryButton>
                </>
              )}
            </>
          }
        >
          <JourneyTracker done={3} computer={computer} installSkipped={installSkipped} />
          <JourneyCard className="text-center">
            {unknown && neutral ? (
              <p className="text-[15px] leading-relaxed" style={{ color: JOURNEY.body }}>
                {tCode.rich('neutral', { email: to, bdi: (chunks) => <bdi dir="ltr" className="font-bold">{chunks}</bdi> })}
              </p>
            ) : (
              <>
                <p className="text-[15px] leading-relaxed" style={{ color: JOURNEY.body }}>
                  שלחנו קוד אל <bdi dir="ltr" className="font-bold">{to}</bdi>
                </p>
                {/* The route answers the same for an address it does not know; say so. */}
                {unknown && <p className="mt-0.5 text-[13px]" style={{ color: JOURNEY.soft }}>אם הכתובת רשומה במועדון, הקוד כבר בדרך</p>}
              </>
            )}
            {tip && <p className="mt-0.5 text-[13px]" style={{ color: JOURNEY.soft }}>{tip}</p>}
            <input
              ref={codeRef}
              inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6} dir="ltr" autoFocus
              value={code}
              onChange={(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); if (wrong) setWrong(false); }}
              placeholder="• • • • • •"
              aria-label="קוד הכניסה"
              aria-invalid={wrong || undefined}
              className="mt-3 h-[64px] w-full rounded-2xl border-2 px-4 text-center text-[30px] font-black tracking-[0.3em] placeholder:font-normal placeholder:text-[#D9CFC8] focus:outline-none"
              style={{ borderColor: wrong ? JOURNEY.red : JOURNEY.line, background: JOURNEY.well, color: JOURNEY.ink }}
            />
            {error && <p role="alert" className="mt-2 text-[14px] font-bold" style={{ color: JOURNEY.red }}>{error}</p>}
          </JourneyCard>
        </JourneyScreen>
      </form>
    );
  }

  if (unknown) {
    return (
      <form onSubmit={send}>
        <JourneyScreen
          testId="welcome-unknown"
          hero={hero}
          actions={
            <>
              <PrimaryButton type="submit" disabled={busy || !typedEmail.trim()}>{busy ? 'שולחים…' : 'שלחו לי קוד'}</PrimaryButton>
              <SecondaryButton href="/register?onb=v2">עוד לא נרשמתם? להרשמה</SecondaryButton>
              {/* Strava's sign-in lives on the landing page. */}
              <SecondaryButton href="/">נכנסים עם Strava</SecondaryButton>
            </>
          }
        >
          <JourneyTracker done={3} computer={computer} installSkipped={installSkipped} />
          <JourneyCard>
            <label htmlFor="welcome-email" className="mb-1 block text-[13px] font-bold" style={{ color: JOURNEY.soft }}>
              נשלח קוד של 6 ספרות למייל שאיתו נרשמתם
            </label>
            <input
              id="welcome-email" type="email" inputMode="email" autoComplete="email" required
              value={typedEmail}
              onChange={(e) => setTypedEmail(e.target.value)}
              dir={typedEmail ? 'ltr' : 'rtl'}
              placeholder="המייל שלכם"
              className={`h-[52px] w-full rounded-2xl border px-4 text-base focus:outline-none ${typedEmail ? 'text-left' : 'text-right'}`}
              style={{ borderColor: JOURNEY.line, background: JOURNEY.well, color: JOURNEY.ink }}
            />
            {error && <p role="alert" className="mt-2 text-[14px] font-bold" style={{ color: JOURNEY.red }}>{error}</p>}
          </JourneyCard>
        </JourneyScreen>
      </form>
    );
  }

  return (
    <form onSubmit={send}>
      <JourneyScreen
        testId="welcome"
        hero={hero}
        actions={
          <>
            <PrimaryButton type="submit" disabled={busy || !who}>{busy ? 'שולחים…' : 'שלחו לי קוד'}</PrimaryButton>
            {/* Another address = the typed-address sign-in right here; Strava is offered on that screen. */}
            <SecondaryButton onClick={() => { setError(null); setUnknown(true); }}>נכנסים אחרת (Strava / מייל אחר)</SecondaryButton>
          </>
        }
      >
        <JourneyTracker done={3} computer={computer} installSkipped={installSkipped} />
        <JourneyCard className="text-center">
          <p className="text-[14px]" style={{ color: JOURNEY.soft }}>נשלח לכם קוד של 6 ספרות אל</p>
          {who && <bdi dir="ltr" className="mt-0.5 block text-[16px] font-bold" style={{ color: JOURNEY.ink }}>{who.maskedEmail}</bdi>}
          {error && <p role="alert" className="mt-2 text-[14px] font-bold" style={{ color: JOURNEY.red }}>{error}</p>}
        </JourneyCard>
      </JourneyScreen>
    </form>
  );
}
