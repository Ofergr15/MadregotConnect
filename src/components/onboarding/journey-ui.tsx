'use client';

import type { ReactNode } from 'react';
import Image from 'next/image';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

// ═════════════════════════════════════════════════════════════════════════════
// THE JOINING JOURNEY'S ONE LOOK: every screen between the sign-up and the first
// in-app welcome (/join, /welcome, the install guide, /pending-approval) is drawn
// with these pieces. Since 1.1.2027 it is the look of the site's two doors, sign-up
// and sign-in (components/join/door): the stairs photo, the 31.12 club logo, a
// warm-grey page, ink as the one primary button, green for done, amber for now.
// It replaced the "sunset" header and the white badge.
//
// Phone: the screen is the page, the primary action sits in a bottom bar.
// Computer (md+): the same content as one centred card.
// ═════════════════════════════════════════════════════════════════════════════

export const JOURNEY = {
  page: '#F6F5F1',
  dusk: '#1D1E26',
  sun: '#15803D',
  eyebrow: '#55555B',
  headerSub: '#55555B',
  tag: '#3A3B44',
  tagBg: '#ECEAE3',
  muted: '#6B6B70',
  line: '#DAD8D1',
  body: '#3A3B44',
  soft: '#55555B',
  ink: '#1D1E26',
  well: '#F6F5F1',
  red: '#B42318',
} as const;

/** The header: the stairs photo, and under it the club logo and the words, all centred. `compact` for screens that ask
 *  something (the steps): no photo or logo, the words at the start side. */
export function JourneyHero({ eyebrow, title, subtitle, compact = false, badge, top }: {
  eyebrow?: ReactNode; title: ReactNode; subtitle?: ReactNode; compact?: boolean;
  /** Replaces the club logo, e.g. the member's initial. */
  badge?: ReactNode;
  /** A row above everything else in the header, e.g. the install guide's "back" / "not now". */
  top?: ReactNode;
}) {
  const t = useTranslations('journeyUi');
  return (
    <header className="text-ink-900">
      {!compact && (
        <div className="relative h-[calc(84px+env(safe-area-inset-top))] overflow-hidden md:h-[140px] md:rounded-t-[28px]">
          <Image src="/images/signup-stairs.jpg" alt="" fill priority sizes="(min-width: 768px) 880px, 100vw" className="object-cover object-[50%_40%]" />
        </div>
      )}
      <div className={cn('relative px-5', compact ? 'pb-2 pt-[max(16px,env(safe-area-inset-top))]' : '-mt-6 rounded-t-[28px] bg-[#F6F5F1] pb-1 text-center pt-[26px] md:bg-white md:px-7')}>
        {top}
        {!compact && (badge ?? <Image src="/images/madregot-club-logo.png" alt={t('logoAlt')} width={168} height={44} className="mx-auto h-11 w-auto" />)}
        {eyebrow && <p className={cn('text-[15px] font-semibold', compact ? '' : 'mt-4')} style={{ color: JOURNEY.eyebrow }}>{eyebrow}</p>}
        <h1 className={cn('font-bold leading-[1.15] tracking-tight', compact ? 'text-[24px]' : cn('text-[30px]', eyebrow ? 'mt-1' : 'mt-4'))}>{title}</h1>
        {subtitle && <p className="mt-1.5 text-[16px] leading-snug" style={{ color: JOURNEY.headerSub }}>{subtitle}</p>}
      </div>
    </header>
  );
}

const STEPS = ['register', 'approval', 'install', 'signIn'] as const;
const STEP_LABEL = { register: 'stepRegister', approval: 'stepApproval', install: 'stepInstall', signIn: 'stepSignIn' } as const;

/**
 * The one progress tracker of the journey. `done` counts on the 4-step scale
 * (2 = registered + approved). `computer`: there is nothing to install on a
 * computer, so that step is not drawn (and the count shifts past it).
 * `installSkipped`: a phone signing in from a browser tab. The step stays (the
 * tracker keeps one shape on a phone) but is drawn neutral, never ticked.
 */
export function JourneyTracker({ done, computer = false, installSkipped = false, labels }: {
  done: number; computer?: boolean; installSkipped?: boolean;
  /** Another journey's steps (the academy's: form → intro call → coach call → start). */
  labels?: readonly string[];
}) {
  const t = useTranslations('journeyUi');
  // `id` is the default journey's step (null for another journey's labels), so
  // "is this the install step" never depends on the display language.
  const steps: { id: (typeof STEPS)[number] | null; label: string }[] = labels
    ? labels.map((label) => ({ id: null, label }))
    : (computer ? STEPS.filter((s) => s !== 'install') : [...STEPS]).map((id) => ({ id, label: t(STEP_LABEL[id]) }));
  const at = !labels && computer && done > 2 ? done - 1 : done;
  return (
    <ol className="flex gap-1" aria-label={t('stepOf', { current: Math.min(at + 1, steps.length), total: steps.length })}>
      {steps.map(({ id, label }, i) => {
        const skipped = installSkipped && id === 'install' && i < at;
        const isDone = i < at && !skipped, isAt = i === at;
        return (
          <li key={label} aria-current={isAt ? 'step' : undefined} className="min-w-0 flex-1 text-center">
            <span aria-hidden className="block h-1.5 rounded-[3px]" style={{ background: isDone ? JOURNEY.ink : isAt ? '#D9A400' : '#E2DFD6' }} />
            <span className={cn('mt-1.5 flex items-center justify-center gap-1 whitespace-nowrap text-[13px] leading-tight', isAt ? 'font-bold' : 'font-medium')} style={{ color: isAt ? JOURNEY.ink : JOURNEY.soft }}>
              {isDone && <Check className="h-3 w-3" style={{ color: JOURNEY.sun }} strokeWidth={3.5} aria-hidden />}
              {skipped && <span aria-hidden>–</span>}
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** The soft "next up" card: a small label, one bold line, one quiet line. */
export function NextCard({ label, title, children }: { label: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="rounded-[20px] px-4 py-4 text-start" style={{ background: JOURNEY.tagBg }}>
      <p className="text-[13px] font-semibold" style={{ color: JOURNEY.tag }}>{label}</p>
      <p className="mt-1 text-[18px] font-bold" style={{ color: JOURNEY.ink }}>{title}</p>
      {children && <div className="mt-1 text-[14px] leading-relaxed" style={{ color: JOURNEY.soft }}>{children}</div>}
    </div>
  );
}

/** A white card on the warm-grey page. */
export function JourneyCard({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('rounded-[20px] bg-white p-4', className)}>{children}</div>;
}

/** One row of a list inside a card: an emoji tile, a bold line, a quiet line. */
export function JourneyRow({ icon, title, sub, end }: { icon: ReactNode; title: ReactNode; sub?: ReactNode; end?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-2">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl text-lg" style={{ background: JOURNEY.tagBg }} aria-hidden>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-bold" style={{ color: JOURNEY.ink }}>{title}</span>
        {sub && <span className="block text-[13.5px] leading-snug" style={{ color: JOURNEY.soft }}>{sub}</span>}
      </span>
      {end}
    </div>
  );
}

type BtnProps = { children: ReactNode; onClick?: () => void; href?: string; disabled?: boolean; type?: 'button' | 'submit'; className?: string; testId?: string };

/** The ONE primary action of a screen. */
export function PrimaryButton({ children, onClick, href, disabled, type = 'button', className, testId }: BtnProps) {
  const cls = cn('flex min-h-[56px] w-full items-center justify-center rounded-[18px] px-5 text-[17px] font-bold text-white active:opacity-90 disabled:opacity-60', className);
  const style = { background: JOURNEY.ink };
  if (href) return <a href={href} className={cls} style={style} data-testid={testId}>{children}</a>;
  return <button type={type} onClick={onClick} disabled={disabled} className={cls} style={style} data-testid={testId}>{children}</button>;
}

/** A secondary action: full-width, 44px, quiet. `outline` for a second real choice. */
export function SecondaryButton({ children, onClick, href, disabled, type = 'button', className, outline = false }: BtnProps & { outline?: boolean }) {
  const cls = cn('flex min-h-[46px] w-full items-center justify-center rounded-[18px] px-5 text-[16px] disabled:opacity-60', outline ? 'border-[1.5px] bg-white font-bold' : 'underline underline-offset-2', className);
  const style = { color: outline ? JOURNEY.ink : JOURNEY.soft, borderColor: JOURNEY.ink };
  if (href) return <a href={href} className={cls} style={style}>{children}</a>;
  return <button type={type} onClick={onClick} disabled={disabled} className={cls} style={style}>{children}</button>;
}

/**
 * The screen. Phone: warm-grey page, hero, content, and the actions in a bottom bar
 * that stays in reach. Computer (md+): one centred card, hero on top, actions at
 * its foot — the same content, laid out for a big screen.
 */
export function JourneyScreen({ hero, children, actions, testId }: { hero: ReactNode; children?: ReactNode; actions?: ReactNode; testId?: string }) {
  return (
    <div className="min-h-[100dvh] md:flex md:items-center md:justify-center md:p-8" style={{ background: JOURNEY.page }} dir="rtl" data-testid={testId}>
      <div className="flex min-h-[100dvh] flex-col md:min-h-0 md:w-full md:max-w-[520px] md:overflow-hidden md:rounded-[28px] md:bg-white md:shadow-[0_18px_50px_rgba(0,0,0,0.08)]">
        {hero}
        <main className="flex flex-1 flex-col gap-3 px-4 pt-4 md:px-7 md:pt-6" style={{ color: JOURNEY.body }}>{children}</main>
        {actions && (
          <div className="sticky bottom-0 z-10 flex flex-col gap-1 px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3 md:static md:px-7 md:pb-7 md:![background:#fff]" style={{ background: `linear-gradient(transparent, ${JOURNEY.page} 28%)` }}>
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}
