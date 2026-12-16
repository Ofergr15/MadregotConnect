/**
 * Server-driven home for the Patrick console. The worker ships `layout` inside the
 * queue snapshot (from design/patrick/layout.json); the page renders it from a FIXED
 * set of safe card types. Nothing here evaluates code or HTML: a key is a dot path
 * into the snapshot payload, and text is rendered as escaped React text.
 * A new card TYPE still needs code + deploy.
 */
export const CARD_TYPES = ['stats', 'list', 'progress-bars', 'trend', 'text'] as const;
export type CardType = (typeof CARD_TYPES)[number];
export interface LayoutCard { type: CardType; title: string; key: string }

const SAFE_KEY = /^[A-Za-z0-9_]{1,40}(\.[A-Za-z0-9_]{1,40}){0,4}$/;
const BLOCKED = new Set(['__proto__', 'prototype', 'constructor']);

export function readLayout(v: unknown): LayoutCard[] | null {
  if (!Array.isArray(v)) return null;
  const out: LayoutCard[] = [];
  for (const c of v.slice(0, 30)) {
    if (!c || typeof c !== 'object') continue;
    const { type, title, key } = c as Record<string, unknown>;
    if (typeof type !== 'string' || !(CARD_TYPES as readonly string[]).includes(type)) continue;
    if (typeof key !== 'string' || !SAFE_KEY.test(key) || key.split('.').some((p) => BLOCKED.has(p))) continue;
    out.push({ type: type as CardType, title: typeof title === 'string' ? title.slice(0, 80) : '', key });
  }
  return out;
}

/** Own-property dot-path read; undefined when any step is missing. */
export function pick(obj: unknown, key: string): unknown {
  let cur: unknown = obj;
  for (const p of key.split('.')) {
    if (BLOCKED.has(p) || cur == null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, p)) return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

export interface Bar { key?: string; title?: string; done?: number; inProgress?: number; left?: number }
export const barTotal = (b: Bar) => (b.done ?? 0) + (b.inProgress ?? 0) + (b.left ?? 0);
