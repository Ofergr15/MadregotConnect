import { errorCode } from '@/lib/errors/swallowed';
import { notifyAthletes, type NotifyAthleteOptions } from '@/lib/push';

/**
 * Item 142: a send to several people whose kind goes at once to one (a test invitation, a join, a tag). The caller asked `watchMessageHeld`
 * first; with the switch off this is never called. The owner is asked ONCE, with `askAs`: words of ours, that name nobody. Whoever is
 * approved gets the message they would have got at once. `key`: one send although each opens a page of their own, or was pressed one by one.
 * Answers whose message waits, and whose could not be put to the owner: it is not sent. Never throws: what was done is done.
 */
export async function holdMany(list: NotifyAthleteOptions[], ask: { askAs: NonNullable<NotifyAthleteOptions['askAs']>; key?: string }): Promise<{ waits: Set<string>; lost: Set<string> }> {
  const waits = new Set<string>(), lost = new Set<string>();
  try {
    const all = await notifyAthletes(list.map((o): NotifyAthleteOptions => ({ ...o, groupSend: true, askAs: ask.askAs, ...(ask.key ? { sendKey: ask.key } : {}) })));
    for (const [i, r] of all.entries()) {
      if (r.status === 'rejected' || r.value.lost) lost.add(list[i].athleteId);
      else if (r.value.held) waits.add(list[i].athleteId);
    }
  } catch (err) {
    console.error('[group-ask] not put to the owner, so not sent:', ask.askAs.kind, 'people:', list.length, errorCode(err));
    for (const o of list) if (!waits.has(o.athleteId)) lost.add(o.athleteId);
  }
  return { waits, lost };
}

/** What a route's answer says of it. Nothing held and nothing lost = nothing to say, as with the switch off. */
export const waitsOf = (r: { waits: { size: number }; lost: { size: number } } | null | undefined): { messageWaits?: true; messageLost?: true } =>
  ({ ...(r?.waits.size ? { messageWaits: true as const } : {}), ...(r?.lost.size ? { messageLost: true as const } : {}) });
