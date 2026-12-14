import axe from 'axe-core';

/**
 * Task 262 — accessibility checks for a rendered page in happy-dom: axe-core's rules
 * (minus the ones that need real layout: colour contrast, target size, scrollable
 * regions) and a keyboard pass — every control is reachable and named, nothing clickable
 * hides in a div, no positive tabindex. Playwright's axe run (tests/a11y) covers contrast
 * on a real build; this one runs in every `npm test`.
 */
const LAYOUT_RULES = ['color-contrast', 'color-contrast-enhanced', 'target-size', 'scrollable-region-focusable', 'link-in-text-block'];

export interface A11yIssue { rule: string; impact: string | null | undefined; target: string; summary: string }

export async function axeIssues(root: Element): Promise<A11yIssue[]> {
  const res = await axe.run(root, {
    rules: Object.fromEntries(LAYOUT_RULES.map((r) => [r, { enabled: false }])),
    // A fragment, not a whole document: the page-level rules belong to the app shell.
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
    resultTypes: ['violations'],
  });
  const pageLevel = new Set(['landmark-one-main', 'page-has-heading-one', 'region', 'html-has-lang', 'document-title', 'bypass', 'landmark-complementary-is-top-level']);
  return res.violations.filter((v) => !pageLevel.has(v.id)).flatMap((v) => v.nodes.map((n) => ({
    rule: v.id, impact: v.impact, target: n.target.join(' '), summary: n.failureSummary?.split('\n')[1]?.trim() ?? v.help,
  })));
}

/** Keyboard + naming problems axe does not flag in a static DOM. */
export function keyboardIssues(root: Element): string[] {
  const out: string[] = [];
  root.querySelectorAll('[tabindex]').forEach((el) => {
    if (Number(el.getAttribute('tabindex')) > 0) out.push(`positive tabindex on <${el.tagName.toLowerCase()}>`);
  });
  // React keeps handlers on the element's props object, not as attributes.
  root.querySelectorAll('div, span, li, i, b, p, section, img, svg').forEach((el) => {
    // A tap/swipe surface whose every action also has a button (e.g. the photo viewer's stage).
    if (el.hasAttribute('data-pointer-only')) return;
    const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
    const props = key ? (el as unknown as Record<string, { onClick?: unknown; role?: string; tabIndex?: number }>)[key] : null;
    if (props?.onClick && !props.role) out.push(`click handler on a <${el.tagName.toLowerCase()}> without a role (not keyboard-reachable)`);
    else if (props?.onClick && props.tabIndex == null) out.push(`click handler on a <${el.tagName.toLowerCase()} role=${props.role}> without tabIndex`);
  });
  // aria-label is ignored on a plain span/div (ARIA: prohibited on the generic role) — the
  // screen reader reads the bare text instead. Use visually-hidden text or a real role.
  root.querySelectorAll('span[aria-label], div[aria-label], b[aria-label], small[aria-label], p[aria-label]').forEach((el) => {
    if (!el.getAttribute('role')) out.push(`aria-label on a <${el.tagName.toLowerCase()}> without a role ("${el.getAttribute('aria-label')!.slice(0, 30)}")`);
  });
  root.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="switch"], [role="tab"]').forEach((el) => {
    const name = (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.textContent || el.getAttribute('title') || '').trim();
    const labelled = el.id && root.querySelector(`label[for="${el.id}"]`);
    const wrapped = el.closest('label');
    if (!name && !labelled && !wrapped && (el as HTMLInputElement).type !== 'hidden') out.push(`unnamed <${el.tagName.toLowerCase()}${el.getAttribute('role') ? ` role=${el.getAttribute('role')}` : ''}>`);
    if (el.tagName === 'BUTTON' && !el.getAttribute('type')) out.push(`<button> without type ("${name.slice(0, 30)}")`);
  });
  return out;
}
