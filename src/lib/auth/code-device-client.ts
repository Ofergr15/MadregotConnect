/**
 * This browser's key for sign-in codes (lib/auth/code-binding): made once, kept on the device, sent with the request
 * for a code and with every try. A code asked for here can then be used only here. Not a secret of the account: it
 * signs nobody in, it only keeps the codes this device asked for apart from everybody else's tries.
 */
const STORE = 'mc_code_device';
let inMemory: string | null = null;

function make(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function codeDeviceKey(): string {
  try {
    const kept = localStorage.getItem(STORE);
    if (kept && /^[A-Za-z0-9_-]{22,128}$/.test(kept)) return kept;
    const made = make();
    localStorage.setItem(STORE, made);
    return made;
  } catch {
    return (inMemory ??= make());
  }
}
