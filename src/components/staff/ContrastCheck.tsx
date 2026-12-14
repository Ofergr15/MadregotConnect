'use client';

import { Check, TriangleAlert } from 'lucide-react';
import { formatRatio, type ContrastMode, type ContrastResult } from '@/lib/color/contrast';
import { cn } from '@/lib/utils';

// T-17 (owner 14.12): beside a staff colour picker, the WCAG 2.1 contrast of the colour picked —
// against the text it carries and against what it sits on — with AA pass / fail (4.5:1 normal
// text, 3:1 large text and UI). Pass and fail are said in words and an icon, never by colour
// alone. In 'block' mode the caller holds saving while a pair fails; 'warn' only says so.

export function ContrastCheck({ results, mode, tone = 'light' }: { results: ContrastResult[]; mode: ContrastMode; tone?: 'light' | 'dark' }) {
  if (!results.length) return null;
  const failing = results.some((r) => !r.pass);
  const dark = tone === 'dark';
  return (
    <section data-testid="contrast-check" aria-label="בדיקת ניגודיות" dir="rtl"
      className={cn('rounded-2xl px-3 py-2.5 text-[13px]', dark ? 'bg-white/[0.07] text-white' : 'bg-card text-ink-900')}>
      <ul className="space-y-1.5">
        {results.map((r) => (
          <li key={r.key} data-pass={r.pass} className="flex items-center gap-2">
            <span aria-hidden className="flex flex-none -space-x-1.5 rtl:space-x-reverse">
              <i className="block h-4 w-4 rounded-full ring-1 ring-black/15" style={{ background: r.bg }} />
              <i className="block h-4 w-4 rounded-full ring-1 ring-black/15" style={{ background: r.fg }} />
            </span>
            <span className="min-w-0 flex-1 truncate font-semibold">{r.label}</span>
            <bdi dir="ltr" className={cn('tabular-nums font-bold', dark ? 'text-white/80' : 'text-ink-600')}>{formatRatio(r.ratio)}</bdi>
            <span className={cn('inline-flex min-w-[78px] items-center justify-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-extrabold',
              r.pass ? 'bg-[#E6F4EA] text-[#14532d]' : 'bg-[#FDECEC] text-[#9b1c1c]')}>
              {r.pass ? <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden /> : <TriangleAlert className="h-3.5 w-3.5" aria-hidden />}
              {r.pass ? 'עובר AA' : 'לא עובר AA'}
            </span>
          </li>
        ))}
      </ul>
      {failing && (
        <p role="status" className={cn('mt-2 text-[12.5px] leading-snug', dark ? 'text-white/75' : 'text-ink-600')}>
          {mode === 'block'
            ? 'הניגודיות נמוכה מדי, ולכן אי אפשר לשמור. כדאי לבחור צבע כהה או בהיר יותר.'
            : 'הניגודיות נמוכה מדי וייתכן שיהיה קשה לקרוא. אפשר לשמור בכל זאת.'}
        </p>
      )}
      <p className={cn('mt-1.5 text-[11.5px]', dark ? 'text-white/50' : 'text-ink-400')}>סף AA: ‏4.5:1 לטקסט רגיל, ‏3:1 לטקסט גדול ולרכיבים</p>
    </section>
  );
}
