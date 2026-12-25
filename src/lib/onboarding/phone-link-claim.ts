import { createHash } from 'node:crypto';
import type { createServerClient } from '@/lib/supabase/server';
import { APP_VERSION } from '@/lib/version';
import { PHONE_LINK_ASKED } from './phone-link-step';

const COOLDOWN_MS = 2 * 60 * 1000;
const HOUR_MS = 3600_000;
const MAX_PER_HOUR = 5;
const STEPS = [PHONE_LINK_ASKED, 'phone_link_mailed'];

type Db = ReturnType<typeof createServerClient>;
export type PhoneLinkClaim = { ok: true; id: string } | { ok: false; why: 'just-asked' | 'too-many' | 'unreadable' };

/** One id per invite and two-minute slot, so the table's own key lets one of several requests at once through. */
function slotId(athleteId: string, now: number): string {
  const h = createHash('sha256').update(`phone-link:${athleteId}:${Math.floor(now / COOLDOWN_MS)}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * The right to send one phone-link mail: one per two minutes and five an hour per invite,
 * whatever address is on the row. Recorded first and then counted, so requests that arrive
 * together can't all pass. Not written or not read = no mail.
 */
export async function claimPhoneLink(db: Db, athleteId: string, device: string | null, now = Date.now()): Promise<PhoneLinkClaim> {
  const id = slotId(athleteId, now);
  const { error } = await db.from('onboarding_events').insert({ id, step: PHONE_LINK_ASKED, athlete_id: athleteId, device, app_version: APP_VERSION, meta: {} });
  if (error) return { ok: false, why: error.code === '23505' ? 'just-asked' : 'unreadable' };

  const { data, error: readError } = await db.from('onboarding_events').select('id, created_at')
    .eq('athlete_id', athleteId).in('step', STEPS).gte('created_at', new Date(now - HOUR_MS).toISOString());
  const others = ((data ?? []) as Array<{ id: string; created_at: string }>).filter((r) => r.id !== id);
  const why = readError || !data ? 'unreadable'
    // Also catches the request on the other side of a slot's edge.
    : others.some((r) => Date.parse(r.created_at) >= now - COOLDOWN_MS) ? 'just-asked'
    : others.length >= MAX_PER_HOUR ? 'too-many' : null;
  if (!why) return { ok: true, id };
  await releasePhoneLink(db, id);
  return { ok: false, why };
}

/** Nothing went: the next ask is not held back by this one. */
export async function releasePhoneLink(db: Db, id: string): Promise<void> {
  const { error } = await db.from('onboarding_events').delete().eq('id', id);
  if (error) console.error('phone link: ask not released:', error.code);
}

/** The mail went: the ask becomes the step the journey screens know. */
export async function phoneLinkMailed(db: Db, id: string): Promise<void> {
  const { error } = await db.from('onboarding_events').update({ step: 'phone_link_mailed' }).eq('id', id);
  if (error) console.error('phone link: mail not recorded:', error.code);
}
