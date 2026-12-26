/** A day of a plan that is still being read: what its workouts are called, and nothing else. Not final. */
export interface DaySoFar { dayOfWeek: number; names: string[] }

/**
 * The days that are finished in an answer that is still being written. Give it every new piece of text: it answers the whole
 * list when it changed, else null. A day may have several workouts, one after another, so the day of the last whole workout
 * counts only once another day or the end of the list came. Half a workout is never read. It never throws.
 */
export function daysReader(): (piece: string) => DaySoFar[] | null {
  let text = '', at = -1, start = -1, depth = 0;
  let inString = false, escaped = false, closed = false, said = '[]';
  const read: Array<{ day: number; name: string }> = [];
  const keep = (json: string) => {
    try {
      const w = JSON.parse(json) as { dayOfWeek?: unknown; name?: unknown } | null;
      const day = w?.dayOfWeek, name = typeof w?.name === 'string' ? w.name.trim() : '';
      if (typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6 && name) read.push({ day, name });
    } catch { /* the whole answer is read again at its end, and says so there */ }
  };
  return (piece) => {
    if (closed) return null;
    text += piece;
    if (at < 0) {
      const list = /"workouts"\s*:\s*\[/.exec(text);
      if (!list) return null;
      at = list.index + list[0].length;
    }
    for (; at < text.length && !closed; at++) {
      const ch = text[at];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') { if (depth++ === 0) start = at; }
      else if (ch === '}') { if (--depth === 0) keep(text.slice(start, at + 1)); }
      else if (ch === ']' && depth === 0) closed = true;
    }
    const last = read.at(-1)?.day;
    const days: DaySoFar[] = [];
    for (const { day, name } of read) {
      if (day === last && !closed) continue;
      const known = days.find((d) => d.dayOfWeek === day);
      if (known) known.names.push(name); else days.push({ dayOfWeek: day, names: [name] });
    }
    days.sort((a, b) => a.dayOfWeek - b.dayOfWeek);
    const now = JSON.stringify(days);
    if (now === said) return null;
    said = now;
    return days;
  };
}
