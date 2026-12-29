/**
 * THE PLANNER'S SAVES OF THE CLUB'S WHOLE WEEK (dashboard/plan/new, R125-03). A page left open held an old copy, and its
 * next save put that copy over what another coach had written since. Each save now says which version of the week it was
 * made on (`weekVersion`, given by GET, POST and PUT /api/plans), and the server refuses it when a day changed since.
 *
 * One at a time, each with the version the one before it was answered: quick saves in a row are never refused because
 * of each other.
 */
export type Stopped = { why: 'busy' } | { why: 'timed' } | { why: 'changed'; planId: string; days: number[] };

type Init = RequestInit & { body: string };
/** What a save is: made by the page itself, or the first step of a publish. Neither = the coach pressed save. */
export type SaveHow = 'auto' | 'publish';

/**
 * `timedCancelled`: called when a save cancelled the hour this week was timed for in the plan builder.
 * `askTimed`: another week is timed there and will take this draft's place at that hour: save it all the same? Asked once for each timed hour.
 * After a no, a save the page makes by itself ('auto') is refused without a question; one the coach asked for is asked about again.
 * `publish`: the save is the first step of a publish, which leaves the timed week standing (api/plans/[planId]/clipboards): asked in its own words.
 */
export function weekSender(timedCancelled?: (planId: string) => void, askTimed?: (publishAt: string, publish: boolean) => Promise<boolean>) {
  /** What the coach said yes to. */
  let yes = '';
  /** And no to. */
  let no = '';
  /** One save, and the question when there is one. `refused`: they said no, and nothing was saved. */
  const asking = async (init: Init, how?: SaveHow): Promise<{ res: Response; refused?: true }> => {
    const go = (i: Init) => fetch('/api/plans', askTimed ? { ...i, body: JSON.stringify({ ...JSON.parse(i.body), besideTimed: yes }) } : i);
    let res = await go(init);
    // Timed again while the question was open: asked about the new hour.
    while (askTimed && res.status === 409) {
      const said = await res.clone().json().catch(() => null) as { code?: string; publishAt?: string; timedKey?: string } | null;
      if (said?.code !== 'week_timed' || !said.timedKey || said.timedKey === yes) break;
      if (how === 'auto' && said.timedKey === no) return { res, refused: true };
      if (!(await askTimed(said.publishAt ?? '', how === 'publish'))) { no = said.timedKey; return { res, refused: true }; }
      yes = said.timedKey;
      res = await go({ ...init, signal: undefined }); // its time ran while the coach was reading
    }
    return { res };
  };
  /** plan id → the version of the week the screen holds. Unknown = the save goes without one, unchecked. */
  const seen = new Map<string, string>();
  let last: Promise<unknown> = Promise.resolve();
  /** Saves whose answer never arrived. One of them may be what is stored now. */
  let lost: Array<{ planId: string; init: RequestInit & { body: string } }> = [];

  const saw = (plans: Array<{ id: string; weekVersion?: string } | null | undefined> | null | undefined) => {
    for (const p of plans ?? []) if (p?.id) { lost = lost.filter((l) => l.planId !== p.id); if (p.weekVersion === undefined) seen.delete(p.id); else seen.set(p.id, p.weekVersion); }
  };

  const put = async (init: RequestInit & { body: string }, replace: boolean, how?: SaveHow): Promise<{ res: Response; stopped?: Stopped }> => {
    const body = JSON.parse(init.body) as { plan_id: string };
    const planId = body.plan_id;
    const weekVersion = replace ? undefined : seen.get(planId);
    let res: Response, refused: true | undefined;
    try {
      ({ res, refused } = await asking({ ...init, body: JSON.stringify({ ...body, weekVersion }) }, how));
    } catch (err) {
      lost.push({ planId, init });
      throw err;
    }
    if (refused) return { res, stopped: { why: 'timed' } };
    const said = await res.clone().json().catch(() => null) as { code?: string; days?: number[]; plan?: { id: string; weekVersion?: string }; timedCancelled?: boolean } | null;
    if (res.ok && said?.timedCancelled) timedCancelled?.(planId);
    if (res.ok && said?.plan) saw([said.plan]);
    else if (res.ok || res.status >= 500) lost.push({ planId, init });
    if (res.status === 409 && said?.code === 'week_busy') return { res, stopped: { why: 'busy' } };
    if (res.status === 409 && said?.code === 'week_changed') return { res, stopped: { why: 'changed', planId, days: said.days ?? [] } };
    return { res };
  };

  const go = async (init: RequestInit & { body: string }, replace: boolean, how?: SaveHow) => {
    const out = await put(init, replace, how);
    if (out.stopped?.why !== 'changed') return out;
    // Is it this page's own save, stored with its answer lost on the way? The same save sent again is let through only then.
    const { planId } = out.stopped;
    for (const l of lost.filter((x) => x.planId === planId).reverse()) {
      // Its words only: the status is whatever it became since.
      const again = await put({ ...l.init, signal: undefined, body: JSON.stringify({ ...JSON.parse(l.init.body), status: undefined, onlyWhileDraft: undefined }) }, false, how);
      if (again.res.ok) return put(init, false, how);
    }
    return out;
  };

  return {
    /** The week as the server just gave it. */
    saw,
    isSeen: (p: { id: string; weekVersion?: string }) => seen.get(p.id) === p.weekVersion,
    /** What is seen now, to tell whether a save went out in between. */
    marks: () => JSON.stringify([...seen]),
    /** The first save of a week (POST), with the same question. */
    first: async (init: Init): Promise<Response> => (await asking(init)).res,
    /** A PUT of the week. `replace`: over whatever is there, because the coach was asked. */
    send(init: RequestInit & { body: string }, opts: { replace?: boolean; how?: SaveHow } = {}) {
      const mine = last.then(() => go(init, !!opts.replace, opts.how));
      last = mine.catch(() => {});
      return mine;
    },
  };
}
