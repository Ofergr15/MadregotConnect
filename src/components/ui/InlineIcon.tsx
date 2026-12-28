import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** An icon inside a line of text, as tall as its letters. With no `label` the words beside it already say it, and it is not read out. */
export function InlineIcon({ icon: Icon, label, className }: { icon: LucideIcon; label?: string; className?: string }) {
  return (
    <Icon className={cn('inline-block h-[1.1em] w-[1.1em] shrink-0 align-[-0.15em]', className)} strokeWidth={2.4}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} />
  );
}
