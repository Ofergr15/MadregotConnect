import { NextResponse } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { notifyAthlete } from '@/lib/push';
import { meetupCancelledCopy } from '@/lib/notifications/copy';
import { contentKey, keyed, stillToTell } from '@/lib/notifications/told';
import { CLUB_SPOTS, addDaysIso } from './meetups';
import { rosterFull, type MeetupRow, type RequestRow } from './meetups-server';
import { changeFanout, jitterArea } from './together';
import { noteSwallowed, swallow } from '@/lib/errors/swallowed';

// Server helpers for Run together v3 shared by the meetups routes.

export interface Spot { id: string | null; name: string; areaLabel: string; lat: number; lng: number; areaLat: number; areaLng: number }

export async function clubSpots(db: ReturnType<typeof createServerClient>): Promise<Spot[]> {
  const { data, error } = await db.from('run_spots').select('id, name, area_label, lat, lng, area_lat, area_lng').eq('active', true).order('sort');
  if (!error && data?.length) {
    return (data as Array<{ id: string; name: string; area_label: string; lat: number; lng: number; area_lat: number; area_lng: number }>)
      .map((s) => ({ id: s.id, name: s.name, areaLabel: s.area_label, lat: s.lat, lng: s.lng, areaLat: s.area_lat, areaLng: s.area_lng }));
  }
  // Pre-190: the hardcoded club spots, area = jittered centre.
  return CLUB_SPOTS.map((s) => { const j = jitterArea(s.lat, s.lng, s.name); return { id: null, name: s.name, areaLabel: s.name, lat: s.lat, lng: s.lng, areaLat: j.lat, areaLng: j.lng }; });
}

/** Recent run starts of one athlete — read only to warn them, never returned. */
export async function hostStarts(db: ReturnType<typeof createServerClient>, athleteId: string, today: string) {
  const { data } = await db.from('athlete_activities').select('start_lat, start_lng').eq('athlete_id', athleteId)
    .gte('start_time', `${addDaysIso(today, -90)}T00:00:00`).not('start_lat', 'is', null).limit(120);
  return ((data || []) as Array<{ start_lat: number; start_lng: number }>).map((a) => ({ lat: Number(a.start_lat), lng: Number(a.start_lng) }));
}

export async function cancelRun(db: ReturnType<typeof createServerClient>, id: string, hostId: string, note: string | null) {
  // Cancelled already, with the same note: only a joiner with no row of it is told, because the server may have stopped half way
  // and people would come to a run that is off. Not read = everybody, as a first one.
  const { data: was } = await db.from('run_meetups').select('status, cancel_note').eq('id', id).eq('host_athlete_id', hostId).maybeSingle();
  const again = was?.status === 'cancelled' && (was.cancel_note ?? null) === note;
  let { data, error } = await db.from('run_meetups').update({ status: 'cancelled', cancel_note: note })
    .eq('id', id).eq('host_athlete_id', hostId).select('*');
  if (error && (error as { code?: string }).code === '42703') {
    ({ data, error } = await db.from('run_meetups').update({ status: 'cancelled' }).eq('id', id).eq('host_athlete_id', hostId).select('*'));
  }
  if (error) throw error;
  const row = (data || [])[0] as MeetupRow | undefined;
  if (!row) return NextResponse.json({ error: 'Not your meetup' }, { status: 403 });
  // Not read whom to tell: an error, and cancelling again tells them. The host's name is not worth one.
  const { data: reqs, error: unread } = await db.from('run_meetup_requests').select('athlete_id, status').eq('meetup_id', id);
  if (unread) throw unread;
  try {
    const kind = 'meetup_cancelled', objectId = `${id}:${contentKey(note)}`;
    const ros = await rosterFull(db).catch((err) => { noteSwallowed('runs.together', err); return null; });
    const all = changeFanout({ hostId, rows: ((reqs || []) as Array<{ athlete_id: string; status: RequestRow['status'] }>).map((r) => ({ athleteId: r.athlete_id, status: r.status })) });
    const to = again ? await stillToTell(kind, { objectId }, all) : all;
    await Promise.all(to.map((athleteId) => notifyAthlete({
      athleteId, kind, ...keyed(kind, objectId, athleteId), actorAthleteId: hostId, url: `/dashboard/run-together/${id}`, tag: `meetup-${id}`, category: 'teammates',
      copy: (locale) => meetupCancelledCopy(locale, { hostName: ros?.people.get(hostId)?.name, startTime: row.start_time, note }),
    }).catch(swallow('runs.together.notify'))));
  } catch (err) { noteSwallowed('runs.together', err); /* best-effort */ }
  return NextResponse.json({ cancelled: true });
}
