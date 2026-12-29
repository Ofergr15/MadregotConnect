/**
 * A write whose error is not the database's own answer: the connection broke, our time limit passed, or a gateway spoke in its
 * place. It may be stored, so nobody may say "nothing was saved". The database signs its refusals: PGRST…, or five signs with a
 * digit in them (SQLSTATE). Of those, a connection lost in the middle (08…, 57P0…, 40003) does not say how the write ended.
 */
export function writeUnanswered(error: unknown): boolean {
  if (!error) return false;
  const code = String((error as { code?: unknown }).code ?? '');
  if (/^PGRST/.test(code)) return false;
  return !/^(?=.*\d)[0-9A-Z]{5}$/.test(code) || /^(08|57P0|40003)/.test(code);
}
