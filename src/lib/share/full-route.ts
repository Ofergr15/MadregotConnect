'use client';

// The share card's whole GPS track. The feed ships a 300-point route for the
// thumbnail; a 1080 px card drawn from it shows every 80 m as a corner, so the
// sheet asks for the stored track once it opens and redraws when it lands. Until
// then (and if it fails) the card draws what the feed gave it, the old way.
//
// With the switch `route_area_cut` on, the answer is the picture's own line, cut on the
// server by the runner's areas (`routeCut`, lib/share/picture-route.ts), and the card is
// drawn from nothing else: the sheet waits for it, and without it the card has no line.
// A switch that was not read is not "off": the sheet waits then too, and the answer decides.

import { useEffect, useState } from 'react';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { useFeatureKnown } from '@/lib/features/use-feature';
import { withoutLine } from '@/lib/share/mask';
import type { FeedItem } from '@/lib/feed/project';

type Line = Array<{ lat: number; lng: number }>;
/** How long a sheet waits for the line; then the card goes without one. */
const WAIT_MS = 10_000;
/** `preview`: the answer's other line, when it was cut. No line in either = none in the picture. */
type Asked = { id: string; route: Line | null; cut?: { preview: Line | null }; failed?: boolean };

/** The run with its picture's line; undefined = wait for it. */
export function useFullRoute(item: FeedItem | null): FeedItem | null | undefined {
  const areaCut = useFeatureKnown('route_area_cut');
  const [full, setFull] = useState<Asked | null>(null);
  const id = item?.id ?? null;
  // Everyone since 2.41.104 (tried by the super user in 2.41.103). No track, no new style (FULL_TRACKS in share-image).
  const wants = !!item?.activity?.routePreview?.length && !item.activity.routeFull;

  useEffect(() => {
    if (!id || !wants) return;
    let live = true;
    const failed = () => { if (live) setFull((was) => (was?.id === id && !was.failed ? was : { id, route: null, failed: true })); };
    const late = setTimeout(failed, WAIT_MS);
    (async () => {
      const res = await fetch(`/api/feed/items/${id}?route=full`, { headers: await bearerHeaders(false) });
      if (!res.ok) { failed(); return; }
      const act = (await res.json())?.item?.activity;
      if (!live) return;
      const route = Array.isArray(act?.routeFull) && act.routeFull.length > 1 ? act.routeFull : null;
      setFull({ id, route, ...(act?.routeCut ? { cut: { preview: act.routePreview ?? null } } : {}) });
    })().catch(failed).finally(() => clearTimeout(late));
    return () => { live = false; clearTimeout(late); };
  }, [id, wants]);

  if (!item?.activity) return item;
  const asked = full?.id === item.id ? full : null;
  if (asked?.cut) {
    const { preview } = asked.cut;
    return { ...item, activity: { ...item.activity, routePreview: preview, routeFull: asked.route, hasRoute: !!preview, routeCut: true } };
  }
  if (areaCut !== false && wants) {
    if (!asked) return undefined;
    // On, and the line did not come cut: the server's copy of the switch may be a minute old.
    if (asked.failed || areaCut) return withoutLine(item);
  }
  return asked?.route ? { ...item, activity: { ...item.activity, routeFull: asked.route } } : item;
}
