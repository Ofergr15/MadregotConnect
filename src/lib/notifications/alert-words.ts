type T = { (key: string): string; has: (key: string) => boolean };
interface Kind { kind: string; label: string; hint?: string }

/**
 * A staff alert's name and hint in the reader's language (`roleTabs` messages). The server sends them in
 * Hebrew (ROUTED_KINDS); a kind with no message keeps the server's own words.
 */
export function alertWords(t: unknown) {
  const tr = t as T;
  const say = (key: string, own: string) => (tr.has(key) ? tr(key) : own);
  return {
    alertName: (k: Kind) => say(`alert_${k.kind}`, k.label),
    alertHint: (k: Kind) => say(`alertHint_${k.kind}`, k.hint ?? ''),
  };
}
