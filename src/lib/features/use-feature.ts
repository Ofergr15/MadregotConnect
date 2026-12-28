'use client';

// Client-side read of GET /api/features/me for the WEB app. One request per page
// load, shared by every caller (module-level promise). An answer that failed is
// given to whoever asked and not kept: the next one to ask tries again. Fails closed — any error,
// signed-out caller or unknown key reads as OFF — a flag is a rollout gate, so
// "couldn't tell" must look exactly like "not enabled".

import { useEffect, useState } from 'react';
import { apiHeaders } from '@/lib/api';
import type { FeatureKey } from '@/lib/features/flags';

let pending: Promise<Record<string, boolean>> | null = null;
/** The same answer once it is in, so a screen opened later has it at its first drawing. */
let answered: Record<string, boolean> | null = null;

export function loadFeatures(): Promise<Record<string, boolean>> {
  if (!pending) {
    let kept = false;
    const mine = (async () => {
      try {
        const res = await fetch('/api/features/me', { headers: await apiHeaders(), cache: 'no-store' });
        // 503 = the switches were not read: its body has the fallback, with what is on by default still on.
        if (!res.ok && res.status !== 503) return {};
        const body = (await res.json()) as { features?: Record<string, boolean> };
        kept = res.ok;
        return body.features ?? {};
      } catch {
        // Fail closed (see header) — nothing to report; the flag simply stays off.
        return {};
      }
    })();
    pending = mine;
    void mine.then((f) => {
      if (pending !== mine) return;
      if (kept) answered = f; else pending = null;
    });
  }
  return pending;
}

/** Test hook: forget the cached response. */
export function resetFeatureCache(): void {
  pending = null;
  answered = null;
}

export function useFeature(key: FeatureKey): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadFeatures().then((f) => { if (alive) setOn(f[key] === true); });
    return () => { alive = false; };
  }, [key]);
  return on;
}

/**
 * For a switch whose "off" must be an answer and not a guess: true or false only when the answer carried the key,
 * null while it is loading and when it could not be read.
 */
export function useFeatureKnown(key: FeatureKey): boolean | null {
  const [on, setOn] = useState<boolean | null>(() => answered?.[key] ?? null);
  useEffect(() => {
    let alive = true;
    void loadFeatures().then((f) => { if (alive) setOn(f[key] ?? null); });
    return () => { alive = false; };
  }, [key]);
  return on;
}

/** All of them, for a list whose rows are behind switches. {} until read. */
export function useFeatures(): Record<string, boolean> {
  const [all, setAll] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let alive = true;
    void loadFeatures().then((f) => { if (alive) setAll(f); });
    return () => { alive = false; };
  }, []);
  return all;
}

/** Same read, but `null` while it is still loading — for a page that must not flash "off" first. */
export function useFeatureState(key: FeatureKey): boolean | null {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void loadFeatures().then((f) => { if (alive) setOn(f[key] === true); });
    return () => { alive = false; };
  }, [key]);
  return on;
}
