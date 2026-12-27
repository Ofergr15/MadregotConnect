/**
 * The planner's edits on their way to the stored week (dashboard/plan/new). The rule (S74): the plan is
 * saved before anything goes to a watch, and a save that was lost sends nothing. The screen keeps an
 * edit whose save failed, so a send from the screen would put on the watches a week no runner sees in the app.
 *
 * Kept per plan: the coach can move to another week while a save is still running.
 */
export function weekSaves<Week>() {
  const unsaved = new Map<string, Week>();
  let queue: Promise<void> = Promise.resolve();
  let running = 0;

  /** Asked when a save of the whole screen starts; called when it is stored. An edit made meanwhile stays held. */
  const saving = (planId: string) => {
    const held = unsaved.get(planId);
    return () => { if (unsaved.get(planId) === held) unsaved.delete(planId); };
  };

  return {
    /** On the screen and not stored yet. The answer: `saving`, for the save of this very week. */
    hold(planId: string, week: Week) { unsaved.set(planId, week); return saving(planId); },
    saving,
    /** Is anything of this plan on the screen that is not stored? */
    holds: (planId: string) => unsaved.has(planId),
    /** The coach gave up what was not stored. */
    drop(planId: string) { unsaved.delete(planId); },
    /** The screen shows the stored week again. An edit still being saved stays held. */
    loaded(planId: string) { if (!running) unsaved.delete(planId); },
    /** One save after another, so a slow earlier one can't land after a later one. `save` answers whether it was stored. */
    run(planId: string, week: Week, save: () => Promise<boolean>) {
      unsaved.set(planId, week);
      running += 1;
      queue = queue.then(async () => {
        const stored = await save().catch(() => false);
        running -= 1;
        if (stored && unsaved.get(planId) === week) unsaved.delete(planId);
      });
    },
    idle: () => queue,
    /** Before a send: waits for the saves. `ok: false` = the last edit is not stored. `week`: the edit that was waited for. */
    async settled(planId: string): Promise<{ ok: boolean; week?: Week }> {
      const week = unsaved.get(planId);
      await queue;
      return unsaved.has(planId) ? { ok: false } : { ok: true, week };
    },
  };
}
