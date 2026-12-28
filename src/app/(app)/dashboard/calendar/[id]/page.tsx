'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import {
  ArrowLeft,
  MapPin,
  Calendar,
  Clock,
  Navigation,
  Users,
  ChevronDown,
  CheckCircle2,
  Circle,
  Package,
  HelpCircle,
  ListChecks,
  AlertCircle,
  Pencil,
  Radio,
} from 'lucide-react';
import { useApi } from '@/lib/api';
import { useAthleteId } from '@/lib/use-athlete-id';
import { authedFetch } from '@/lib/auth/authed-fetch';
import { Card, Button, EmptyState, LoadError, LoadingBlock, PartialNote, Spinner, InsetSection, InsetRow } from '@/components/ui';
import { FeedAvatar } from '@/components/FeedAvatar';
import { AthleteLink } from '@/components/AthleteLink';
import { BenchmarkLeaderboard } from '@/components/BenchmarkLeaderboard';
import { cn } from '@/lib/utils';
import type { EventKind } from '@/lib/events';
import { googleMapsUrl } from '@/lib/events/map-link';
import { getViewMode, MAINTENANCE_MODE, STAFF_ROLES } from '@/lib/impersonation';
import { getActiveViewRole } from '@/lib/role-views';
import { EventSheet } from '@/components/events/EventSheet';
import Link from 'next/link';
import type { LiveButton } from '@/lib/race-live/viewer';

// ─── Types ──────────────────────────────────────────────────────────────────
// Mirrors the raw snake_case columns from GET /api/events/[id] (see
// supabase/migrations/055_events.sql) — the route returns the row as-is.

interface AgendaItem {
  time: string;
  title: string;
}

interface FaqItem {
  q: string;
  a: string;
}

interface EventRow {
  id: string;
  kind: EventKind;
  name: string;
  description: string | null;
  date: string;
  end_date: string | null;
  start_time: string | null;
  location: string;
  lat: number | null;
  lng: number | null;
  waze_url: string | null;
  distances: string[];
  race_class: string | null;
  website: string | null;
  agenda: AgendaItem[] | null;
  gear: string[] | null;
  faqs: FaqItem[] | null;
  capacity: number | null;
  // Events v2 (migration 184) — all optional so a pre-migration row renders as before.
  cover_image_url?: string | null;
  logo_url?: string | null;
  status?: 'draft' | 'scheduled' | 'published';
  has_pending?: boolean;
  cancelled?: boolean;
}

interface Participant {
  athleteId: string;
  name: string;
  avatarUrl: string | null;
  status: 'registered' | 'waitlisted';
  createdAt: string;
}

interface RegistrationsPayload {
  participants: Participant[];
  registeredCount: number;
  waitlistCount: number;
  capacity: number | null;
}

const KIND_STYLES: Record<EventKind, { bg: string; text: string }> = {
  race: { bg: 'bg-purple-500/15', text: 'text-purple-800' },
  camp: { bg: 'bg-band-2/15', text: 'text-band-2-ink' },
  lecture: { bg: 'bg-band-3/15', text: 'text-band-3-ink' },
  social: { bg: 'bg-pink-500/15', text: 'text-pink-600' },
  photo_shoot: { bg: 'bg-teal-500/15', text: 'text-teal-600' },
  sponsor: { bg: 'bg-indigo-500/15', text: 'text-indigo-600' },
  workout: { bg: 'bg-accent-600/15', text: 'text-accent-900' },
  zoom: { bg: 'bg-ink-300/30', text: 'text-ink-900' },
};

/**
 * Waze deep-link: an explicit `waze_url` always wins; otherwise derive one
 * from lat/lng. Returns null when neither exists, so the caller can omit the
 * button rather than render a broken link.
 */
function resolveWazeUrl(event: EventRow): string | null {
  if (event.waze_url) return event.waze_url;
  if (event.lat != null && event.lng != null) {
    return `https://waze.com/ul?ll=${event.lat},${event.lng}&navigate=yes`;
  }
  return null;
}

export default function EventDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const locale = useLocale();
  const dateLocale = locale === 'he' ? 'he-IL' : 'en-US';
  const t = useTranslations('eventDetail');
  const tc = useTranslations('common');

  // Public read — no auth required, same convention as GET /api/events.
  const { data, error, isLoading, mutate } = useApi<{ event: EventRow }>(id ? `/api/events/${id}` : null);
  const event = data?.event ?? null;
  // "צפייה חיה" → the live viewer: shown only with an active race_live_config, the
  // race_live gate, and inside poll_from − 2h … poll_to (then "תוצאות" for 24h).
  const { data: live } = useApi<{ button: LiveButton }>(id ? `/api/race-live/${encodeURIComponent(id)}/link` : null);

  // Only real athlete accounts (not bare staff logins) can RSVP — the app's
  // convention is that an athlete's own id lives in localStorage once signed
  // in as a club member (see AttendanceRSVP for the same read).
  // Read during the first render — see src/lib/use-athlete-id.ts (41b26dca).
  const athleteId = useAthleteId();

  // Staff get an edit button on the event they are looking at. Same check as the
  // calendar page — a "view as" preview wins so the super user can see both
  // sides — and the same check the PATCH route enforces server-side, so this is
  // which button to draw and not where the permission lives.
  const [isStaff, setIsStaff] = useState(false);
  const [editing, setEditing] = useState<false | 'form' | 'publish'>(false);
  useEffect(() => {
    const coachEmail = localStorage.getItem('coach_email');
    const viewMode = getViewMode();
    const previewRole = viewMode && viewMode !== MAINTENANCE_MODE ? viewMode : null;
    // The account's own view switch counts the same way (role-views.ts).
    const asRole = previewRole || getActiveViewRole();
    setIsStaff(asRole ? STAFF_ROLES.includes(asRole) : !!coachEmail);
  }, []);

  const [registrations, setRegistrations] = useState<RegistrationsPayload | null>(null);
  const [registrationsLoading, setRegistrationsLoading] = useState(true);
  const [registrationsFailed, setRegistrationsFailed] = useState(false);
  /** What the last saved tap made of me, until the list is read again: a list from before it does not know. */
  const [saved, setSaved] = useState<{ status: Participant['status'] | null } | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<'actionError' | 'rsvpEventOver' | 'rsvpClosed' | 'rsvpCancelled' | null>(null);

  // Requires a real Supabase session JWT (requireSession server-side), so this
  // uses authedFetch rather than the plain SWR fetcher used for the public
  // event GET above.
  const loadRegistrations = useCallback(async () => {
    if (!id) return;
    try {
      const res = await authedFetch(`/api/events/${id}/registrations`);
      if (!res.ok) throw new Error('Failed to load registrations');
      setRegistrations(await res.json());
      setSaved(null);
      setRegistrationsFailed(false);
    } catch {
      // With nothing read before: not "nobody registered", and no button, for who is registered is not known.
      setRegistrationsFailed(true);
    } finally {
      setRegistrationsLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadRegistrations();
  }, [loadRegistrations]);

  const myStatus = saved ? saved.status : registrations?.participants.find((p) => p.athleteId === athleteId)?.status ?? null;
  const unread = registrationsFailed && !registrations;

  const handleRegister = async () => {
    setActionPending(true);
    setActionError(null);
    try {
      const res = await authedFetch(`/api/events/${id}/register`, { method: 'POST' });
      if (res.status === 409) {
        // Over, or registration closed (api/events/[id]/register): the reason, not "try again".
        const code = ((await res.json().catch(() => null)) as { code?: string } | null)?.code;
        setActionError(code === 'event_over' ? 'rsvpEventOver' : code === 'event_cancelled' ? 'rsvpCancelled' : 'rsvpClosed');
        return;
      }
      if (!res.ok) throw new Error('Failed to register');
      const mine = ((await res.json().catch(() => null)) as { registration?: { status?: Participant['status'] } } | null)?.registration?.status;
      if (mine) setSaved({ status: mine });
      await loadRegistrations();
    } catch {
      setActionError('actionError');
    } finally {
      setActionPending(false);
    }
  };

  const handleCancel = async () => {
    setActionPending(true);
    setActionError(null);
    try {
      const res = await authedFetch(`/api/events/${id}/register`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to cancel registration');
      setSaved({ status: null });
      await loadRegistrations();
    } catch {
      setActionError('actionError');
    } finally {
      setActionPending(false);
    }
  };

  if (isLoading) return <LoadingBlock className="min-h-[60vh]" />;

  // An event that was read stays on screen when a later read fails: the form over it holds text that is not saved yet.
  const errorStatus = (error as { status?: number } | undefined)?.status;
  if (!event || errorStatus === 404) {
    const unread = !!error && errorStatus !== 404;
    return (
      <div className="max-w-2xl mx-auto px-4 py-10">
        <EmptyState
          icon={AlertCircle}
          title={t(unread ? 'loadFailed' : 'notFound')}
          description={unread ? undefined : t('notFoundHint')}
          action={
            <Button variant="secondary" onClick={() => { if (unread) void mutate(); else router.back(); }}>
              {unread ? t('retry') : tc('back')}
            </Button>
          }
        />
      </div>
    );
  }

  const kindStyle = KIND_STYLES[event.kind] || KIND_STYLES.race;
  const waze = resolveWazeUrl(event);
  const maps = event.lat != null && event.lng != null ? googleMapsUrl({ lat: event.lat, lng: event.lng }) : null;
  const dateLabel = new Date(`${event.date}T00:00:00`).toLocaleDateString(dateLocale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const endDateLabel =
    event.end_date && event.end_date !== event.date
      ? new Date(`${event.end_date}T00:00:00`).toLocaleDateString(dateLocale, {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        })
      : null;
  const timeLabel = event.start_time ? event.start_time.slice(0, 5) : null;

  const registeredParticipants = registrations?.participants.filter((p) => p.status === 'registered') ?? [];

  return (
    <div className="max-w-3xl mx-auto px-4 py-4 sm:py-6 space-y-4">
      {/* Back */}
      <button
        onClick={() => router.back()}
        className="inline-flex items-center gap-1.5 min-h-[44px] px-2 -ms-2 text-sm text-ink-400 hover:text-ink-900 transition-colors"
      >
        {/* Same rule as the month arrows above: written as "back points
            backwards" and flipped by direction, rather than hardcoding the
            Hebrew glyph and pointing the wrong way in English. */}
        <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
        {tc('back')}
      </button>

      {/* Hero */}
      {event.cover_image_url && (
        <div className="relative mb-8">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={event.cover_image_url} alt="" className="w-full aspect-[16/9] object-cover rounded-2xl" />
          {event.logo_url && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={event.logo_url} alt="" className="absolute -bottom-6 start-4 h-14 w-14 rounded-xl bg-white object-contain p-1 shadow-md" />
          )}
        </div>
      )}
      <Card>
        {event.cancelled && (
          <span className="inline-block me-2 text-2xs font-bold px-2 py-0.5 rounded-md mb-2 bg-amber-100 text-amber-800">{t('statusCancelled')}</span>
        )}
        {event.status && event.status !== 'published' && (
          <span className="inline-block me-2 text-2xs font-bold px-2 py-0.5 rounded-md mb-2 bg-amber-100 text-amber-800">
            {t(event.status === 'draft' ? 'statusDraft' : 'statusScheduled')}
          </span>
        )}
        {event.has_pending && (isStaff ? (
          // Opens the step that publishes it. 44 px to press, the label itself stays small.
          <button type="button" onClick={() => setEditing('publish')} className="inline-flex min-h-[44px] items-center me-2 align-middle">
            <span className="text-2xs font-bold px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 underline">{t('pendingUpdate')}</span>
          </button>
        ) : (
          <span className="inline-block me-2 text-2xs font-bold px-2 py-0.5 rounded-md mb-2 bg-amber-100 text-amber-800">
            {t('pendingUpdate')}
          </span>
        ))}
        <span className={cn('inline-block text-2xs font-bold px-2 py-0.5 rounded-md mb-2', kindStyle.bg, kindStyle.text)}>
          {t(`kinds.${event.kind}`)}
        </span>
        <div className="flex items-start gap-2">
          <h1 className="min-w-0 flex-1 text-xl font-black text-ink-700" dir="auto">
            {event.name}
          </h1>
          {isStaff && (
            <button
              type="button"
              onClick={() => setEditing('form')}
              aria-label={t('edit')}
              className="shrink-0 -me-1 -mt-1 inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-400 active:bg-page"
            >
              <Pencil className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="mt-3 space-y-1.5">
          <div className="flex items-center gap-2 text-sm text-ink-500 flex-wrap">
            <Calendar className="h-4 w-4 text-ink-400 shrink-0" />
            <span>
              {dateLabel}
              {endDateLabel ? ` – ${endDateLabel}` : ''}
            </span>
            {timeLabel && (
              <span className="flex items-center gap-1.5 ms-1">
                <Clock className="h-4 w-4 text-ink-400 shrink-0" />
                <span className="tabular-nums">{timeLabel}</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-sm text-ink-500">
            <MapPin className="h-4 w-4 text-ink-400 shrink-0" />
            <span dir="auto">{event.location}</span>
          </div>
        </div>

        {event.description && (
          <p className="mt-4 text-sm text-ink-500 leading-relaxed" dir="auto">
            {event.description}
          </p>
        )}

        {/* Two links and not one: the club is split between the two apps, and the
            Waze deep-link opens Waze's *web* page for anyone who does not have it
            installed, which is a dead end on the morning of a race. Both are shown
            only when the event actually has coordinates. */}
        {(waze || maps) && (
          <div className="mt-2 flex flex-wrap items-center gap-x-4">
            {waze && (
              <a
                href={waze}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] items-center gap-2 text-sm font-bold text-brand-600 hover:text-brand-700 transition-colors"
              >
                <Navigation className="h-4 w-4" />
                {t('openInWaze')}
              </a>
            )}
            {maps && (
              <a
                href={maps}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] items-center gap-2 text-sm font-bold text-brand-600 hover:text-brand-700 transition-colors"
              >
                <MapPin className="h-4 w-4" />
                {t('openInMaps')}
              </a>
            )}
          </div>
        )}

        {live?.button && (
          <Link
            href={`/dashboard/race-live/${encodeURIComponent(event.id)}`}
            className="mt-3 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-brand text-base font-black text-white active:opacity-80"
            data-live-button={live.button}
          >
            <Radio className="h-5 w-5" />
            {t(live.button === 'live' ? 'watchLive' : 'liveResults')}
          </Link>
        )}
        {live?.button && isStaff && (
          <Link
            href={`/dashboard/race-day/${encodeURIComponent(event.id)}`}
            className="mt-2 flex min-h-[44px] w-full items-center justify-center rounded-xl border border-ink-300 text-[15px] font-bold text-ink-900 active:opacity-80"
          >
            {t('raceDayStatus')}
          </Link>
        )}
      </Card>

      {/* Time-trial leaderboard — race events only (hidden when there are no
          results). Was races/page.tsx-only before the races→Calendar merge. */}
      {event.kind === 'race' && <BenchmarkLeaderboard />}

      {/* Agenda */}
      {event.agenda && event.agenda.length > 0 && (
        <Card variant="muted">
          <div className="flex items-center gap-2 mb-3">
            <ListChecks className="h-4 w-4 text-brand-600" />
            <h2 className="text-sm font-bold text-ink-700">{t('agendaTitle')}</h2>
          </div>
          <ol className="space-y-2.5">
            {event.agenda.map((item, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="text-xs font-bold text-brand-600 tabular-nums shrink-0 w-12">{item.time}</span>
                <span className="text-sm text-ink-700 flex-1" dir="auto">
                  {item.title}
                </span>
              </li>
            ))}
          </ol>
        </Card>
      )}

      {/* Gear checklist */}
      {event.gear && event.gear.length > 0 && <GearChecklist items={event.gear} title={t('gearTitle')} />}

      {/* Participants + RSVP */}
      <Card variant="muted">
        <div className="flex items-center gap-2 mb-3">
          <Users className="h-4 w-4 text-brand-600" />
          <h2 className="text-sm font-bold text-ink-700">{t('participantsTitle')}</h2>
        </div>

        {registrationsLoading ? (
          <div className="flex justify-center py-4">
            <Spinner size={20} />
          </div>
        ) : unread ? (
          <LoadError onRetry={() => { setRegistrationsLoading(true); void loadRegistrations(); }} className="py-4" />
        ) : !registrations || registeredParticipants.length === 0 ? (
          <EmptyState title={t('noParticipants')} className="py-4" />
        ) : (
          <>
            <div className="flex items-center gap-1 mb-2">
              {/* "Who else is coming to this race" — the reason anybody looks at
                  these faces is to find out who, so each one is a link. Six 44px
                  faces side by side, not eight overlapping 32s: the overlap left
                  every face but the last a 24px sliver to tap, and six is what fits
                  the 375 card. The count below still says how many in total. */}
              {registeredParticipants.slice(0, 6).map((p) => (
                <div key={p.athleteId} title={p.name} className="rounded-full">
                  <AthleteLink athleteId={p.athleteId} name={p.name} className="block rounded-full">
                    <FeedAvatar name={p.name} url={p.avatarUrl} className="w-11 h-11" />
                  </AthleteLink>
                </div>
              ))}
            </div>
            <p className="text-xs text-ink-400">
              <span className="font-bold text-ink-700">{registrations.registeredCount}</span> {t('registeredLabel')}
              {registrations.waitlistCount > 0 && (
                <span className="text-band-3-ink font-semibold ms-2">
                  +{registrations.waitlistCount} {t('waitlistedLabel')}
                </span>
              )}
            </p>
          </>
        )}

        {/* Capacity bar — same visual convention as the dashboard's weekly-volume
            goal bar (thin track, rounded, brand-color fill). */}
        {registrationsFailed && !unread && !registrationsLoading && <PartialNote text={t('notRefreshed')} onRetry={() => void loadRegistrations()} />}

        {registrations?.capacity != null && (
          <div className="mt-3">
            <div className="w-full h-1.5 bg-page/50 rounded-full overflow-hidden">
              <div
                className={cn(
                  'h-full rounded-full transition-all',
                  registrations.registeredCount >= registrations.capacity ? 'bg-band-3' : 'bg-brand-600',
                )}
                style={{ width: `${Math.min(100, (registrations.registeredCount / registrations.capacity) * 100)}%` }}
              />
            </div>
            <p className="mt-1 text-2xs text-ink-400">
              {registrations.registeredCount}/{registrations.capacity} {t('registeredLabel')}
            </p>
          </div>
        )}

        {/* RSVP action — only rendered for real athlete accounts (coaches with
            no athlete row have nothing to register as). */}
        {athleteId && !registrationsLoading && !unread && (
          <div className="mt-4 pt-3 border-t border-page/40">
            {myStatus === 'registered' && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-accent-600/30 bg-accent-600/10 px-3 py-2.5">
                <span className="flex items-center gap-1.5 text-sm font-bold text-accent-900">
                  <CheckCircle2 className="h-4 w-4" /> {t('youAreRegistered')}
                </span>
                <Button variant="ghost" size="sm" onClick={handleCancel} disabled={actionPending}>
                  {actionPending ? <Spinner size={16} /> : t('cancelRegistration')}
                </Button>
              </div>
            )}
            {myStatus === 'waitlisted' && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-band-3/30 bg-band-3/10 px-3 py-2.5">
                <span className="flex items-center gap-1.5 text-sm font-bold text-band-3-ink">
                  <Clock className="h-4 w-4" /> {t('youAreWaitlisted')}
                </span>
                <Button variant="ghost" size="sm" onClick={handleCancel} disabled={actionPending}>
                  {actionPending ? <Spinner size={16} /> : t('cancelRegistration')}
                </Button>
              </div>
            )}
            {!myStatus && event.cancelled && <p className="text-sm text-ink-500">{t('rsvpCancelled')}</p>}
            {!myStatus && !event.cancelled && (
              <Button variant="primary" className="w-full" onClick={handleRegister} disabled={actionPending}>
                {actionPending ? <Spinner size={16} /> : t('registerCta')}
              </Button>
            )}
            {actionError && <p className="mt-2 text-xs text-accent-red text-center">{t(actionError)}</p>}
          </div>
        )}
      </Card>

      {/* FAQ */}
      {event.faqs && event.faqs.length > 0 && <FaqAccordion items={event.faqs} title={t('faqTitle')} />}

      {/* The same form the calendar creates events with, in edit mode. Mounted
          only while open; it reads the event itself, with the changes that wait. A delete sends the
          reader back to the calendar — there is no page left to stay on. */}
      {isStaff && editing && (
        <EventSheet
          key={event.id}
          open
          start={editing}
          onClose={() => setEditing(false)}
          // The places too: more of them are filled from the waiting list.
          onSaved={() => { void mutate(); void loadRegistrations(); }}
          onDeleted={() => router.replace('/dashboard/calendar')}
          event={{
            id: event.id,
            kind: event.kind,
            name: event.name,
            date: event.date,
            location: event.location,
            description: event.description,
            capacity: event.capacity,
            lat: event.lat,
            lng: event.lng,
            has_pending: event.has_pending,
          }}
        />
      )}
    </div>
  );
}

// ─── Gear checklist ─────────────────────────────────────────────────────────
// Tap-to-check is local-only (no persistence, no backend field for it) — a
// personal packing aid, not shared state, so it intentionally resets on
// revisit rather than inventing a new API/column for it.
function GearChecklist({ items, title }: { items: string[]; title: string }) {
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const toggle = (i: number) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  return (
    <Card variant="muted">
      <div className="flex items-center gap-2 mb-3">
        <Package className="h-4 w-4 text-brand-600" />
        <h2 className="text-sm font-bold text-ink-700">{title}</h2>
      </div>
      <InsetSection className="mb-0">
        {items.map((item, i) => {
          const isChecked = checked.has(i);
          return (
            <InsetRow
              key={i}
              label={item}
              onClick={() => toggle(i)}
              trailing={
                isChecked ? (
                  <CheckCircle2 className="h-4 w-4 text-accent-600 shrink-0" />
                ) : (
                  <Circle className="h-4 w-4 text-ink-400 shrink-0" />
                )
              }
            />
          );
        })}
      </InsetSection>
    </Card>
  );
}

// ─── FAQ accordion ──────────────────────────────────────────────────────────
// No accordion primitive exists elsewhere in the codebase (checked
// components/ and components/ui/) — this is a small local one, styled to
// match the app's other expand/collapse rows (e.g. the races list's
// tap-to-expand card in src/app/dashboard/races/page.tsx).
function FaqAccordion({ items, title }: { items: FaqItem[]; title: string }) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const toggle = (i: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  return (
    <Card variant="muted">
      <div className="flex items-center gap-2 mb-3">
        <HelpCircle className="h-4 w-4 text-brand-600" />
        <h2 className="text-sm font-bold text-ink-700">{title}</h2>
      </div>
      <InsetSection className="mb-0">
        {items.map((item, i) => {
          const isOpen = open.has(i);
          return (
            <Fragment key={i}>
              <InsetRow
                label={item.q}
                onClick={() => toggle(i)}
                trailing={<ChevronDown className={cn('h-4 w-4 text-ink-400 shrink-0 transition-transform', isOpen && 'rotate-180')} />}
              />
              {isOpen && (
                <div className="px-4 py-3 text-sm text-ink-500 leading-relaxed" dir="auto">
                  {item.a}
                </div>
              )}
            </Fragment>
          );
        })}
      </InsetSection>
    </Card>
  );
}
