// Benchmark time helpers. Times are stored as seconds (with fractional part),
// e.g. "5:46.96" ↔ 346.96. Also supports bare seconds and H:MM:SS for longer tests.

/**
 * Parse a race/time-trial time string into seconds.
 * Accepts: "5:46.96", "5:49.0", "5:54", "6:03", "1:02:30" (h:mm:ss), "346.96".
 * Returns null if it can't be parsed.
 */
export function parseTime(input: string): number | null {
  if (input == null) return null;
  // A decimal comma ("5:46,96") is how a Hebrew keyboard often types it.
  const s = String(input).trim().replace(',', '.');
  if (!s) return null;

  const parts = s.split(':');
  // Every part except the last must be a whole number; the last may be decimal. Checked
  // whole-part, not with parseInt/parseFloat alone: those read a prefix, so "5x:30" was 330
  // and "-0:30" was 30.
  if (!parts.every((p, i) => (i === parts.length - 1 ? /^\d+(\.\d+)?$/ : /^\d+$/).test(p))) return null;
  const nums = parts.map(Number);
  // Below the leading unit, minutes and seconds are clock digits: "5:75" is a typo, not 6:15.
  if (nums.slice(1).some(n => n >= 60)) return null;

  let seconds: number;
  if (parts.length === 1) {
    seconds = nums[0]; // bare seconds
  } else if (parts.length === 2) {
    seconds = nums[0] * 60 + nums[1]; // M:SS(.ss)
  } else if (parts.length === 3) {
    seconds = nums[0] * 3600 + nums[1] * 60 + nums[2]; // H:MM:SS(.ss)
  } else {
    return null;
  }
  return seconds < 0 ? null : seconds;
}

/**
 * Format seconds back to a human time. Keeps up to 2 fractional digits (trimmed),
 * so 346.96 → "5:46.96", 349 → "5:49", 3750 → "1:02:30".
 */
export function formatTime(totalSeconds: number): string {
  // Number.isFinite covers NaN AND ±Infinity: an overflowed or divided-by-zero time is
  // blank, never "Infinity:NaN:NaN".
  if (totalSeconds == null || !Number.isFinite(totalSeconds) || totalSeconds < 0) return '';
  // Round to the centisecond FIRST, so the carry reaches the seconds: 59.996 rounded only
  // in the fraction read ".00" and printed "0:59" for a time that is 1:00.
  const centis = Math.round(totalSeconds * 100);
  const whole = Math.floor(centis / 100);
  const frac = (centis % 100) / 100;

  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const sec = whole % 60;

  // Fractional seconds, trimmed: .96 → ".96", .10 → ".1", .00 → "".
  let fracStr = '';
  if (frac > 0) {
    fracStr = frac.toFixed(2).slice(1).replace(/0+$/, '').replace(/\.$/, '');
  }

  const pad = (n: number) => n.toString().padStart(2, '0');
  if (h > 0) {
    return `${h}:${pad(m)}:${pad(sec)}${fracStr}`;
  }
  return `${m}:${pad(sec)}${fracStr}`;
}
