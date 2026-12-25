/** The zone this phone is in, for a send to its own watch (./local-day). Undefined when the browser can't say. */
export function phoneZone(): string | undefined {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; }
}
