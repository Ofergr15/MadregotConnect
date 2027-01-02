'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { metres, type Spot } from '@/lib/shelters/nearest';

export type SpotState = 'idle' | 'locating' | 'ok' | 'denied' | 'failed';
/** Older than this, a place is where somebody was. */
const STALE_MS = 120_000;
/** A smaller move changes nothing on screen: the distance must not flicker on somebody who stands still. */
const MOVE_M = 15;

/**
 * Where the phone is, while the page is in front of the person. It stays in this component's memory: no request carries
 * it and nothing stores it. Asks by itself only if it was allowed before; otherwise `start` does, on a tap.
 */
export function useSpot(on: boolean) {
  const [state, setState] = useState<SpotState>('idle');
  const [spot, setSpot] = useState<(Spot & { accuracy: number }) | null>(null);
  const watch = useRef<number | null>(null);
  const seenAt = useRef(0);

  const stop = useCallback(() => {
    if (watch.current != null) navigator.geolocation?.clearWatch(watch.current);
    watch.current = null;
  }, []);

  const start = useCallback(() => {
    if (!navigator.geolocation) { setState('failed'); return; }
    stop();
    const fresh = Date.now() - seenAt.current <= STALE_MS;
    if (!fresh) setSpot(null);
    setState((s) => (s === 'ok' && fresh ? s : 'locating'));
    watch.current = navigator.geolocation.watchPosition(
      ({ coords }) => {
        seenAt.current = Date.now();
        const next = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy };
        setSpot((was) => (was && metres(was, next) < MOVE_M && was.accuracy <= next.accuracy * 1.5 ? was : next));
        setState('ok');
      },
      (err) => {
        if (err.code === 1) { stop(); setSpot(null); setState('denied'); return; }
        // A lost fix keeps the last place while it is fresh.
        if (Date.now() - seenAt.current > STALE_MS) { stop(); setSpot(null); setState('failed'); }
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 },
    );
  }, [stop]);

  useEffect(() => {
    if (!on) return;
    let gone = false;
    void navigator.permissions?.query({ name: 'geolocation' })
      .then((p) => { if (!gone && p.state === 'granted') start(); })
      .catch(() => { /* Older Safari: the tap asks. */ });
    let wasOn = false;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') { wasOn = watch.current != null; stop(); return; }
      if (!wasOn) return;
      if (Date.now() - seenAt.current > STALE_MS) { setSpot(null); setState('locating'); }
      start();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => { gone = true; document.removeEventListener('visibilitychange', onVisibility); stop(); };
  }, [on, start, stop]);

  return { state, spot, start };
}
