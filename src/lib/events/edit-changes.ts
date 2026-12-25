import type { EventKind } from '@/lib/events';
import type { MapPoint } from '@/lib/events/map-link';

/** The subset of an event row the staff form edits. */
export interface EditableEvent {
  id: string;
  kind: EventKind;
  name: string;
  date: string;
  location: string;
  description?: string | null;
  capacity?: number | null;
  lat?: number | null;
  lng?: number | null;
  /** A change waits on it to be published (staff only). */
  has_pending?: boolean;
}

/** The form as it stands on screen. `point` is a pin from a link pasted now; null = the pin stays as it is. */
export interface EventFormValues {
  kind: EventKind;
  name: string;
  date: string;
  location: string;
  description: string;
  capacity: string;
  point: MapPoint | null;
}

/**
 * Only what was changed since the form opened (R128-02). The server puts these over the waiting version, so a field nobody
 * touched here must not be sent: it would put an old value over a change somebody else saved and did not publish yet.
 * `resend`: fields of a save that got no answer. The server may hold them, so they go again even when typed back.
 */
export function eventChanges(
  opened: EditableEvent,
  form: EventFormValues,
  resend: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const now: Record<string, unknown> = {
    kind: form.kind,
    name: form.name.trim(),
    date: form.date,
    location: form.location.trim(),
    // Cleared means cleared: null, not "left out".
    description: form.description.trim() || null,
    capacity: form.capacity ? Number(form.capacity) : null,
  };
  const was: Record<string, unknown> = {
    kind: opened.kind,
    name: opened.name.trim(),
    date: opened.date,
    location: (opened.location ?? '').trim(),
    description: (opened.description ?? '').trim() || null,
    capacity: opened.capacity ?? null,
  };
  const out: Record<string, unknown> = {};
  for (const field of Object.keys(now)) {
    if (now[field] !== was[field] || resend.has(field)) out[field] = now[field];
  }
  if (form.point) { out.lat = form.point.lat; out.lng = form.point.lng; }
  // The link of an unanswered save was cleared: back to the pin the form opened with, or to none.
  else if (resend.has('lat')) { out.lat = opened.lat ?? null; out.lng = opened.lng ?? null; }
  return out;
}
