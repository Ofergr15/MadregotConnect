'use client';

import { JoinFlow } from '@/components/join/JoinFlow';
import { JOIN_UNIFIED_FOR_ALL } from '@/lib/join/flag';

import { useEffect, useState } from 'react';
import { usePreviewOnboardingV2 } from '@/lib/install/v2';
import { RegisterReceived } from './RegisterReceived';
import { U21RegisterEntry } from './U21RegisterEntry';
import { Check, CheckCircle2, Mail } from 'lucide-react';
import { Button, LoadingBlock } from '@/components/ui';
import { cn, resolveGroup } from '@/lib/utils';
import { trackOnb } from '@/lib/onboarding/track';
import { hasNonLatinLetters } from '@/lib/names/latin';
import { JOURNEY, JourneyHero, JourneyScreen, PrimaryButton } from '@/components/onboarding/journey-ui';

/**
 * /register — the shareable public sign-up page. THE ONE TO SEND PEOPLE.
 *
 * It asks two things and stamps a third: email, which group they think they
 * belong to (optional), and the time they registered. Nothing else — not a name,
 * not a phone, not a watch. Everything else is asked after approval, in
 * /join/{token}, which is what the approval email links to.
 *
 * Hardcoded Hebrew rather than next-intl keys, like /academy-register: this page
 * is only ever opened from a link the club sends to Hebrew-speaking runners, and
 * it has no locale switcher to reach.
 *
 * Deliberately says the same thing whatever the address turns out to be — already
 * a member, already applied, or brand new. See the API route: telling those apart
 * would make a public form into a "is this person in the club?" lookup.
 *
 * ── LAYOUT: A PHOTO HERO WITH ONE CARD ON IT ────────────────────────────────
 * Full-bleed club photo, the mark and the headline on it, and everything that is
 * asked for inside a single white card floating at the bottom. This is a landing
 * page, not a settings screen: it is sent cold over WhatsApp to people who have
 * never seen the app, and the photo is what says what the club is before anyone
 * reads a word.
 *
 * ── EVERYTHING ON ONE SCREEN ────────────────────────────────────────────────
 * Still sized to fit a 390×844 phone without scrolling. Someone opening a link
 * from WhatsApp decides whether to bother in the first second; a fold hiding the
 * submit button is the one thing that costs sign-ups here. If you add a field,
 * take the height from somewhere — do not let this page start scrolling.
 *
 * The form's own heights (60px field, 62px pills, 60px button) are deliberately
 * generous rather than minimal: on a page whose whole job is one submission, spare
 * height is better spent making the targets easier to hit than left as empty
 * photograph. The `short:` variants stay small — a 667px phone has none to spend.
 *
 * The דבוקה picker is three pills abreast, not the four stacked 52px rows it used
 * to be. That is what paid for the photo: 208px of list became 46px of pills, and
 * the hero got the difference. Going back to stacked rows means dropping the hero.
 *
 * `short:` (max-height 720px, defined in tailwind.config) is the same layout
 * scaled down for phones that are not 844px tall. An iPhone 6 is 667px and put the
 * submit button 169px below the fold; every `short:` on this page exists to buy
 * that back. Test any height change at BOTH 390×844 and 375×667.
 *
 * The full-height class is `min-h-viewport` (globals.css), NOT `min-h-screen` and
 * NOT `min-h-[100dvh]`. Read the comment there before changing it: those two as
 * separate classes let stylesheet order pick the winner, 100vh won, and on iOS
 * Safari 100vh is the viewport WITHOUT the toolbars — so the bottom of this page
 * lived under Safari's chrome and the submit button was unreachable.
 *
 * Two things this page must keep working on an iPhone 6, which tops out at iOS 12:
 * no `dvh`/`svh` (hence the stacked `min-height` fallbacks in that one rule) and no
 * flexbox `gap` (hence `ms-*` margins where a gap would be idiomatic — Safari only
 * got gap in 14.1).
 */

interface Group {
  id: string;
  name: string;
  /** 0-based band index from the API; -1 when the name isn't one of the three. */
  index: number;
  level: 'fast' | 'medium' | 'slow';
  marathonGoal?: string;
}

/** "דבוקה 1/2/3" — the club calls them that out loud, and this page is Hebrew-only.
 *  The old (pre-v2) photo form only; the v2 journey says "קבוצה N" (groupNameHe). */
const groupLabel = (g: Group) => (g.index >= 0 ? `דבוקה ${g.index + 1}` : g.name);

/** The v2 journey's one name for a pace group: "קבוצה N", or the club's own name. */
function groupNameHe(g: { index?: number; name: string }): string {
  const i = typeof g.index === 'number' ? g.index : resolveGroup(g.name).index;
  return i >= 0 ? `קבוצה ${i + 1}` : g.name;
}

/** "SUB 2:30" → "יעד מרתון תת 2:30"; empty when the group has no goal set. */
function goalHe(goal?: string): string {
  const g = (goal || '').trim();
  if (!g) return '';
  return `יעד מרתון ${g.replace(/^sub\s*/i, 'תת ')}`;
}

// When the app opens to the club — Thursday, 20:00 Israel time (moved a day later
// than the original Wednesday on 2026-09-05). This is a LAUNCH date, not a training
// day: the countdown tells whoever registers when they can actually start using the
// thing. Both constants live here and nothing else depends on them.
const LAUNCH_HOUR = 20;
/** 0 = Sunday … 4 = Thursday. */
const LAUNCH_DAY = 4;

/** ms until the coming launch day at LAUNCH_HOUR; if it's already that day past the
 *  hour, this rolls to next week rather than counting backwards.
 *
 *  Exported for the same reason countdownUnits is: the day and the roll-forward are
 *  the two things a reader cannot verify by looking, and getting the day wrong shows
 *  a wrong date to everyone who opens the link. */
export function msToLaunch(now = new Date()): number {
  const target = new Date(now);
  target.setHours(LAUNCH_HOUR, 0, 0, 0);
  const daysAhead = (LAUNCH_DAY - target.getDay() + 7) % 7;
  target.setDate(target.getDate() + daysAhead);
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 7);
  return target.getTime() - now.getTime();
}

const DAY_MS = 86_400_000;

interface CountdownUnit {
  /** Stable react key AND the Hebrew caption under the numeral. */
  label: string;
  value: number;
  /** Zero-pad to two digits — minutes and seconds only, so they don't jitter. */
  pad?: boolean;
}

/**
 * How the remaining time is broken up. Always three blocks; what the last one
 * counts depends on how close the launch is.
 *
 * Over 24h: ימים + שעות + דקות. Under 24h the days block is dropped and seconds
 * take its place — launch night is the same day by then, so the ticking is the
 * point, where four days out it would just read as a deadline. Keeping the count
 * at three either way means the flip changes the labels and nothing else moves.
 *
 * Pure and exported so both modes and the boundary between them can be checked
 * without waiting for a Tuesday.
 */
export function countdownUnits(ms: number): CountdownUnit[] {
  // Clamped: msToLaunch() rolls forward to next week so this should never
  // be negative, but a clock skew must not render "-1 שניות".
  const total = Math.max(0, ms);
  const minutes = { label: 'דקות', value: Math.floor((total / 60_000) % 60), pad: true };
  if (total >= DAY_MS) {
    return [
      { label: 'ימים', value: Math.floor(total / DAY_MS) },
      { label: 'שעות', value: Math.floor((total / 3_600_000) % 24) },
      minutes,
    ];
  }
  return [
    { label: 'שעות', value: Math.floor(total / 3_600_000) },
    minutes,
    { label: 'שניות', value: Math.floor((total / 1_000) % 60), pad: true },
  ];
}


/**
 * The photo the whole page sits on, plus the scrim that makes white type legible
 * over it.
 *
 * `absolute inset-0` on a plain <img> rather than a CSS `background-image`: the
 * photo is content here (it is the only thing on screen for the first beat), so
 * it gets an `alt`, it gets `fetchPriority`, and it fails to a solid dark plate
 * instead of a white page with black text on it.
 *
 * ⚠️ The scrim is not decoration, and it is doing MORE work than it used to.
 * There is no card on this page any more — every piece of type, down to the 10px
 * footnotes, sits directly on the photograph, so the scrim is the only thing
 * standing between the copy and a bright patch of sky or sunlit concrete. White
 * type measures under 2:1 on this photo unscrimmed.
 *
 * Three stops, not two: the middle of the frame is where the runners are and is
 * already dark, but the top (sky, pale concrete) and the bottom (the footnotes,
 * at 10px the most fragile type here) both need more. Anything that lightens
 * these values has to be checked against the brightest pixel in the photo, not
 * against the average. If the photo is ever swapped, re-measure before adjusting.
 */
function HeroBackdrop() {
  return (
    <div className="absolute inset-0 overflow-hidden bg-ink-900" aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/images/hero-running.jpg"
        alt=""
        // Above the fold and the largest paint on the page — this is the LCP
        // element, so it must not be lazy.
        fetchPriority="high"
        decoding="async"
        className="absolute inset-0 h-full w-full object-cover object-center"
      />
      <div className="absolute inset-0 bg-gradient-to-b from-black/70 via-black/55 to-black/85" />
    </div>
  );
}

/**
 * The club's mark and the clock, white on the photo.
 *
 * `logo-white.png`, not the black `logo.png` the card used to show: the mark is a
 * line drawing, and the black one disappears into a dark photo.
 *
 * ── WHY THE COUNTDOWN LIVES UP HERE, AND WHY IT IS PLACED TO THE PIXEL ──────
 * The clock used to sit at the very bottom, under the submit button. It is now
 * directly under the mark, which is the first thing read.
 *
 * ⚠️ Its vertical position is CONSTRAINED BY THE PHOTOGRAPH, not chosen. Behind
 * this area is the black SAYSKY teardrop banner, and the banner carries a white
 * star and a white wordmark. White numerals crossing that white artwork is
 * unreadable mush — it is legible on the banner's plain black, and only there.
 *
 * The trap: the star does not sit still. The photo is `object-cover object-center`,
 * so it is rescaled per viewport, and the star's top edge measured out anywhere
 * from y136 (320×480) to y240 (390×844). A single mark height therefore CANNOT be
 * right everywhere — and the previous one was not. 132px was measured at 390×844
 * and correct there, while quietly putting the numerals 7px onto the star at
 * 390×734 and 1.5px at 320×480.
 *
 * So the mark's height is banded by viewport height, in `.hero-mark` in
 * globals.css — the table of star positions and clearances lives there, next to
 * the numbers it explains. Read it before changing any of this.
 *
 * That budget is also why the "להשקת האפליקציה" label sits BELOW the numbers
 * instead of above them: moving it down freed the ~30px the numbers needed to
 * clear the star, and it was the only arrangement that did not require shrinking
 * the mark.
 *
 * ⚠️ Contrast is NOT the warning sign here, which is exactly how the 390×734 case
 * survived: white on this scrimmed photo measures 6.5:1 even sitting on the star,
 * so it passes AA while looking broken. The only reliable check is to project the
 * star's position in the source JPEG through object-cover and compare rectangles.
 */
function HeroHeading() {
  return (
    // `justify-start`, not `justify-center`. Centring inside flex-1 pinned the
    // mark to the middle of whatever space was left over, which on a tall phone
    // put it below the optical centre of the photograph — the runners are in the
    // upper half, and the mark was sitting on their backs. Anchored to the top
    // instead, so it reads as a masthead and the growing/shrinking happens below
    // it rather than under it.
    <div className="flex-[2] min-h-0 flex flex-col items-center justify-start text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {/* ⚠️ No height here on purpose. `.hero-mark` (globals.css) sets it in five
          height bands, because the white artwork it has to clear moves with the
          viewport — see the table there. A literal `h-[...]` is only ever correct
          at one screen size. */}
      <img
        src="/images/logo-white.png"
        alt="מדרגות — After 2KM Running Club"
        className="hero-mark w-auto object-contain"
      />

      {/* ⚠️ `.hero-mark-gap`, also banded. This gap is load-bearing twice over: it
          is what separates the numerals from the mark, and it is the last 10–12px
          before they reach the banner's white star. Growing it walks them onto it. */}
      <div className="hero-mark-gap w-full">
        <CountdownRow />
      </div>

      {/* The subject of the numbers, and the first of the two lines of prose up here. A
          countdown with no subject is a puzzle — especially for the people this
          link is sent to, who have never seen the app. It reads AFTER the numerals
          rather than before ("5 ימים 3 שעות 14 דקות → להשקת האפליקציה"), which is
          what freed the space for them to clear the banner artwork.
          Centred, under the centred row of numerals it belongs to. It was pinned to
          the right edge for a while to dodge the banner's white star; measured, the
          star sits far enough left that a centred line of this length clears it, and
          hanging off one edge under a centred row read as a mistake. */}
      <p className={cn('mt-1 w-full text-center text-[14px] short:text-13 font-semibold text-white/90', TEXT_ON_PHOTO)}>
        להשקת האפליקציה
      </p>

      {/* The date in words, under the clock. A countdown alone answers "how long"
          but never "when" — somebody opening this link on Tuesday cannot turn
          "3 ימים 4 שעות" into a plan without doing the arithmetic, and the people
          it is sent to are being asked to be somewhere at a particular hour.
          Explicitly requested on 2026-09-06, replacing an earlier decision to let
          the numerals speak alone.
          Kept to its own line, BELOW the label, so it grows the block downwards
          into the flex slack rather than upwards into the banner's white star —
          the numerals' clearance is 8–12px and must not be spent here. */}
      <p className={cn('mt-0.5 w-full text-center text-13 short:text-[12px] font-medium text-white/80', TEXT_ON_PHOTO)}>
        יום חמישי ב-20:00 בערב
      </p>
    </div>
  );
}

/**
 * How long until the app opens — the LAST thing in the card, under the button.
 *
 * ⚠️ Exactly ONE line of prose about the time goes with this clock, and it is the
 * static one in HeroHeading ("יום חמישי ב-20:00 בערב"). A generated sentence
 * ("עוד 4 ימים, 4 שעות ו-11 דקות להשקת האפליקציה") was tried here and removed: it
 * restated these three numerals word for word. The named day and hour is a
 * different fact from the numerals — it answers "when", which a countdown never
 * does — which is why that one stayed and the generated one did not.
 */
function CountdownRow() {
  // null on the first render so the server and client markup agree — a live clock
  // in SSR output is a hydration mismatch waiting to happen.
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    // Every second, in both modes. Minutes are always on screen, so a slower tick
    // would leave them visibly stale — up to half a minute wrong reads as a broken
    // clock, and that costs more than the render does.
    const tick = () => setLeft(msToLaunch());
    tick();
    const t = setInterval(tick, 1_000);
    return () => clearInterval(t);
  }, []);

  const units = countdownUnits(left ?? 0);

  return (
    // Fixed height, tabular numerals and a zero-padded pair: this box re-renders
    // every second in the last day, and that is exactly where a layout that
    // breathes with the digits gets noticed. The height is the same in both modes
    // so nothing moves when the third unit changes.
    <div className={cn('h-[52px] short:h-[44px] flex items-center justify-center', TEXT_ON_PHOTO)}>
      {units.map((u, i) => (
        <div key={u.label} className="flex-1 flex items-stretch">
          {i > 0 && <div className="w-px bg-white/25 my-0.5" aria-hidden="true" />}
          <div className="flex-1 text-center">
            <div className="text-[26px] short:text-[22px] leading-[1.05] font-bold text-white tabular-nums" dir="ltr">
              {left === null ? '·' : u.pad ? String(u.value).padStart(2, '0') : u.value}
            </div>
            {/* Each numeral is labelled under itself. The label has to sit with
                its own number rather than in one sentence below: "4 · 8" alone
                reads as a time of day, and in RTL nobody can tell which half is
                which. */}
            <div className="mt-0.5 text-3xs font-medium text-white/90">{u.label}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The club's own wordmark, closing the page — a rule, the name, a rule.
 *
 * NOT a copyright line, deliberately. A © notice has been legally optional since
 * the Berne Convention: copyright attaches on creation, and the notice adds no
 * protection in Israel or anywhere else that signed it. So the slot carries the
 * name of the club instead, which is the thing a stranger arriving from a
 * WhatsApp link actually needs to read.
 *
 * Letterspaced small caps rather than a logo file: the logo is already at the top
 * of this page at 132px, and repeating the mark 40px from the bottom would say
 * the same thing twice.
 *
 * The rules are flex-1 and the label is not, so the pair always centres on the
 * wordmark whatever the screen width — no magic widths to re-tune at 320px.
 * ⚠️ `ms-*`/`me-*` on the label, not `gap-*`: Safari only got flexbox gap in
 * 14.1 and this page has to lay out on an iPhone 6.
 */
function PoweredBy() {
  return (
    <div className="mt-6 short:mt-3.5 flex items-center justify-center">
      <span className="h-px flex-1 max-w-[52px] bg-white/25" aria-hidden="true" />
      {/* ⚠️ dir="ltr" is load-bearing. "@Madregot After 2KM" is neutral-then-Latin,
          so under this page's RTL parent the bidi algorithm moved the "@" to the
          far end and it rendered "MADREGOT AFTER 2KM@". The margins stay ms/me
          because they are symmetric here, so the dir flip costs nothing. */}
      <span dir="ltr" className="ms-3 me-3 text-3xs font-semibold uppercase tracking-[0.3em] text-white/80">
        @Madregot After 2KM
      </span>
      <span className="h-px flex-1 max-w-[52px] bg-white/25" aria-hidden="true" />
    </div>
  );
}

/**
 * A soft shadow for white type sitting directly on the photograph.
 *
 * ⚠️ Every piece of copy on this page is on the photo — there is no card. The
 * scrim in HeroBackdrop gets the average luminance down, but a photo has local
 * highlights (a shoulder, a patch of sky, the sunlit track) and the scrim cannot
 * see them. This is what stops a letterform dissolving into one. Applied to the
 * headline, the countdown and the footnotes; NOT to the fields and pills, which
 * carry their own tinted backgrounds instead.
 *
 * Cheap in the right way: darkening the scrim until the type is safe everywhere
 * would mean darkening it until the photograph stops reading as a photograph,
 * which is the whole point of the page.
 */
const TEXT_ON_PHOTO = '[text-shadow:0_1px_8px_rgba(0,0,0,0.65)]';

/**
 * The shared skin for the two interactive surfaces on the photo — the email
 * field and the דבוקה pills.
 *
 * A tint plus a blur, not a solid fill: the photo has to keep showing through or
 * the page is back to being cards on a background, which is what this design
 * replaced. `bg-white/10` over the scrim is enough to hold 15px white type at
 * 7:1 while still reading as glass. `backdrop-blur-sm` is what handles the case
 * the tint can't — a hard bright edge (a white singlet) crossing behind a row.
 *
 * ⚠️ `-webkit-backdrop-filter` is what iOS actually implements, and Tailwind
 * emits both spellings for `backdrop-blur-*`. Do not hand-roll this in a style
 * attribute or it silently does nothing on every iPhone.
 */
const FIELD = 'rounded-pill border bg-white/10 backdrop-blur-sm';

/**
 * Addresses this BROWSER has already sent. Not a server check on purpose.
 *
 * The API answers `{ok:true}` identically for new / already-pending / already-a-
 * member, so the page cannot be told that an address is a repeat — that is the
 * whole anti-enumeration property and it must stay. But sending twice and getting
 * the same silent confirmation both times reads as "I registered twice", which is
 * exactly what Ofer reported. The DB is fine (a partial unique index over pending
 * emails means the second submit updates the first row rather than adding one);
 * only the screen was lying.
 *
 * localStorage is honest about what it actually knows: what happened on this
 * device. It reveals nothing about anyone else's address, so it can say so plainly.
 */
const SENT_KEY = 'madregot_register_sent';

function readSent(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = JSON.parse(window.localStorage.getItem(SENT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter(x => typeof x === 'string') : [];
  } catch {
    // Private-mode or a corrupted value. The form still works without it; the
    // only thing lost is the "you already sent this" nicety.
    return [];
  }
}

function rememberSent(email: string) {
  try {
    const next = [...new Set([...readSent(), email])].slice(-10);
    window.localStorage.setItem(SENT_KEY, JSON.stringify(next));
  } catch {
    /* nothing to do — see readSent() */
  }
}

/**
 * The unified sign-up (lib/join/flag.ts) for whoever sees it, today's form otherwise.
 * A wrapper, not an early return in the form: the gate can change after the first
 * render, and the form's hooks must run the same way every time.
 */
export default function RegisterPage() {
  const v2 = usePreviewOnboardingV2();
  const [asked, setAsked] = useState<{ join: boolean; path: 'club' | 'academy' | null }>({ join: false, path: null });
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const path = q.get('path');
    setAsked({ join: q.get('join') === '1', path: path === 'club' || path === 'academy' ? path : null });
  }, []);
  if (JOIN_UNIFIED_FOR_ALL || v2 || asked.join) return <JoinFlow initialPath={asked.path} />;
  return <LegacyRegister />;
}

function LegacyRegister() {
  const v2 = usePreviewOnboardingV2();
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  // null = not answered yet. Nothing is preselected (2026-10-19): "not sure" used to
  // be, so anyone who never touched the question arrived with no group, and the
  // approver had to pick one before letting them in. '' is the explicit "not sure".
  const [groupId, setGroupId] = useState<string | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  /**
   * What the address turned out to be, as the server reports it:
   * 'new' — first time; 'pending' — already waiting for approval;
   * 'member' — already has an account.
   */
  const [state, setState] = useState<'new' | 'pending' | 'member'>('new');
  /** The normalised address that was actually sent — what the success screen shows. */
  const [sentEmail, setSentEmail] = useState('');
  const [error, setError] = useState<string | null>(null);

  // The top of the joining funnel (lib/onboarding/events): which device people register from.
  useEffect(() => { trackOnb('register_view', { once: true, meta: { v2 } }); }, [v2]);

  useEffect(() => {
    // The group field is optional, so a failure here is not worth surfacing —
    // the form still submits without it.
    fetch('/api/public/groups')
      .then(r => r.json())
      .then(d => setGroups(d.groups || []))
      .catch(() => {});
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (v2 && !fullName.trim()) { setError('איך קוראים לך?'); return; }
    if (!email.trim()) { setError('צריך אימייל'); return; }
    if (v2 && groupId === null && groups.length > 0) { setError('בחרו קבוצת קצב (או "לא בטוחים")'); return; }
    // Normalised the same way the API does it, or "Ofer@Gmail.com" and
    // "ofer@gmail.com" would look like two different addresses to this check while
    // the server treats them as one.
    const normalised = email.trim().toLowerCase();
    const alreadySent = readSent().includes(normalised);
    setSubmitting(true);
    try {
      const res = await fetch('/api/public/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          groupId: groupId || undefined,
          ...(v2 ? { fullName: fullName.trim() || undefined, phone: phone.trim() || undefined, onb: 'v2' } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error === 'invalid-email' ? 'האימייל לא נראה תקין' : res.status === 429 ? 'היו יותר מדי ניסיונות. אפשר לנסות שוב בעוד כמה דקות.' : 'ההרשמה נכשלה, נסו שוב');
      }
      // Still posted, even on a repeat: the request is idempotent server-side, and
      // it is how a corrected group choice gets saved. Only the wording changes.
      rememberSent(normalised);
      setSentEmail(normalised);
      // The server knows whether this address is already a member or already
      // queued; localStorage only knows about this device, so it is the fallback
      // for an older deployment or a response without the field.
      setState(data.state === 'member' || data.state === 'pending' ? data.state : alreadySent ? 'pending' : 'new');
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ההרשמה נכשלה, נסו שוב');
    } finally {
      setSubmitting(false);
    }
  };

  if (done && v2) {
    return <RegisterReceived state={state} email={sentEmail} name={fullName.trim()} />;
  }

  if (done) {
    // One heading and one line each. The three-step list that was here said too
    // much — the only thing anyone needs is WHEN the mail arrives.
    const copy = {
      new: {
        title: 'ההרשמה נשלחה',
        line: 'ביום חמישי ב-20:00 יתחילו להישלח המיילים עם הקישור לכניסה לאפליקציה.',
      },
      pending: {
        title: 'כבר נרשמת',
        line: 'הכתובת הזאת כבר בהרשמה. ביום חמישי ב-20:00 יתחילו להישלח המיילים עם הקישור לכניסה לאפליקציה.',
      },
      // Not "you already applied" — this address has an account. Saying so is what
      // stops a member re-registering and waiting for a mail that isn't coming.
      member: {
        title: 'הכתובת הזאת כבר רשומה',
        line: 'יש לך כבר חשבון במדרגות, אין צורך להירשם שוב. ביום חמישי ב-20:00 יתחילו להישלח המיילים עם הקישור לכניסה לאפליקציה.',
      },
    }[state];

    return (
      // Same photo, same type on it, no card here either. Landing on a
      // different-looking screen half a second after submitting reads as a
      // different app, which is what the white card this replaced used to do.
      <div className="relative min-h-viewport" dir="rtl">
        <HeroBackdrop />
        <div className="relative max-w-md mx-auto min-h-viewport flex flex-col px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] short:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <HeroHeading />

          {/* ── TYPE SIZES ARE MATCHED TO THE FORM SCREEN ─────────────────────
              This screen was set a whole step smaller than the one it replaces —
              an 18px heading over an 11px line, where the form's headline is 30px
              and its fields are 14px. On a page with no card, small type on a
              photograph is also the hardest thing to read, so it was smallest
              exactly where it mattered most.

              Now aligned to the same scale: the heading matches HeroHeading's
              subordinate weight and the body matches the form's field text at
              15px. This is the only screen in the flow with nothing to do on it,
              so it can afford the size — there is no button competing for the
              eye. */}
          <div className={cn('text-center', TEXT_ON_PHOTO)}>
            {/* Solid white disc: the one filled shape on a page of outlines, so
                the outcome is legible before a word of it is read. */}
            <span className="w-12 h-12 short:w-11 short:h-11 rounded-full bg-white flex items-center justify-center mx-auto">
              <CheckCircle2 className="h-6 w-6 short:h-5 short:w-5 text-ink-900" strokeWidth={2.5} />
            </span>

            {/* A different heading per outcome: someone resubmitting is asking
                "did the first one work?", and "ההרשמה נשלחה" a second time does not
                answer that — which is why the same address got sent twice. */}
            <h2 className="mt-4 short:mt-2.5 text-[24px] short:text-xl font-bold leading-tight text-white">{copy.title}</h2>
            {/* 17px, a step ABOVE the form's fields. This line is the only place
                the page says what actually happens next — and on the "כבר נרשמת"
                outcome it is also the only place that says the first submission
                worked. It carries more than the heading does, so it is not sized
                as a caption under it. */}
            <p className="mt-2.5 short:mt-1.5 text-[17px] short:text-[15px] text-white/95 leading-relaxed">{copy.line}</p>

            {/* The NORMALISED address, not what was typed. Someone who typed
                "Dana.Levi92@Gmail.com" is registered as lowercase, and showing
                them the capitals back invites them to wonder whether the two are
                the same record. They are. */}
            <p className={cn('mt-4 short:mt-2.5 inline-flex items-center border-white/25 px-3.5 py-2 short:py-1.5 text-2xs text-white/90', FIELD)}>
              הכתובת:
              <span dir="ltr" className="me-2 text-13 font-semibold text-white">{sentEmail}</span>
            </p>
          </div>

          <div className="flex-1 min-h-0" />

          {/* Same treatment as the form screen's footnotes: own paragraphs, uneven
              rhythm, the weightier line first. See the note there. */}
          <p className={cn('px-2 text-center text-2xs short:text-3xs font-semibold leading-relaxed text-white', TEXT_ON_PHOTO)}>
            ההרשמה לרצי האקדמיה תיפתח מספר ימים לאחר ההשקה.
          </p>
          <p className={cn('mt-2 px-2 text-center text-2xs short:text-3xs leading-relaxed text-white/80', TEXT_ON_PHOTO)}>
            לא הגיע מייל? כדאי לבדוק גם בספאם.
          </p>

          <PoweredBy />
        </div>
      </div>
    );
  }

  if (v2) {
    // Onboarding v2: the joining journey's one look (components/onboarding/journey-ui),
    // the same sunset header the "we got it" screen, the approval mail and the
    // sign-in all carry. The photo layout below stays for the old flow.
    const fieldCls = 'h-[52px] w-full rounded-2xl border bg-white px-4 text-base focus:outline-none';
    const fieldStyle = { borderColor: JOURNEY.line, color: JOURNEY.ink };
    const nameNotLatin = !!fullName.trim() && hasNonLatinLetters(fullName);
    return (
      // The form wraps the whole screen so the submit pill in the bottom bar
      // (JourneyScreen's `actions`) is inside it.
      <>
      <form onSubmit={submit}>
        <JourneyScreen
          testId="register-v2"
          hero={<JourneyHero title="מצטרפים לרוץ איתנו" subtitle="דקה, ואנחנו חוזרים אליכם" />}
          actions={
            <>
              <PrimaryButton type="submit" disabled={submitting}>{submitting ? 'שולחים…' : 'שליחת הבקשה'}</PrimaryButton>
              <p className="pt-1 text-center text-[13px] font-semibold" style={{ color: JOURNEY.soft }}>
                ✓ בחינם · ✓ בלי סיסמה · ✓ מאשרים בדרך כלל תוך יום
              </p>
            </>
          }
        >
          <div>
            <label htmlFor="reg-name" className="mb-1 block text-[13px] font-bold" style={{ color: JOURNEY.soft }}>שם מלא</label>
            <input
              id="reg-name" type="text" autoComplete="name" required value={fullName}
              onChange={e => setFullName(e.target.value)}
              // Roster names are Latin (lib/names/latin): it is how the name reads on
              // the watch and on Strava, and how the coach finds the runner.
              placeholder="שם מלא באנגלית"
              className={fieldCls} style={fieldStyle}
            />
            {nameNotLatin && <p className="mt-1 text-[13px]" style={{ color: JOURNEY.soft }}>באותיות באנגלית, בבקשה. למשל Noa Levi</p>}
          </div>
          <div>
            <label htmlFor="reg-email" className="mb-1 block text-[13px] font-bold" style={{ color: JOURNEY.soft }}>מייל</label>
            <input
              id="reg-email" type="email" inputMode="email" autoComplete="email" required value={email}
              onChange={e => setEmail(e.target.value)}
              // LTR once there is an address in it; the Hebrew placeholder reads right-aligned.
              dir={email ? 'ltr' : 'rtl'}
              placeholder="המייל שלכם"
              className={cn(fieldCls, email ? 'text-left' : 'text-right')} style={fieldStyle}
            />
          </div>
          <div>
            <label htmlFor="reg-phone" className="sr-only">טלפון</label>
            <input
              id="reg-phone" type="tel" inputMode="tel" autoComplete="tel" value={phone}
              onChange={e => setPhone(e.target.value)}
              dir={phone ? 'ltr' : 'rtl'}
              placeholder="טלפון (לא חובה) · למקרה שנצטרך לחזור אליכם"
              className={cn(fieldCls, 'text-right')} style={fieldStyle}
            />
          </div>

          {/* One term for the club's groups on every journey screen: קבוצת קצב. A
              PREFERENCE, so optional — group_id is nullable and the coach assigns
              it at approval either way, hence the "not sure" row. */}
          <fieldset>
            <legend className="mb-1 block text-[13px] font-bold" style={{ color: JOURNEY.soft }}>קבוצת קצב</legend>
            <div className="flex flex-col gap-2">
              {[...groups.map(g => ({ id: g.id, title: groupNameHe(g), sub: goalHe(g.marathonGoal) })), { id: '', title: 'לא בטוחים?', sub: 'המאמן יחליט' }].map(o => {
                const selected = groupId === o.id;
                return (
                  <label
                    key={o.id || 'unsure'}
                    className="flex min-h-[52px] cursor-pointer items-center gap-3 rounded-2xl border-2 bg-white px-4"
                    style={{ borderColor: selected ? JOURNEY.dusk : JOURNEY.line }}
                  >
                    <input type="radio" name="group" checked={selected} onChange={() => setGroupId(o.id)} className="sr-only" />
                    <span className="min-w-0 flex-1 text-[15px]" style={{ color: JOURNEY.ink }}>
                      <b>{o.title}</b>{o.sub && <span style={{ color: JOURNEY.soft }}> · {o.sub}</span>}
                    </span>
                    <span
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2"
                      style={selected ? { background: JOURNEY.dusk, borderColor: JOURNEY.dusk } : { borderColor: JOURNEY.line }}
                      aria-hidden="true"
                    >
                      {selected && <Check className="h-3.5 w-3.5 text-white" strokeWidth={3.5} />}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {error && (
            <p role="alert" className="rounded-2xl px-4 py-2.5 text-center text-[14px] font-bold text-white" style={{ background: JOURNEY.red }}>{error}</p>
          )}
        </JourneyScreen>
      </form>
      {/* U21 demo entry — the bottom section of the registration page. Same
          placement as the classic look below; see U21RegisterEntry's header. */}
      <U21RegisterEntry />
      </>
    );
  }

  return (
    <div className="relative min-h-viewport" dir="rtl">
      <HeroBackdrop />

      {/* px-5, and nothing between the fields and the photo. The card that used to
          hold all of this is gone: the form IS the page now, which is why the
          hero above it is `flex-1` and takes every pixel of slack. */}
      <div className="relative max-w-md mx-auto min-h-viewport flex flex-col px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] short:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <HeroHeading />

        <form onSubmit={submit}>
          {/* No visible label — the placeholder and the envelope say what this is,
              and on a page with one field a label above it is a row of type that
              buys nothing. The <label> is still here for screen readers. */}
          <label htmlFor="reg-email" className="sr-only">אימייל</label>
          <div className={cn('flex items-center h-[60px] short:h-[54px] border-white/25 px-4 focus-within:border-white', FIELD)}>
            <input
              id="reg-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              dir="ltr"
              required
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="you@example.com"
              // `text-base` and `h-full`, both for the same reason — the phone this
              // page exists for. Under 16px iOS Safari zooms the page in the moment
              // the field takes focus and does not zoom back out, on the ONE screen
              // where a stranger is deciding whether this club looks like it works.
              // And `p-0` inside a 60px row left the input's own box 20px tall, so
              // the tappable area was a third of the field it looks like: the glass
              // frame is the visual target, `h-full` makes it the real one.
              className="flex-1 min-w-0 h-full bg-transparent border-0 p-0 text-base text-white placeholder-white/60 text-left focus:outline-none focus:ring-0"
            />
            {/* Last in the DOM, so in RTL it lands on the LEFT — the far end from
                where Hebrew starts, and the end the LTR address runs toward.
                ⚠️ `ms-`, not `me-`: this icon has no dir of its own, so it follows
                the RTL parent and margin-inline-START is its RIGHT side, which is
                the side the input is on. */}
            <Mail className="ms-3 h-4 w-4 shrink-0 text-white/70" aria-hidden="true" />
          </div>
          {/* "מועדפת" is carrying real weight: the picker used to have a
              "לא בטוח/ה — שהמאמן יחליט" row, which was both the escape hatch AND
              the thing that made the question look answerable-by-skipping. With
              that row gone, "לאיזו דבוקה את/ה משתייך?" over three pills reads as
              required, and an unsure runner would guess rather than leave it. A
              PREFERENCE is obviously optional, and group_id is nullable — the
              coach assigns it at approval either way. */}
          <p className={cn('mt-6 short:mt-2.5 mb-3.5 short:mb-2 text-center text-2xs short:text-3xs text-white/90', TEXT_ON_PHOTO)}>
            בחרו דבוקה מועדפת
          </p>

          {/* Three abreast, each with a dial. The radio input itself is visually
              hidden and the dial stands in for it — but unlike the old list, the
              dial is DRAWN: with no card behind these, "selected" had to be
              readable from the pill alone, and a fill change on glass is too
              subtle on a photo that is already busy.
              ⚠️ `ms-2` for the inter-pill gap, not `gap-2`: Safari only got
              flexbox gap in 14.1, and this page has to lay out on an iPhone 6. */}
          <div className="flex">
            {groups.map((g, i) => {
              const selected = groupId === g.id;
              return (
                <label
                  key={g.id}
                  className={cn(
                    'flex-1 min-w-0 flex items-center justify-center h-[62px] short:h-[54px] cursor-pointer px-2',
                    FIELD,
                    i > 0 && 'ms-2',
                    // Orange, the page's one accent — the same token as the rule
                    // under the headline and the button below.
                    selected ? 'border-band-3 bg-band-3/25' : 'border-white/25',
                  )}
                >
                  <input type="radio" name="group" checked={selected} onChange={() => setGroupId(g.id)} className="sr-only" />
                  <span className="min-w-0 text-center">
                    {/* `band-3` and NOT `band-3-ink` — the one place in the app where that is
                        right. The `-ink` companion exists because the squad orange is 3.22:1 as
                        text on a LIGHT surface; this page is dark, and the same orange measures
                        about 5:1 on it. Swapping in the dark-brown companion here would put dark
                        on dark and make the selected group the unreadable one. Polarity decides
                        which token is correct, not the token's name. */}
                    <span className={cn('block text-2xs font-semibold leading-tight', selected ? 'text-band-3' : 'text-white')}>
                      {groupLabel(g)}
                    </span>
                    {g.marathonGoal && (
                      <span dir="ltr" className="block text-2xs leading-tight text-white/80">{g.marathonGoal}</span>
                    )}
                  </span>
                  {/* The dial, last so RTL puts it on the left of the label. A
                      filled orange disc when chosen, an empty ring when not. */}
                  <span
                    className={cn(
                      'ms-2 h-[18px] w-[18px] shrink-0 rounded-full flex items-center justify-center',
                      selected ? 'bg-band-3' : 'border-[1.5px] border-white/50',
                    )}
                    aria-hidden="true"
                  >
                    {selected && <Check className="h-3 w-3 text-white" strokeWidth={3.5} />}
                  </span>
                </label>
              );
            })}
          </div>
          {/* Solid red fill rather than red text: `accent-red` is tuned for AA on
              the app's light surfaces and measures under 2:1 on a dark photo, so
              the error would have been the least readable thing on screen. */}
          {error && (
            <p className="mt-3 rounded-pill bg-accent-red px-3 py-1.5 text-center text-2xs font-semibold text-white">{error}</p>
          )}

          {/* ⚠️ 19px BOLD is a contrast requirement, not a style choice: white on
              #FF5315 measures 3.22:1, which passes WCAG AA only as large text
              (≥18.66px bold). Shrinking or unbolding this label fails AA. */}
          <Button
            type="submit"
            size="lg"
            disabled={submitting}
            className="mt-5 short:mt-2.5 w-full h-[60px] short:h-[54px] rounded-pill bg-band-3 text-white hover:bg-band-3/90 text-[19px] font-bold shadow-[0_6px_22px_rgba(255,83,21,0.45)]"
          >
            {submitting && <LoadingBlock size={20} className="py-0" />}
            {submitting ? 'שולח…' : 'שליחה'}
          </Button>
        </form>

        {/* ⚠️ THE SECOND SPACER, and the reason the hero above is `flex-[2]` and not
            `flex-1`. With only one spacer every spare pixel on the screen piled up in
            a single place — 217px of empty photograph between the countdown and the
            email field, with the form welded to the bottom edge. Two spacers in a 2:1
            ratio split it instead, at whatever height the phone happens to be, so the
            form floats in the lower middle. Deleting this puts the gap back in one
            lump. */}
        <div className="flex-1 min-h-0" aria-hidden="true" />

        {/* ── THE BOTTOM THIRD IS SPACING-SENSITIVE ──────────────────────────
            Three things stack below the button now — two footnotes and the
            wordmark. The clock used to be here too, above a divider; it moved up
            under the mark, and the divider went with it (with the clock gone there
            were only footnotes left, and a rule above small print just fences it
            off). When these were set tight they read as one grey
            paragraph of small print that nobody separates into its parts.

            Two fixes, and they work together. The footnotes are now their OWN
            paragraphs with real space between them rather than two spans joined by
            a <br>, so each is a statement instead of a second line. And the second
            one lost a sentence: it was "ההרשמה טעונה אישור של מנהלי המדרגות. עד אז
            אין גישה לאפליקציה." — the second half only restated the first, since
            "טעונה אישור" already means there is no access until it is given.

            The vertical rhythm is deliberately UNEVEN: the gap above the academy
            line is bigger than the gap between the two footnotes, which is what
            groups them as a pair and separates the pair from the button. Setting
            all of these to the same value is what made this area look crowded in
            the first place. Every pixel added here comes out of the hero, which is
            `flex-1` — so it costs nothing else and cannot cause a scroll. */}
          <p className={cn('mt-5 short:mt-3 px-2 text-center text-2xs short:text-3xs font-semibold leading-relaxed text-white', TEXT_ON_PHOTO)}>
            ההרשמה לרצי האקדמיה תיפתח מספר ימים לאחר ההשקה.
          </p>
          <p className={cn('mt-2 px-2 text-center text-2xs short:text-3xs leading-relaxed text-white/80', TEXT_ON_PHOTO)}>
            ההרשמה טעונה אישור של מנהלי המדרגות.
          </p>

        <PoweredBy />
      </div>

      {/* ── U21 ENTRY, BELOW THE FOLD ───────────────────────────────────────
          Ofer (Nov 19): "בעמוד הרשמה יהיה למטה סקשן שבו לא נבקש סטראבה או גוגל
          או משהו ואז יהיה בחירת מסלול וכניסה קדימה" — a feasibility demo, no
          billing or eligibility check yet. It lives BELOW the min-h-viewport
          screen: the one-screen no-scroll rule above still governs the sign-up
          itself, and the demo section is the first thing a scroll finds. The
          dark band continues the photo's polarity so the white card reads as
          part of the page, not a pasted-on strip. */}
      <U21RegisterEntry className="bg-neutral-950" />
    </div>
  );
}
