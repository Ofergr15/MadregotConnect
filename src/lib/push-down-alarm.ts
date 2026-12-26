import { notifyPushDown } from '@/lib/email';

/**
 * "No push is shown at all": one mail and one push a day to the owner (cron/tick, rule 3 of push health).
 *
 * An alarm errs towards sending. Only a ledger that SAYS it went out stops it; one that cannot be read or
 * written is reported and the alarm still goes. The ledger is written after the mail was accepted, so a crash or
 * a refused mail leaves the day open and the next tick tries again. The day's key keeps that from being a second
 * mail: once Resend has accepted one, it answers `invalid_idempotent_request` to the next (other numbers).
 */
export async function runPushDownAlarm(p: {
  day: string;
  to: string;
  counts: { sent: number; accepted: number; shown: number; minutes: number };
  /** null = could not be read. */
  inLedger: (tag: string) => Promise<boolean | null>;
  claimFired: (tag: string) => Promise<boolean>;
  push: (tag: string, mailed: boolean) => Promise<unknown>;
  fail: (err: Error) => void;
}): Promise<string | null> {
  const tag = `pushHealthDown:${p.day}`;
  const wentOut = async (t: string) => {
    const known = await p.inLedger(t);
    if (known === null) p.fail(new Error(`ledger not read: ${t}`));
    return known === true;
  };
  const write = async (t: string) => { if (!(await p.claimFired(t))) p.fail(new Error(`ledger not written: ${t}`)); };

  if (await wentOut(tag)) return null;
  const mail = await notifyPushDown({ to: p.to, day: p.day, ...p.counts });
  const before = !mail.ok && mail.code === 'invalid_idempotent_request';
  if (mail.ok || before) await write(tag);
  else p.fail(new Error(`push-down mail not sent: ${mail.code}`));
  // An earlier tick mailed and pushed, and could not write it down.
  if (before) return null;

  // Its own row: a mail that is refused all day must not push every five minutes.
  const pushTag = `${tag}:push`;
  if (!(await wentOut(pushTag))) {
    await p.push(tag, mail.ok);
    await write(pushTag);
  }
  return `${tag} → owner${mail.ok ? ' + mail' : ''}`;
}
