/**
 * The scheduled composer screen (task 253) over /api/admin/scheduled-composer (#267): the
 * draft the form edits and the body it sends. Pure; the words are in messages (staffScheduled).
 */
import type { AudienceType, ComposerItem, ComposerKind, Importance } from './model';

export interface Draft {
  id: string | null;
  kind: ComposerKind;
  titleHe: string;
  bodyHe: string;
  pollOptionsHe: string[];
  audienceType: AudienceType;
  audienceId: string | null;
  sendTime: string;
  repeatDays: number[];
  onceDate: string;
  importance: Importance;
  push: boolean;
  enabled: boolean;
}

export function emptyDraft(today: string): Draft {
  return {
    id: null, kind: 'message', titleHe: '', bodyHe: '', pollOptionsHe: ['', ''], audienceType: 'all', audienceId: null,
    sendTime: '07:00', repeatDays: [], onceDate: today, importance: 'normal', push: true, enabled: true,
  };
}

export function draftFrom(item: ComposerItem & { id: string }, today: string): Draft {
  return {
    id: item.id, kind: item.kind, titleHe: item.titleHe, bodyHe: item.bodyHe ?? '',
    pollOptionsHe: item.pollOptionsHe?.length ? [...item.pollOptionsHe] : ['', ''],
    audienceType: item.audienceType, audienceId: item.audienceId, sendTime: item.sendTime,
    repeatDays: [...item.repeatDays], onceDate: item.onceDate ?? today, importance: item.importance, push: item.push, enabled: item.enabled,
  };
}

/** The API body: no poll options on a message, no once-date when it repeats, no id for all/academy. */
export function draftBody(d: Draft) {
  return {
    kind: d.kind,
    titleHe: d.titleHe,
    bodyHe: d.bodyHe.trim() ? d.bodyHe : null,
    pollOptionsHe: d.kind === 'poll' ? d.pollOptionsHe.map((o) => o.trim()).filter(Boolean) : null,
    audienceType: d.audienceType,
    audienceId: d.audienceType === 'group' || d.audienceType === 'athlete' ? d.audienceId : null,
    sendTime: d.sendTime,
    repeatDays: d.repeatDays,
    onceDate: d.repeatDays.length ? null : d.onceDate,
    importance: d.importance,
    push: d.push,
    enabled: d.enabled,
  };
}

export function toggleDay(days: number[], d: number): number[] {
  return days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort((a, b) => a - b);
}

/** Message key for the repeat row (staffScheduled.repeat_*), or null to list the days. */
export function repeatKey(days: number[]): 'repeat_never' | 'repeat_daily' | 'repeat_weekdays' | 'repeat_weekend' | null {
  const s = [...new Set(days)].sort((a, b) => a - b).join(',');
  if (!s) return 'repeat_never';
  if (s === '0,1,2,3,4,5,6') return 'repeat_daily';
  if (s === '0,1,2,3,4') return 'repeat_weekdays';
  if (s === '5,6') return 'repeat_weekend';
  return null;
}

export type ComposerErrorKey = 'migration' | 'past' | 'notAllowed' | 'viewingAs' | 'invalid' | 'failed';
export function composerErrorKey(status: number, body: { error?: string } | null): ComposerErrorKey {
  const e = body?.error ?? '';
  if (status === 409) return 'migration';
  if (status === 400 && /already gone by/.test(e)) return 'past';
  if (status === 403 && /viewing as/.test(e)) return 'viewingAs';
  if (status === 401 || status === 403) return 'notAllowed';
  if (status === 400) return 'invalid';
  return 'failed';
}

/** "שבת 29.11 · 07:00" style parts for an ISO instant, Israel time. */
export function whenParts(iso: string): { dow: number; date: string; time: string } {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { dow, date: `${Number(get('day'))}.${Number(get('month'))}`, time: `${get('hour')}:${get('minute')}` };
}

/**
 * T-16 (flag `editor_phone_preview`): the post a member will see for this draft, for the phone
 * preview beside the editor — the title as the post's first line and the text under it, or for a
 * poll the question with its answers (the feed's own survey card, fed a draft). The notification
 * carries the title and the text. Placeholders stand in for what is not written yet.
 */
export function previewPost(d: Draft): { body: string; payload: Record<string, unknown>; push: { title: string; body: string } | null } {
  const title = d.titleHe.trim() || (d.kind === 'poll' ? 'השאלה' : 'הכותרת');
  const text = d.bodyHe.trim();
  const push = d.push ? { title, body: d.kind === 'poll' ? 'לחצו לענות על הסקר' : text } : null;
  if (d.kind === 'poll') {
    const options = d.pollOptionsHe.map((o, i) => o.trim() || `אפשרות ${i + 1}`);
    return { body: text ? `${title}\n${text}` : title, payload: { surveyDraft: { options, closesAt: null, multi: false } }, push };
  }
  return { body: text ? `${title}\n${text}` : title, payload: { message: true }, push };
}
