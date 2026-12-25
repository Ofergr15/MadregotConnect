'use client';

import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SizedImg } from '@/components/SizedImg';

// iOS Settings-style inset-grouped list (Phase 6 / panel 18). A rounded grouped
// section with hairline dividers, colored glyph tiles, optional chevron/value/
// toggle, and an optional uppercase section header. RTL-safe: the chevron points
// inline-end (ChevronLeft, which visually points to the row's trailing edge in
// RTL). Purely presentational — logic stays in the caller.
//
// It used to carry a dark/light `variant` (plus an InsetTheme context to set it
// once per screen) while the app ran two palettes side by side. Every screen is
// on the designer's light system now, so there's one look: a white 25px card on
// the page grey, page-grey hairlines, ink text.

export function InsetSection({ header, children, className, listClassName }: { header?: string; children: React.ReactNode; className?: string; listClassName?: string }) {
  return (
    <div className={cn('mb-5', className)}>
      {header && (
        <p className="px-4 mb-1.5 text-2xs font-bold uppercase tracking-wider text-ink-400">{header}</p>
      )}
      <div className={cn('overflow-hidden rounded-card bg-card divide-y divide-page', listClassName)}>
        {children}
      </div>
    </div>
  );
}

interface RowProps {
  icon?: React.ComponentType<{ className?: string }>;
  iconBg?: string;      // tailwind bg for the glyph tile, e.g. 'bg-brand-600'
  avatarUrl?: string;   // a person's photo instead of an icon tile (e.g. who liked/followed/replied) — takes precedence over icon when set
  label: string;
  /** A small word beside the label ("new"). */
  tag?: string;
  sublabel?: string;
  /**
   * Let the sublabel wrap to two lines instead of truncating at one.
   *
   * Default off, because in Settings the sublabel is a short caption under a
   * label and one line is the whole point of the row. Opt in when the sublabel
   * is the CONTENT and not a caption — the notification inbox is the case that
   * asked for it: a coach's reply ("קראתי את מה שכתבת על הכאב בשוק…") needed
   * 650px and got 185px on a 393px phone, so the athlete saw a quarter of the
   * message and had to open the thread to learn what it said. Two lines and not
   * unbounded, so a long body still can't push the next rows off the screen.
   */
  sublabelClamp?: boolean;
  /**
   * Same opt-in for the label. Separate prop because the two are different
   * decisions: the inbox wants both (a notification's title is the sentence you
   * read — "🏆 נפתחה ההרשמה למרתון תל אביב 2027" needed 266px and got 180px, so
   * the row said a marathon opened and hid which one), while a caller with a long
   * body under a short label wants only the sublabel to wrap.
   */
  labelClamp?: boolean;
  /**
   * A line of chips under the sublabel (status, tier, what's missing). They used
   * to go in `trailing`, where three of them left a perk's title 58px on a 375
   * phone; under the text they cost a line of height instead of the title.
   */
  meta?: React.ReactNode;
  value?: string;       // trailing muted value (e.g. "08:00")
  valueMuted?: boolean; // dims + italicizes `value` — an unset-field placeholder (e.g. "Not set") rather than real data
  valueSuccess?: boolean; // shows `value` in green — a field the user has actually filled in
  href?: string;        // renders as a Link with a chevron
  onClick?: () => void; // renders as a button with a chevron
  trailing?: React.ReactNode; // custom trailing (e.g. a toggle) — suppresses chevron
  danger?: boolean;
  /** DOM id on the row — a deep link (`?focus=`) scrolls to it. */
  id?: string;
}

// One row. If href/onClick given → navigable (chevron). If `trailing` given
// (e.g. a toggle) → no chevron. Otherwise a static info row.
export function InsetRow({ id, icon: Icon, iconBg = 'bg-brand-600', avatarUrl, label, tag, sublabel, sublabelClamp, labelClamp, meta, value, valueMuted, valueSuccess, href, onClick, trailing, danger }: RowProps) {
  const press = 'active:bg-page/60';
  const interactive = !!href || !!onClick;
  const inner = (
    <div className="flex items-center gap-3 px-4 py-3 min-h-[52px]">
      {avatarUrl ? (
        <SizedImg src={avatarUrl} px={28} alt="" className="shrink-0 w-7 h-7 rounded-full object-cover" />
      ) : Icon && (
        <span className={cn('shrink-0 w-7 h-7 rounded-md flex items-center justify-center', iconBg)}>
          <Icon className="h-4 w-4 text-white" />
        </span>
      )}
      <span className="flex-1 min-w-0">
        <span
          className={cn(
            'block text-[15px] font-medium',
            labelClamp ? 'line-clamp-2 leading-snug' : 'truncate',
            danger ? 'text-accent-red' : 'text-ink-700',
          )}
          dir="auto"
        >
          {label}{tag && <mark className="ms-1.5 rounded-full bg-[#EEF0FF] px-2 py-px text-[11px] font-normal text-[#1D2A99]">{tag}</mark>}
        </span>
        {sublabel && (
          <span
            className={cn('block text-xs text-ink-400', sublabelClamp ? 'line-clamp-2 leading-snug' : 'truncate')}
            dir="auto"
          >
            {sublabel}
          </span>
        )}
        {meta && <span className="mt-1 flex flex-wrap items-center gap-1.5">{meta}</span>}
      </span>
      {/* dir="auto" so a value made only of digits and punctuation isn't
          bidi-reordered by the RTL page around it. A date range ("06.09 –
          12.09") has no strongly-directional character at all, so the two number
          runs and the dash between them were being laid out right-to-left —
          rendering this week as "12.09 – 06.09". Hebrew values still resolve to
          RTL, since dir="auto" reads the first strong character. */}
      {value && (
        <span dir="auto" className={cn(
          'text-[15px] shrink-0 tabular-nums',
          // A muted value ("not set yet") is carried by the italic alone. It used
          // to also be a lighter grey, but that grey is a border value at 1.92:1
          // and this is real text the athlete has to read to know a field is empty.
          // `text-accent-900`, not `600`. This is the last site of the green-text
          // fix the palette records: #16a34a scores 3.30:1 against a near-white
          // card, so every "you filled this in" value in the app — the shoe
          // mileage, the six PersonalInfo fields, the setup checklist's ticks, the
          // admin flags, the chosen language — failed AA at 15px. See the accent
          // ramp in tailwind.config.ts: 900 is the value chosen for exactly this,
          // and it still reads as the success colour.
          valueMuted ? 'italic text-ink-400' : valueSuccess ? 'font-medium text-accent-900' : 'text-ink-400',
        )}>{value}</span>
      )}
      {trailing ? trailing : interactive && <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />}
    </div>
  );

  if (href) return <Link id={id} href={href} onClick={onClick} className={cn('block transition-colors', press)}>{inner}</Link>;
  if (onClick) {
    // A real <button> here is invalid HTML whenever `trailing` also contains
    // its own interactive control (e.g. a KudosButton/RSVP toggle) — buttons
    // can't nest, and React logs a hydration-mismatch error for it. A div with
    // button semantics gets the same click/keyboard affordance without that
    // restriction; stopPropagation on the nested control (already used by
    // every trailing action) keeps its own click from re-triggering this one.
    return (
      <div
        id={id}
        role="button"
        tabIndex={0}
        onClick={onClick}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } }}
        className={cn('w-full text-start transition-colors cursor-pointer', press)}
      >
        {inner}
      </div>
    );
  }
  return id ? <div id={id}>{inner}</div> : inner;
}
