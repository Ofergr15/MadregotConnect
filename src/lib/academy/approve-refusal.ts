/**
 * What a screen says when an approval answers 409, or 403 `protected` (only a super user brings that account back). `twoAddresses` = which address is right is chosen in the
 * academy's accept screen; `said` = the server's own sentence. Null = the screen's own words. One rule for every caller.
 */
export type ApproveRefusal = { kind: 'twoAddresses' } | { kind: 'said'; text: string };

export function approveRefusal(status: number, answer: unknown): ApproveRefusal | null {
  const a = answer as { code?: unknown; message?: unknown } | null | undefined;
  if (status !== 409 && !(status === 403 && a?.code === 'protected')) return null;
  if (a?.code === 'email_mismatch') return { kind: 'twoAddresses' };
  const text = typeof a?.message === 'string' ? a.message.trim() : '';
  // A sentence for a person: Hebrew, short, and never with an address in it.
  return /[א-ת]/.test(text) && text.length <= 200 && !text.includes('@') ? { kind: 'said', text } : null;
}
