/**
 * A continuous run written as blocks ("14 + 7 + 7 ק״מ", built server-side in Hebrew) names its
 * bars by block distance. Returns the distances in km as text, or null for any other title.
 * Pure data parsing: the unit is part of the server's title, not a label shown to the member —
 * the screen renders its own localized "km" next to each number.
 */
const BLOCK_TITLE = /^([\d.]+(?: \+ [\d.]+)+) ק״מ$/;

export function blockDistances(title: string): string[] | null {
  const m = BLOCK_TITLE.exec(title);
  return m ? m[1].split(' + ') : null;
}
