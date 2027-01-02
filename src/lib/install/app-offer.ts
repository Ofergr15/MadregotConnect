/** "Not now" on the iPhone app, said on the first step after the approval or on the card inside: quiet for a week. */
const KEY = 'mc-iphone-app-strip-hidden-until';
const WEEK = 7 * 24 * 3600 * 1000;

export function appOfferAway(): boolean {
  try { return Number(localStorage.getItem(KEY) || 0) > Date.now(); } catch { return false; }
}
export function putAppOfferAway(): void {
  try { localStorage.setItem(KEY, String(Date.now() + WEEK)); } catch { /* private mode: asked again next time */ }
}
