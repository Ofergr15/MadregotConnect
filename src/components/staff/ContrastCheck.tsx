'use client';

import { Check, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { formatRatio, type ContrastMode, type ContrastResult } from '@/lib/color/contrast';
import { cn } from '@/lib/utils';

// T-17 (owner 14.12): beside a staff colour picker, the WCAG 2.1 contrast of the colour picked —
// against the text it carries and against what it sits on — with AA pass / fail (4.5:1 normal
// text, 3:1 large text and UI). Pass and fail are said in words and an icon, never by colour
// alone. All passing it is one line; a fail opens the rows with each one's bar and what to pick
// instead. In 'block' mode the caller holds saving while a pair fails; 'warn' only says so.
// The status line is always mounted (a live region that appears with its text is often not
// read), and its id is what the held button points at (aria-describedby).

export const CONTRAST_STATUS_ID = 'contrast-check-status';

export function ContrastCheck({ results, mode, tone = 'light' }: { results: ContrastResult[]; mode: ContrastMode; tone?: 'light' | 'dark' }) {
  const t = useTranslations('contrastCheck');
  if (!results.length) return null;
  const failing = results.filter((r) => !r.pass);
  const dark = tone === 'dark';
  const label = (r: ContrastResult) => (t.has(`pair_${r.key}`) ? t(`pair_${r.key}`) : r.label);
  const pill = (pass: boolean) => (
    <span className={cn('inline-flex min-w-[78px] flex-none items-center justify-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-extrabold',
      pass ? (dark ? 'bg-emerald-400/15 text-emerald-300' : 'bg-[#E6F4EA] text-[#14532d]') : (dark ? 'bg-red-400/15 text-red-200' : 'bg-[#FDECEC] text-[#9b1c1c]'))}>
      {pass ? <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden /> : <TriangleAlert className="h-3.5 w-3.5" aria-hidden />}
      {pass ? t('pass') : t('fail')}
    </span>
  );
  const fixes = [...new Set(failing.map((r) => (t.has(`fix_${r.key}`) ? t(`fix_${r.key}`) : t('fix_other'))))].join(' ');
  return (
    <section data-testid="contrast-check" aria-label={t('title')} dir="rtl"
      className={cn('rounded-2xl px-3 py-2 text-[13px]', dark ? 'bg-white/[0.07] text-white' : 'bg-card text-ink-900')}>
      {!failing.length ? (
        <p data-pass="true" className="flex items-center gap-2" aria-label={t('row', { label: t('allPass'), ratio: formatRatio(Math.min(...results.map((r) => r.ratio))), verdict: t('pass') })}>
          <span className="min-w-0 flex-1 truncate font-semibold">{t('allPass')}</span>
          <bdi dir="ltr" className={cn('tabular-nums font-bold', dark ? 'text-white/80' : 'text-ink-600')}>{formatRatio(Math.min(...results.map((r) => r.ratio)))}</bdi>
          {pill(true)}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {results.map((r) => (
            <li key={r.key} data-pass={r.pass} className="flex items-center gap-2"
              aria-label={t('row', { label: label(r), ratio: formatRatio(r.ratio), verdict: r.pass ? t('pass') : t('fail') })}>
              <span aria-hidden className="flex flex-none -space-x-1.5 rtl:space-x-reverse">
                <i className={cn('block h-4 w-4 rounded-full ring-1', dark ? 'ring-white/30' : 'ring-black/15')} style={{ background: r.bg }} />
                <i className={cn('block h-4 w-4 rounded-full ring-1', dark ? 'ring-white/30' : 'ring-black/15')} style={{ background: r.fg }} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{label(r)}</span>
                {!r.pass && <small className={cn('block text-[11.5px]', dark ? 'text-white/55' : 'text-ink-400')}>{t('needs', { min: r.min, use: t(`use_${r.use}`) })}</small>}
              </span>
              <bdi dir="ltr" className={cn('tabular-nums font-bold', dark ? 'text-white/80' : 'text-ink-600')}>{formatRatio(r.ratio)}</bdi>
              {pill(r.pass)}
            </li>
          ))}
        </ul>
      )}
      <p id={CONTRAST_STATUS_ID} role="status" className={cn('text-[12.5px] leading-snug', failing.length && 'mt-1.5', dark ? 'text-white/75' : 'text-ink-600')}>
        {failing.length ? `${mode === 'block' ? t('blocked') : t('warned')} ${fixes}` : ''}
      </p>
    </section>
  );
}
