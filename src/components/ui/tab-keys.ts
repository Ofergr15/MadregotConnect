import type { KeyboardEvent } from 'react';

/**
 * The keys of a `role="tablist"`: the arrows move along the row as it is drawn (right to left in Hebrew), Home and End go to its ends.
 * The tab that gets the focus is opened, so its click handler stays the only way in. The tabs give the row one stop for Tab:
 * `tabIndex` 0 on the open one, -1 on the others.
 */
export function onTabKeys(e: KeyboardEvent<HTMLElement>): void {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])'));
  const at = tabs.indexOf(e.target as HTMLElement);
  if (at < 0) return;
  const next = e.currentTarget.closest('[dir]')?.getAttribute('dir') === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
  const last = tabs.length - 1;
  let to: number;
  if (e.key === 'Home') to = 0;
  else if (e.key === 'End') to = last;
  else if (e.key === next) to = at === last ? 0 : at + 1;
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') to = at === 0 ? last : at - 1;
  else return;
  e.preventDefault();
  tabs[to].focus();
  if (to !== at) tabs[to].click();
}
