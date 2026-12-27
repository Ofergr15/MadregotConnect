/**
 * THE PLANNER'S SAVES OF THE CLUB'S WHOLE WEEK (dashboard/plan/new, R125-03). A page left open held an old copy, and its
 * next save put that copy over what another coach had written since. Each save now says which version of the week it was
 * made on (`weekVersion`, given by GET, POST and PUT /api/plans), and the server refuses it when a day changed since.
 *
 * One at a time, each with the version the one before it was answered: quick saves in a row are never refused because
 * of each other.
 */
export type Stopped = { why: 'busy' } | { why: 'changed'; planId: string; days: number[] };

/** `timedCancelled`: called when a save cancelled the hour this week was timed for in the plan builder. */
export function weekSender(timedCancelled?: (planId: string) => void) {
  /** plan id → the version of the week the screen holds. Unknown = the save goes without one, unchecked. */
  const seen = new Map<string, string>();
  let last: Promise<unknown> = Promise.resolve();
  /** Saves whose answer never arrived. One of them may be what is stored now. */
  let lost: Array<{ planId: string; init: RequestInit & { body: string } }> = [];

  const saw = (plans: Array<{ id: string; weekVersion?: string } | null | undefined> | null | undefined) => {
    for (const p of plans ?? []) if (p?.id) { lost = lost.filter((l) => l.planId !== p.id); if (p.weekVersion === undefined) seen.delete(p.id); else seen.set(p.id, p.weekVersion); }
  };

  const put = async (init: RequestInit & { body: string }, replace: boolean): Promise<{ res: Response; stopped?: Stopped }> => {
    const body = JSON.parse(init.body) as { plan_id: string };
    const planId = body.plan_id;
    const weekVersion = replace ? undefined : seen.get(planId);
    let res: Response;
    try {
      res = await fetch('/api/plans', { ...init, body: JSON.stringify({ ...body, weekVersion }) });
    } catch (err) {
      lost.push({ planId, init });
      throw err;
    }
    const said = await res.clone().json().catch(() => null) as { code?: string; days?: number[]; plan?: { id: string; weekVersion?: string }; timedCancelled?: boolean } | null;
    if (res.ok && said?.timedCancelled) timedCancelled?.(planId);
    if (res.ok && said?.plan) saw([said.plan]);
    else if (res.ok || res.status >= 500) lost.push({ planId, init });
    if (res.status === 409 && said?.code === 'week_busy') return { res, stopped: { why: 'busy' } };
    if (res.status === 409 && said?.code === 'week_changed') return { res, stopped: { why: 'changed', planId, days: said.days ?? [] } };
    return { res };
  };

  const go = async (init: RequestInit & { body: string }, replace: boolean) => {
    const out = await put(init, replace);
    if (out.stopped?.why !== 'changed') return out;
    // Is it this page's own save, stored with its answer lost on the way? The same save sent again is let through only then.
    const { planId } = out.stopped;
    for (const l of lost.filter((x) => x.planId === planId).reverse()) {
      // Its words only: the status is whatever it became since.
      const again = await put({ ...l.init, signal: undefined, body: JSON.stringify({ ...JSON.parse(l.init.body), status: undefined, onlyWhileDraft: undefined }) }, false);
      if (again.res.ok) return put(init, false);
    }
    return out;
  };

  return {
    /** The week as the server just gave it. */
    saw,
    isSeen: (p: { id: string; weekVersion?: string }) => seen.get(p.id) === p.weekVersion,
    /** What is seen now, to tell whether a save went out in between. */
    marks: () => JSON.stringify([...seen]),
    /** A PUT of the week. `replace`: over whatever is there, because the coach was asked. */
    send(init: RequestInit & { body: string }, opts: { replace?: boolean } = {}) {
      const mine = last.then(() => go(init, !!opts.replace));
      last = mine.catch(() => {});
      return mine;
    },
  };
}
