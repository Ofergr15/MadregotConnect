'use client';

// Shared UI primitives — the single source for cards, buttons, spinners, empty
// states, and skeletons. The app had a design system in globals.css that got
// abandoned (three card recipes, three spinner styles, near-dead .btn/.input);
// these consolidate them so every screen is cut from the same cloth. All brand
// color comes from the `primary` token (now the real #1525FF), never hardcoded.

import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { Sheet } from './Sheet';

export { Sheet } from './Sheet';
export { InsetSection, InsetRow } from './InsetList';
export { BackNav } from './BackNav';

// ── Spinner ──────────────────────────────────────────────────────────────────
// One brand-colored ring, replacing the mix of border-b-2 half-circles and
// ad-hoc rings across the app.
//
// `tone="ink"` is for the app-open path only — the auth gate and the landing
// check that sit between the (monochrome) AppSplash and the first real screen.
// Those are the same moment as the splash, and a blue ring appearing a beat after
// a black-and-white splash is a colour arriving from nowhere. Everywhere else
// keeps the brand ring, so this stays an opt-in and not a repaint of every
// loading state in the app.
//
// It has to be a prop rather than a className: the colours are inline styles
// (they're derived from `size`), and inline styles beat any utility class, so
// `className="border-ink-900"` on this component silently does nothing.
type SpinnerTone = 'brand' | 'ink';

const SPINNER_TONES: Record<SpinnerTone, { track: string; head: string }> = {
  brand: { track: 'rgba(21,37,255,0.22)', head: '#1525FF' },
  ink: { track: 'rgba(29,30,38,0.18)', head: '#1D1E26' },
};

export function Spinner({
  size = 24,
  className,
  tone = 'brand',
}: {
  size?: number;
  className?: string;
  tone?: SpinnerTone;
}) {
  const { track, head } = SPINNER_TONES[tone];
  return (
    <span
      role="status"
      aria-label="Loading"
      className={cn('inline-block rounded-full animate-spin', className)}
      style={{
        width: size,
        height: size,
        borderWidth: Math.max(2, Math.round(size / 12)),
        borderStyle: 'solid',
        borderColor: track,
        borderTopColor: head,
      }}
    />
  );
}

// A full-area centered spinner for page/section loading.
export function LoadingBlock({
  className,
  size = 28,
  tone,
}: {
  className?: string;
  size?: number;
  tone?: SpinnerTone;
}) {
  return (
    <div className={cn('flex items-center justify-center py-16', className)}>
      <Spinner size={size} tone={tone} />
    </div>
  );
}

// ── Card ─────────────────────────────────────────────────────────────────────
// variant: 'solid' (default) | 'muted' | 'plain'. The designer's card is a plain
// white 25px surface with no border at all — the page grey behind it is what
// separates it — so all three variants collapse to one shape; `muted` keeps a
// hint of recession via opacity.
export function Card({
  variant = 'solid',
  className,
  children,
  ...rest
}: {
  variant?: 'solid' | 'muted' | 'plain';
  className?: string;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLDivElement>) {
  const variants = { solid: 'bg-card', muted: 'bg-card/70', plain: 'bg-card' };
  return (
    <div className={cn('rounded-card', variants[variant], 'p-4 sm:p-5', className)} {...rest}>
      {children}
    </div>
  );
}

// ── Button ───────────────────────────────────────────────────────────────────
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
type ButtonSize = 'sm' | 'md' | 'lg';

export function Button({
  variant = 'primary',
  size = 'md',
  className,
  children,
  ...rest
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  // The frames' buttons are 50px pills at weight 700.
  //
  // The focus ring is on `focus-visible`, so it only ever appears for keyboard
  // and never after a tap or a click — which is why it can be this loud without
  // touching the design. It had no focus style at all, and because every screen
  // builds its controls from this one component that meant a keyboard user could
  // not see where they were anywhere in the app (the probe counted 21 unringed
  // controls on /dashboard/practice-attendance alone; they are all this button).
  // `ring-offset-2` lifts the ring clear of the fill so it reads on `primary`
  // and `danger` too, where a flush ring would sit on top of its own colour —
  // and the offset is `transparent`, not a colour, because these buttons sit on
  // both the white card and the page grey. Tailwind's default white offset would
  // draw a 2px white halo around every button on a grey background; transparent
  // lets whatever is actually behind show through the gap.
  const base = 'inline-flex items-center justify-center gap-2 rounded-pill font-bold transition-colors active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent';
  const variants: Record<ButtonVariant, string> = {
    primary: 'bg-brand-600 hover:bg-brand-700 text-white',
    // The frames' secondary is an outline pill, not a grey fill.
    secondary: 'bg-card border border-brand-600 text-brand-600 hover:bg-brand-600/5',
    ghost: 'text-ink-500 hover:text-ink-900 hover:bg-card',
    danger: 'bg-accent-red hover:opacity-90 text-white',
  };
  const sizes: Record<ButtonSize, string> = {
    sm: 'text-xs px-3 py-2 min-h-[36px]',
    md: 'text-sm px-4 py-2.5 min-h-[44px]',
    lg: 'text-base px-5 py-3 min-h-[48px]',
  };
  return (
    <button className={cn(base, variants[variant], sizes[size], className)} {...rest}>
      {children}
    </button>
  );
}

// ── EmptyState ────────────────────────────────────────────────────────────────
// One consistent empty state — icon + title + optional description + optional
// action — replacing the bare centered gray strings scattered around.
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
  titleAs: TitleTag = 'p',
}: {
  icon?: React.ComponentType<{ className?: string }>;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
  /**
   * The element the title renders as. A `<p>` is right for the usual case — an
   * empty state INSIDE a page that already has its own heading, where an `h1`
   * would be a second one and an `h2` would claim a section that isn't there.
   *
   * Pass `"h1"` on the handful of screens where the empty state IS the whole
   * page (/pending-approval, /auth/resolve): those had no heading at all, so a
   * screen reader landed on a page with nothing to announce and no way to jump
   * to the content.
   */
  titleAs?: 'p' | 'h1' | 'h2';
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center text-center py-12 px-6', className)}>
      {Icon && (
        <div className="w-14 h-14 flex items-center justify-center mb-4 rounded-card bg-card">
          <Icon className="h-6 w-6 text-ink-400" />
        </div>
      )}
      <TitleTag className="text-base font-bold text-ink-700">{title}</TitleTag>
      {description && <p className="mt-1.5 text-sm max-w-[280px] text-ink-400">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

// ── LoadError ─────────────────────────────────────────────────────────────────
// The answer to a skeleton that would otherwise never end: a request failed or
// timed out (useLoadTimeout), so say so and offer one retry button.
export function LoadError({
  onRetry,
  title,
  description,
  className,
}: {
  onRetry: () => void;
  title?: string;
  description?: string;
  className?: string;
}) {
  const t = useTranslations('loadError');
  return (
    <div role="alert">
      <EmptyState
        title={title ?? t('title')}
        description={description ?? t('description')}
        className={className}
        action={<Button onClick={onRetry}>{t('retry')}</Button>}
      />
    </div>
  );
}

// Part of the screen's data could not be read: the rest is shown, and nothing missing is shown as 0.
// `text` when the screen can name the part.
export function PartialNote({ onRetry, text }: { onRetry: () => void; text?: string }) {
  const t = useTranslations('loadError');
  return (
    <div role="status" className="mb-2.5 flex items-center gap-3 rounded-card bg-card px-3.5 py-2">
      <p className="flex-1 text-[13px] font-semibold text-ink-700">{text ?? t('partial')}</p>
      <button type="button" onClick={onRetry} className="min-h-[44px] shrink-0 text-[13px] font-bold text-brand-600">{t('retry')}</button>
    </div>
  );
}

/**
 * A change that was not saved, said beside the control that was pressed. `action` for a delete or a send, where "save" is
 * the wrong word; `text` when the screen has words of its own. Draw it only after a failure.
 */
export function SaveFailed({ action, text, className }: { action?: boolean; text?: React.ReactNode; className?: string }) {
  const t = useTranslations(action ? 'notificationRouting' : 'manageMembersSheets');
  return (
    <span role="alert" dir="auto" className={cn('block text-13 font-bold text-accent-red-ink', className)}>
      {text || t(action ? 'actionFailed' : 'saveFailed')}
    </span>
  );
}

// ── Skeleton ──────────────────────────────────────────────────────────────────
// aria-busy: a screen of skeletons is loading, not empty — the blank-screen probe
// (ClientEventReporter) reads it that way and looks again at 10 s instead of filing it.
export function Skeleton({ className }: { className?: string }) {
  return <div aria-busy="true" className={cn('animate-pulse rounded-lg bg-ink-300/50', className)} />;
}

// A card-shaped skeleton for list/stat loading.
export function SkeletonCard({ className }: { className?: string }) {
  return (
    <Card variant="muted" className={cn('space-y-3', className)}>
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-3 w-1/2" />
    </Card>
  );
}

// One list-row skeleton: avatar/glyph tile + two text lines (matches the app's
// roster / feedback / inbox / volume rows). RTL-agnostic.
export function SkeletonRow({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center gap-3 p-3.5 rounded-card bg-card', className)}>
      <Skeleton className="h-9 w-9 rounded-full shrink-0" />
      <div className="flex-1 space-y-2">
        <Skeleton className="h-3.5 w-1/2" />
        <Skeleton className="h-3 w-1/3" />
      </div>
    </div>
  );
}

// A stack of row skeletons for list screens. Count defaults to 4.
export function SkeletonList({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <div className={cn('space-y-2.5', className)}>
      {Array.from({ length: count }, (_, i) => <SkeletonRow key={i} />)}
    </div>
  );
}

// ── Switch ────────────────────────────────────────────────────────────────────
// iOS-style toggle — was hand-copied identically (bar + sliding thumb) across
// NotificationPrefs/ReminderConfig/MaintenanceToggle at one size/color and
// BadgeManager/StoreManager/ChallengeManager/AcademySettings at another;
// promoted here so neither variant gets re-copied again.
export function Switch({
  checked,
  onChange,
  disabled,
  loading,
  size = 'md',
  activeColor = 'bg-brand-600',
  ariaLabel,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Shows a spinner in place of the thumb while an async save is in flight. */
  loading?: boolean;
  /** 'sm' matches the old BadgeManager/StoreManager/ChallengeManager/AcademySettings size; 'md' matches NotificationPrefs/ReminderConfig/MaintenanceToggle. */
  size?: 'sm' | 'md';
  /** Track color when checked — most callers use the default; NotificationPrefs/MaintenanceToggle used green instead. */
  activeColor?: string;
  ariaLabel?: string;
  className?: string;
}) {
  const track = size === 'sm' ? 'w-11 h-6' : 'w-12 h-7';
  const thumb = size === 'sm' ? 'top-0.5 h-5 w-5' : 'top-1 h-5 w-5';
  // Rest position (unchecked) is a fixed inset — sliding "on" is a transform
  // on top of that, not a second inset value. Both sizes happen to have the
  // same 20px on/off delta (sm: 2px→22px, md: 4px→24px), so one translate-x
  // covers both. transform is GPU-composited and direction-explicit; the
  // previous version animated the logical `start` inset (effectively
  // left/right under RTL) via `transition-all`, which is layout-triggering
  // and — combined with RTL logical properties, a newer/less battle-tested
  // Safari feature — is a plausible source of the "flips then snaps back"
  // glitches reported on real iOS despite zero corresponding network
  // activity (i.e. a paint glitch, not a data bug).
  const restPos = size === 'sm' ? 'start-0.5' : 'start-1';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative rounded-full transition-colors shrink-0 disabled:opacity-50 transform-gpu',
        // The track is 44 or 48 wide but only 24 or 28 TALL, so the thing every
        // settings screen is made of has been a 24px-high tap target. A vertical
        // pseudo-element halo takes it to 44 without changing a single pixel of the
        // design. 10px and not more on purpose: switches live in 52px InsetRows,
        // which leaves 14px of clearance, and a halo bigger than that would let one
        // row's switch steal the tap meant for the row below — that exact overlap
        // is how an earlier "just make the halo bigger" fix made things worse.
        'after:absolute after:-inset-y-[10px] after:inset-x-0 after:content-[""]',
        track,
        checked ? activeColor : 'bg-ink-300',
        className,
      )}
    >
      {loading
        ? <Loader2 className="w-4 h-4 animate-spin text-white absolute inset-0 m-auto" />
        : <span
            className={cn(
              'absolute rounded-full bg-white transition-transform transform-gpu',
              thumb,
              restPos,
              checked && 'translate-x-5 rtl:-translate-x-5',
            )}
          />}
    </button>
  );
}

// ── ConfirmSheet ──────────────────────────────────────────────────────────────
// Native destructive-confirmation pattern: one full-width verb row (red when
// `danger`) + a plain Cancel row below it, in a bottom sheet — replacing every
// `window.confirm()` in the app (no native iOS equivalent of a browser confirm
// dialog exists, and it can't be styled/localized/RTL-fixed).
export function ConfirmSheet({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  danger = true,
  onConfirm,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  /** A field that belongs to the question, above the buttons. */
  children?: React.ReactNode;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={title}>
      {description && <p className="text-sm text-center px-2 pb-4 text-ink-400">{description}</p>}
      {children}
      <div className="space-y-2">
        <button
          onClick={() => { onOpenChange(false); onConfirm(); }}
          className={cn(
            'w-full min-h-[48px] rounded-pill font-bold text-base text-white transition-colors active:scale-[0.98]',
            danger ? 'bg-accent-red hover:opacity-90' : 'bg-brand-600 hover:bg-brand-700',
          )}
        >
          {confirmLabel}
        </button>
        <button
          onClick={() => onOpenChange(false)}
          className={cn(
            'w-full min-h-[48px] rounded-pill bg-page text-ink-700 font-semibold text-base transition-colors hover:bg-page/70 active:scale-[0.98]',
          )}
        >
          {cancelLabel}
        </button>
      </div>
    </Sheet>
  );
}

// ── BigStat ──────────────────────────────────────────────────────────────────
// The hero-number pattern already hand-copied across StatTiles/MomentumCard
// (text-3xl font-black tabular-nums) — promoted here so every future stat
// surface (Statistics screen, leaderboards, analytics) inherits one look.
export function BigStat({
  value,
  label,
  className,
  valueClassName,
  labelClassName,
}: {
  value: React.ReactNode;
  label: string;
  className?: string;
  valueClassName?: string;
  labelClassName?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center text-center', className)}>
      <span className={cn('text-3xl font-black tabular-nums leading-none text-brand-600', valueClassName)}>{value}</span>
      <span className={cn('mt-1.5 text-xs font-medium text-ink-400', labelClassName)}>{label}</span>
    </div>
  );
}

// ── SegmentedControl ──────────────────────────────────────────────────────────
// iOS-style segmented control: a track with equal segments and a highlighted
// selected pill. Replaces the ad-hoc `flex bg-… rounded-xl p-1` toggles.
// RTL-safe (uses flex order, no absolute thumb math). Generic over the value.
//
// ⚠️ `min-w-0` on the segments is load-bearing, not tidying. A flex item defaults
// to min-width:auto, so `flex-1` alone can grow a segment but can never shrink it
// below its text — five segments of long labels made the whole track wider than
// the phone and pushed the screen sideways (the feedback inbox's category filter
// did exactly that). With min-w-0 + truncate the track always fits and a label
// that can't is clipped instead.
//
// ⚠️ Do not pass `w-fit` from a caller. The segments are `flex-1 basis-0`, so the
// track has almost no fit-content width of its own and `w-fit` collapses it —
// then min-w-0 + truncate does its job and clips every label. Measured on the
// team-volume range ("12 שבועות": 63px of the 66 it needs) and on the groups
// leaderboard toggle ("לפי קבוצה": 45 of 63). Width comes from the parent:
// `w-full` on a phone, and `sm:w-fit` only if the control is alone on its line.
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  className,
}: {
  // `null` means "nothing selected yet" — distinct from defaulting to one of
  // the real options, which would make that option look pre-selected while
  // tapping it does nothing (its onClick short-circuits on already-active).
  value: T | null;
  onChange: (v: T) => void;
  options: Array<{
    value: T;
    label: string;
    icon?: React.ComponentType<{ className?: string }>;
    activeBg?: string;
    /**
     * Show the icon only, and use `label` as the accessible name. For a control
     * with too many segments to label on a phone — an icon nobody can read the
     * name of still beats a track that runs off the screen.
     */
    iconOnly?: boolean;
    /**
     * A SHORT string shown beside the icon in `iconOnly` mode — a count, not a
     * label. The five-segment category filter on the feedback inbox needs both
     * halves of its labels: the icon says which pile, and the number says whether
     * the pile is worth opening ("⚠️ כאב (0)" is the answer a coach wants most
     * often). Dropping to icons alone would have thrown the number away, and
     * keeping the words truncated them — measured 53px shown against 69px
     * needed at 393px. The accessible name still comes from `label`, so the full
     * Hebrew phrase including the count is what a screen reader announces.
     */
    badge?: string;
  }>;
  className?: string;
}) {
  return (
    <div className={cn('flex gap-0.5 p-1 rounded-pill bg-card', className)}>
      {options.map((opt) => {
        const Icon = opt.icon;
        const active = value !== null && opt.value === value;
        return (
          <button
            key={opt.value}
            onClick={() => { if (!active) { try { navigator.vibrate?.(6); } catch { /* no-op */ } onChange(opt.value); } }}
            aria-label={opt.iconOnly ? opt.label : undefined}
            title={opt.iconOnly ? opt.label : undefined}
            aria-pressed={active}
            className={cn(
              // 44 and not 40. The audit measured these segments at 43×38 — under Apple's
              // floor on the 375px phone and on the 393px one — and it took until a
              // segmented control appeared on an audited PREVIEW to find out: every one of
              // the thirty-odd other screens using this sits behind a login the audit runs
              // without, so the control has been 4px short everywhere for its whole life.
              'min-w-0 flex-1 flex items-center justify-center gap-1.5 rounded-pill px-2 py-2 text-sm font-bold transition-colors min-h-[44px]',
              active
                ? cn(opt.activeBg || 'bg-brand-600', 'text-white shadow-sm')
                : 'text-ink-400 hover:text-ink-700',
            )}
          >
            {Icon && <Icon className="h-4 w-4 shrink-0" />}
            {!opt.iconOnly && <span className="truncate">{opt.label}</span>}
            {opt.iconOnly && opt.badge && (
              // `aria-hidden` because `aria-label` above already carries the count;
              // without it the segment is announced twice, once as the phrase and
              // once as a bare number.
              <span aria-hidden className="text-xs font-bold tabular-nums">{opt.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
