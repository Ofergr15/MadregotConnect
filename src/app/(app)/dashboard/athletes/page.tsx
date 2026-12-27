'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  UserPlus, Copy, CheckCircle2, Wifi, WifiOff, Clock,
  Users as UsersIcon, Check, Mail, Trash2, ChevronDown,
  PauseCircle, PlayCircle, ArrowRightLeft, MessageCircle, UserMinus,
  Wrench, Search, Lock, Unlock, DoorOpen, User as UserIcon
} from 'lucide-react';
import { cn, getGroupChip, memberPackName } from '@/lib/utils';
import { apiHeaders, useApi } from '@/lib/api';
import { isProtectedEmail } from '@/lib/constants';
import { Skeleton, SkeletonCard, Sheet, ConfirmSheet, SegmentedControl, InsetSection, InsetRow, Card, Button, EmptyState, BigStat, SaveFailed, LoadError, PartialNote } from '@/components/ui';
import { useTranslations } from 'next-intl';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { PackMoveToast, PackSwitchSheet, usePackMove } from '@/components/packs/PackSwitch';
import { teammateHref } from '@/lib/athletes/profile-link';
import { maintenanceBlocks, type MaintenanceState } from '@/lib/maintenance-rule';
import { personMatches } from '@/lib/search/match';

interface Athlete {
  id: string;
  name: string;
  email: string;
  groupName: string | null;
  groupId: string | null;
  /** 'removed' = taken out of the club from the entry queue; history kept. */
  status: 'active' | 'invited' | 'paused' | 'disconnected' | 'removed';
  lastSynced: string | null;
  createdAt: string;
  dataSource?: 'garmin' | 'strava';
  hasGarmin?: boolean;
  hasStrava?: boolean;
  stravaEnabled?: boolean;
  onboardingStatus?: string | null;
}

interface Group {
  id: string;
  name: string;
  level?: 'fast' | 'medium' | 'slow';
  marathonGoal?: string;
}



export default function AthletesPage() {
  const t = useTranslations('athletes');
  const tc = useTranslations('common');
  // Cached via useApi (SWR) — revisiting this tab shows the last-known roster
  // instantly instead of a blank spinner, matching the fix already applied to
  // Home. Mutations call `mutateAthletes()` (a plain revalidate, no optimistic
  // patch) in place of the old manual re-fetch.
  const { data: athletesData, error: athletesError, isLoading: loading, mutate: mutateAthletes } = useApi<{ athletes: Athlete[] }>('/api/athletes');
  const { data: groupsData, error: groupsError, mutate: mutateGroups } = useApi<{ groups: Group[] }>('/api/groups');
  const athletes = athletesData?.athletes || [];
  const groups = groupsData?.groups || [];
  const [showInvite, setShowInvite] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteGroup, setInviteGroup] = useState('');
  const [groupPickerOpen, setGroupPickerOpen] = useState(false);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [publicLink, setPublicLink] = useState<string | null>(null);
  const [publicLinkCopied, setPublicLinkCopied] = useState(false);
  const [generatingPublicLink, setGeneratingPublicLink] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [inviteRemoved, setInviteRemoved] = useState(false);
  const tq = useTranslations('entryQueue');
  const [copied, setCopied] = useState(false);
  const [activeMenu, setActiveMenu] = useState<string | null>(null);
  const [moveModal, setMoveModal] = useState<{ athleteId: string; athleteName: string } | null>(null);
  const packMove = usePackMove(() => { void mutateAthletes(); });
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'active' | 'invited' | 'paused' | 'blocked'>('all');
  const [query, setQuery] = useState('');

  // Maintenance, on the roster. It is the only state on this screen that can make
  // a perfectly active member unable to open the app at all, and until now it was
  // invisible here: the switch lived in Settings and the allowlist was a text
  // field of addresses, so "why can't Dana get in" had no answer on the screen
  // that lists Dana. `allowlist` only comes back to an approver — so its absence,
  // not `maintenance`, is what decides whether any of this renders. Without it we
  // cannot tell who is exempt, and guessing would paint the whole club as blocked.
  const { data: maintenanceData, mutate: mutateMaintenance } =
    useApi<{ maintenance: boolean; allowlist?: string[] }>('/api/maintenance');
  const canSeeMaintenance = Array.isArray(maintenanceData?.allowlist);
  const maintenanceState: MaintenanceState = useMemo(
    () => ({ on: !!maintenanceData?.maintenance, allow: maintenanceData?.allowlist || [] }),
    [maintenanceData],
  );
  const [releasing, setReleasing] = useState<string | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  // Where the last change was not saved: said beside the button that was pressed.
  const [failedAt, setFailedAt] = useState<'menu' | 'window' | 'invite' | 'link' | null>(null);
  // The server's reason, when trying again can't help: they were never approved.
  const [approveFirst, setApproveFirst] = useState(false);

  // Same predicate the API gate uses (maintenance-rule.ts), given the handles this
  // screen has. Never the JWT address — a Strava login's is synthetic, so it can
  // match nothing; the id is the handle that always exists.
  const blockedByMaintenance = (athlete: Athlete) =>
    canSeeMaintenance
    && maintenanceBlocks({ athleteEmail: athlete.email, athleteId: athlete.id }, maintenanceState);

  /** Handles worth writing for one person: the id always, the address if it's real. */
  const handlesFor = (athlete: Athlete) =>
    [athlete.id, athlete.email]
      .map((h) => String(h || '').toLowerCase().trim())
      .filter((h) => h && !h.endsWith('.local'));

  const setMaintenanceAllow = async (allowlist: string[]) => {
    const res = await fetch('/api/maintenance', {
      method: 'PUT',
      headers: await bearerHeaders(),
      body: JSON.stringify({ allowlist }),
    });
    if (res.ok) mutateMaintenance();
    return res.ok;
  };

  const toggleMaintenanceFor = async (athlete: Athlete, release: boolean) => {
    setReleasing(athlete.id);
    setFailedAt(null);
    setApproveFirst(false);
    try {
      const handles = handlesFor(athlete);
      const next = release
        ? [...new Set([...maintenanceState.allow, ...handles])]
        : maintenanceState.allow.filter((entry) => !handles.includes(entry));
      if (await setMaintenanceAllow(next)) setActiveMenu(null);
      else setFailedAt('menu');
    } catch {
      setFailedAt('menu');
    } finally {
      setReleasing(null);
    }
  };

  const turnMaintenanceOff = async () => {
    setTurningOff(true);
    setFailedAt(null);
    try {
      const res = await fetch('/api/maintenance', {
        method: 'PUT',
        headers: await bearerHeaders(),
        body: JSON.stringify({ on: false }),
      });
      if (res.ok) mutateMaintenance();
      else setFailedAt('window');
    } catch {
      setFailedAt('window');
    } finally {
      setTurningOff(false);
    }
  };

  const createInvite = async () => {
    if (!inviteName.trim() || !inviteEmail.trim()) return;
    setSubmitting(true);
    setFailedAt(null);
    setInviteRemoved(false);
    try {
      const response = await fetch('/api/athletes', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ name: inviteName, email: inviteEmail, groupId: inviteGroup || undefined }),
      });
      const data = await response.json();
      if (response.ok) {
        setInviteLink(data.inviteLink);
        setInviteName('');
        setInviteEmail('');
        setInviteGroup('');
        mutateAthletes();
      } else if (data.code === 'removed_use_restore') setInviteRemoved(true);
      else setFailedAt('invite');
    } catch (error) {
      setFailedAt('invite');
      console.error('Failed to create invite:', error);
    } finally {
      setSubmitting(false);
    }
  };

  /** The watch source, or Strava on and off. The menu closes only when it was saved. */
  const saveSource = async (body: { athleteId: string; dataSource?: 'garmin' | 'strava'; stravaEnabled?: boolean }) => {
    setFailedAt(null);
    setApproveFirst(false);
    try {
      const res = await fetch('/api/admin/athlete-source', {
        method: 'PATCH',
        headers: await bearerHeaders(),
        body: JSON.stringify(body),
      });
      if (!res.ok) { setFailedAt('menu'); return; }
      mutateAthletes();
      setActiveMenu(null);
    } catch (error) {
      setFailedAt('menu');
      console.error('Failed to toggle source:', error);
    }
  };

  // A link that was started here comes back here (api/strava/callback), and a refusal used to look like nothing happened.
  const [stravaRefused, setStravaRefused] = useState<'stravaNotAllowed' | 'stravaNotConnected' | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (!q.has('strava')) return;
    if (q.get('strava') === 'error') setStravaRefused(q.get('reason') === 'not_allowed' ? 'stravaNotAllowed' : 'stravaNotConnected');
    // Said once: not again on a reload.
    window.history.replaceState(null, '', window.location.pathname);
  }, []);

  const connectStrava = async (athleteId: string) => {
    setStravaRefused(null);
    try {
      // Authenticated: the link branch of /api/strava is self-or-staff gated,
      // because its `state` decides whose athlete row the returning Strava
      // tokens get written onto.
      const res = await fetch(`/api/strava?athleteId=${athleteId}`, {
        headers: await apiHeaders(),
      });
      const data = await res.json();
      if (data.authUrl) {
        window.location.href = data.authUrl;
      } else {
        setStravaRefused(res.status === 403 ? 'stravaNotAllowed' : 'stravaNotConnected');
      }
    } catch (error) {
      setStravaRefused('stravaNotConnected');
      console.error('Failed to connect Strava:', error);
    }
  };

  const updateAthleteStatus = async (athleteId: string, status: string) => {
    setFailedAt(null);
    setApproveFirst(false);
    try {
      const res = await fetch('/api/athletes', {
        method: 'PUT',
        headers: await bearerHeaders(),
        body: JSON.stringify({ id: athleteId, status }),
      });
      if (!res.ok) {
        const answer = (await res.json().catch(() => ({}))) as { code?: string };
        setApproveFirst(answer.code === 'approve_first');
        setFailedAt('menu');
        return;
      }
      mutateAthletes();
      setActiveMenu(null);
    } catch (error) {
      setFailedAt('menu');
      console.error('Failed to update status:', error);
    }
  };

  const deleteAthlete = async (athleteId: string) => {
    try {
      const res = await fetch(`/api/athletes?id=${athleteId}`, { method: 'DELETE', headers: await bearerHeaders(false) });
      // A refusal used to look like nothing happening. With a `code` the server's text is for people.
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        setDeleteError(body.code && body.error ? body.error : t('deleteFailed'));
      }
      mutateAthletes();
      setConfirmDelete(null);
      setActiveMenu(null);
    } catch (error) {
      console.error('Failed to delete athlete:', error);
      setDeleteError(t('deleteFailed'));
    }
  };

  const copyLink = () => {
    if (inviteLink) {
      navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const generatePublicLink = async () => {
    setGeneratingPublicLink(true);
    setFailedAt(null);
    try {
      const response = await fetch('/api/athletes', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ publicLink: true }),
      });
      const data = await response.json();
      if (response.ok) {
        setPublicLink(data.inviteLink);
      } else setFailedAt('link');
    } catch (error) {
      setFailedAt('link');
      console.error('Failed to generate public link:', error);
    } finally {
      setGeneratingPublicLink(false);
    }
  };

  const copyPublicLink = () => {
    if (publicLink) {
      const message = `היי! 🏃‍♂️
הצטרפו למדרגות After 2KM ב-Garmin Connect!
חברו את השעון שלכם וקבלו את האימונים ישירות:
${publicLink}`;
      navigator.clipboard.writeText(message);
      setPublicLinkCopied(true);
      setTimeout(() => setPublicLinkCopied(false), 2000);
    }
  };

  const sharePublicLinkWhatsApp = () => {
    if (publicLink) {
      const message = `היי! 🏃‍♂️
הצטרפו למדרגות After 2KM ב-Garmin Connect!
חברו את השעון שלכם וקבלו את האימונים ישירות:
${publicLink}`;
      window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, '_blank');
    }
  };

  const shareViaWhatsApp = () => {
    if (inviteLink) {
      const message = `היי! 🏃‍♂️
הצטרפו למדרגות After 2KM ב-Garmin Connect.
לחצו על הלינק כדי לחבר את השעון ולקבל את האימונים ישירות:
${inviteLink}`;
      const encodedMessage = encodeURIComponent(message);
      window.open(`https://wa.me/?text=${encodedMessage}`, '_blank');
    }
  };

  const filteredAthletes = athletes.filter((a) => {
    // 22 members and no way to find one — every "where is X" ended in a scroll.
    const needle = query.trim().toLowerCase();
    // Hebrew finds the Latin name and back (lib/search/match) — "אלון", "Netanel".
    if (needle && !personMatches(a.name, needle, a.email)) return false;
    if (filter === 'all') return true;
    if (filter === 'blocked') return blockedByMaintenance(a);
    return a.status === filter;
  });

  const blockedCount = canSeeMaintenance ? athletes.filter(blockedByMaintenance).length : 0;

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'active':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-accent-600/20 text-accent-900 border border-accent-600/30">
            <Wifi className="h-3 w-3" /> {t('active')}
          </span>
        );
      case 'invited':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-band-3/20 text-band-3-ink border border-band-3/30">
            <Clock className="h-3 w-3" /> {t('invited')}
          </span>
        );
      // Its own badge rather than falling through to "disconnected", which would
      // read as a sync problem — the opposite of a deliberate removal.
      case 'removed':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-page text-ink-400 border border-page">
            <UserMinus className="h-3 w-3" /> {t('removed')}
          </span>
        );
      case 'paused':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-band-3/20 text-band-3-ink border border-band-3/30">
            <PauseCircle className="h-3 w-3" /> {t('paused')}
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-accent-red/20 text-accent-red-ink border border-accent-red/30">
            <WifiOff className="h-3 w-3" /> {t('disconnected')}
          </span>
        );
    }
  };

  // Not read is not "no athletes yet": no zeros, no "invite the first", and nothing to press but "try again".
  if (athletesError && !athletesData) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold">{t('title')}</h1>
        <LoadError onRetry={() => { void mutateAthletes(); }} />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto space-y-3">
        <Skeleton className="h-8 w-40 mb-4" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
          {[...Array(4)].map((_, i) => <SkeletonCard key={i} />)}
        </div>
        {[...Array(5)].map((_, i) => <Skeleton key={i} className="h-16 w-full rounded-xl" />)}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">{t('title')}</h1>
          <p className="text-ink-400 mt-1">{t('subtitle')}</p>
        </div>
        <Button variant="primary" onClick={() => { setShowInvite(true); setInviteLink(null); }}>
          <UserPlus className="h-4 w-4" />
          {t('inviteAthlete')}
        </Button>
      </div>

      {stravaRefused && <p role="alert" className="text-sm font-semibold text-accent-red">{t(stravaRefused)}</p>}

      {/* Maintenance banner — the club is closed and this is the screen where you
          find out who that hurts, with the switch right here instead of buried in
          Settings. Shown only to an approver, who is the only caller that gets an
          allowlist back and the only one allowed to write it. */}
      {canSeeMaintenance && maintenanceState.on && (
        <Card variant="solid" className="border border-accent-red/40 bg-accent-red/5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="shrink-0 w-9 h-9 rounded-full bg-accent-red/15 flex items-center justify-center">
                <Wrench className="h-4 w-4 text-accent-red" />
              </span>
              <div>
                <p className="font-semibold text-accent-red">{t('maintenanceOn')}</p>
                <p className="text-sm text-ink-400 mt-0.5">
                  {t('maintenanceBlockedCount', { count: blockedCount })}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {/* The roster can release one person, but the queue is where their
                  whole state is — approval, last entry, watch, notifications —
                  and where approving also lets them past the window. */}
              <Link href="/dashboard/entry-queue">
                <Button variant="secondary">
                  <DoorOpen className="h-4 w-4" />
                  {t('maintenanceOpenQueue')}
                </Button>
              </Link>
              <Button variant="primary" onClick={turnMaintenanceOff} disabled={turningOff}>
                <Wrench className="h-4 w-4" />
                {turningOff ? t('maintenanceTurningOff') : t('maintenanceTurnOff')}
              </Button>
              {failedAt === 'window' && <SaveFailed className="self-center" />}
            </div>
          </div>
        </Card>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4">
        <Card variant="solid">
          <BigStat value={athletes.filter(a => a.status === 'active').length} label={t('active')} />
        </Card>
        <Card variant="solid">
          <BigStat value={athletes.filter(a => a.status === 'invited').length} label={t('invited')} />
        </Card>
        <Card variant="solid">
          <BigStat value={athletes.filter(a => a.status === 'paused').length} label={t('paused')} />
        </Card>
        <Card variant="solid">
          <BigStat value={athletes.length} label={t('total')} />
        </Card>
      </div>

      {/* Filter tabs */}
      <div className="flex flex-wrap items-center gap-3">
      <SegmentedControl
        value={filter}
        onChange={setFilter}
        options={(maintenanceState.on && canSeeMaintenance
          ? (['all', 'active', 'invited', 'paused', 'blocked'] as const)
          : (['all', 'active', 'invited', 'paused'] as const)
        ).map((tab) => ({
          value: tab,
          // `t(tab)`, not the raw key: these chips rendered as "all (22) /
          // active (21) / invited (1) / paused (0)" — four English words in the
          // middle of a Hebrew page, directly under the stat blocks that already
          // say פעיל / הוזמן / מושהה. The keys existed; the interpolation just
          // never went through the translator.
          label: `${t(tab)} (${
            tab === 'all'
              ? athletes.length
              : tab === 'blocked'
                ? blockedCount
                : athletes.filter((a) => a.status === tab).length
          })`,
        }))}
        /* Full width on a phone, natural width from `sm` up. Sharing the row with
           the 200px-minimum search box left four segments 54px each and "מושהה (1)"
           needs 65 — the control cannot widen on its own (it clips by design), so
           what has to give is the row: the search box wraps underneath instead. */
        className="w-full sm:w-fit"
      />

        {/* Search — a roster this size was scroll-only until now. */}
        <label className="relative flex-1 min-w-[200px]">
          <Search className="absolute top-1/2 -translate-y-1/2 start-3 h-4 w-4 text-ink-400 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('searchPlaceholder')}
            /* The `<label>` around this is a positioning wrapper with no text in it,
               so the placeholder was the only name this field had — and a placeholder
               disappears the moment anyone types. */
            aria-label={t('searchPlaceholder')}
            className="w-full bg-card border border-page rounded-full ps-9 pe-4 py-2.5 min-h-[44px] text-[15px] focus:outline-none focus:ring-2 focus:ring-brand-600"
          />
        </label>
      </div>

      {/* Invite Form — a bottom sheet like every other transient/task flow on
          this page (action menu, move-to-group, delete confirm), instead of
          an inline panel that used to expand the page flow. */}
      <Sheet
        open={showInvite}
        onOpenChange={(o) => { setShowInvite(o); if (!o) { setInviteLink(null); setInviteGroup(''); } }}
        title={t('inviteNewAthlete')}
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
              placeholder={t('athleteName')}
              className="bg-page border border-page rounded-lg px-4 py-2.5 min-h-[44px] focus:outline-none focus:ring-2 focus:ring-brand-600"
            />
            <input
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder={t('emailAddress')}
              type="email"
              className="bg-page border border-page rounded-lg px-4 py-2.5 min-h-[44px] focus:outline-none focus:ring-2 focus:ring-brand-600"
            />
            {/* Group picker — tapping opens a Sheet of InsetRow options,
                same "pick one from a list" pattern as everywhere else in the
                app, instead of a native <select>. */}
            <button
              type="button"
              onClick={() => setGroupPickerOpen(true)}
              className="bg-page border border-page rounded-lg px-4 py-2.5 min-h-[44px] flex items-center justify-between gap-2 text-start hover:border-ink-300 transition-colors"
            >
              <span className={cn('truncate', inviteGroup ? 'text-ink-700' : 'text-ink-400')}>
                {inviteGroup ? groups.find((g) => g.id === inviteGroup)?.name : t('noGroup')}
              </span>
              <ChevronDown className="h-4 w-4 text-ink-400 shrink-0" />
            </button>
          </div>
          {failedAt === 'invite' && <SaveFailed action />}
          <Button variant="primary" className="w-full" onClick={createInvite} disabled={submitting || !inviteName.trim() || !inviteEmail.trim()}>
            <Mail className="h-4 w-4" />
            {submitting ? t('generating') : t('generateInviteLink')}
          </Button>
          {inviteRemoved && <p role="alert" className="text-sm text-accent-red">{tq('removeDone')}</p>}
          {inviteLink && (
            <div className="bg-page/50 rounded-lg p-4 space-y-3">
              <div className="flex items-center gap-2 text-accent-900 text-sm font-medium">
                <CheckCircle2 className="h-4 w-4" />
                {t('invitationCreated')}
              </div>
              <div className="flex items-center gap-2">
                <input value={inviteLink} readOnly className="flex-1 bg-page border border-ink-300 rounded-lg px-4 py-2 text-sm" />
                <Button variant="secondary" onClick={copyLink} className={copied ? 'bg-accent-600 hover:opacity-90' : undefined}>
                  {copied ? <><Check className="h-4 w-4" />{tc('copied')}</> : <><Copy className="h-4 w-4" />{tc('copy')}</>}
                </Button>
                <Button variant="secondary" onClick={shareViaWhatsApp} className="bg-[#25D366] hover:bg-[#20BA59]" title="Share via WhatsApp">
                  <MessageCircle className="h-4 w-4" />
                  {t('whatsApp')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </Sheet>

      {/* Group picker Sheet for the invite form above. */}
      <Sheet open={groupPickerOpen} onOpenChange={setGroupPickerOpen} title={t('group')}>
        {groupsError && !groupsData && <PartialNote onRetry={() => { void mutateGroups(); }} />}
        <InsetSection>
          <InsetRow
            label={t('noGroup')}
            trailing={!inviteGroup ? <Check className="h-4 w-4 text-brand-600" /> : undefined}
            onClick={() => { setInviteGroup(''); setGroupPickerOpen(false); }}
          />
          {groups.map((g) => (
            <InsetRow
              key={g.id}
              icon={UsersIcon}
              label={memberPackName(g.name)}
              trailing={inviteGroup === g.id ? <Check className="h-4 w-4 text-brand-600" /> : undefined}
              onClick={() => { setInviteGroup(g.id); setGroupPickerOpen(false); }}
            />
          ))}
        </InsetSection>
      </Sheet>

      {/* Public Invite Link - for WhatsApp Group */}
      <Card variant="solid">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="font-semibold">{t('publicInviteLink')}</h3>
            <p className="text-sm text-ink-400 mt-1">
              {t('publicInviteDesc')}
            </p>
            {failedAt === 'link' && <SaveFailed action className="mt-1" />}
          </div>
          {!publicLink && (
            <Button variant="primary" onClick={generatePublicLink} disabled={generatingPublicLink}>
              <UserPlus className="h-4 w-4" />
              {generatingPublicLink ? t('generating') : t('generateLink')}
            </Button>
          )}
        </div>
        {publicLink && (
          <div className="bg-page/50 rounded-lg p-4 space-y-3">
            <div className="flex items-center gap-2">
              <input value={publicLink} readOnly className="flex-1 bg-page border border-ink-300 rounded-lg px-4 py-2 text-sm" />
              <Button variant="secondary" onClick={copyPublicLink} className={publicLinkCopied ? 'bg-accent-600 hover:opacity-90' : undefined}>
                {publicLinkCopied ? <><Check className="h-4 w-4" />{tc('copied')}</> : <><Copy className="h-4 w-4" />{tc('copy')}</>}
              </Button>
              <Button variant="secondary" onClick={sharePublicLinkWhatsApp} className="bg-[#25D366] hover:bg-[#20BA59]">
                <MessageCircle className="h-4 w-4" />
                {t('whatsApp')}
              </Button>
            </div>
            <p className="text-xs text-ink-400">
              {t('publicLinkNote')}
            </p>
          </div>
        )}
      </Card>

      {/* Athletes Roster — one native-styled list at every viewport width
          (was a raw HTML <table> on md+ and a separately hand-rolled card
          list below md, two renderers to keep in sync). Tapping a row opens
          the same action sheet the old "..." button opened. */}
      {filteredAthletes.length > 0 ? (
        // Desktop: two columns of the same rows — the 1px gap over bg-page draws
        // the separators the phone's divide-y draws. Below md nothing changes.
        <InsetSection listClassName="md:grid md:grid-cols-2 md:gap-px md:divide-y-0 md:bg-page md:[&>*:last-child:nth-child(odd)]:col-span-2">
          {filteredAthletes.map((athlete) => {
            const initials = athlete.name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2);
            const groupStyle = getGroupChip(athlete.groupName);
            return (
              <button
                key={athlete.id}
                onClick={() => setActiveMenu(athlete.id)}
                className="w-full text-start active:bg-page/40 transition-colors md:bg-card"
              >
                <div className="flex items-center gap-3 px-4 py-3 min-h-[52px]">
                  <span className="shrink-0 w-9 h-9 rounded-full bg-brand-600/20 flex items-center justify-center">
                    <span className="text-brand-600 font-semibold text-xs">{initials}</span>
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-medium text-ink-700 truncate" dir="auto">{athlete.name}</span>
                    <span className="block text-xs text-ink-400 truncate">{athlete.email}</span>
                    {(athlete.groupName || athlete.hasGarmin || athlete.hasStrava) && (
                      <span className="flex flex-wrap items-center gap-1 mt-1">
                        {athlete.groupName && (
                          <span className={cn('inline-flex items-center px-1.5 py-0.5 rounded text-2xs font-medium', groupStyle?.bg, groupStyle?.text)}>
                            {memberPackName(athlete.groupName)}
                          </span>
                        )}
                        {athlete.hasGarmin && <span className="text-2xs font-bold px-1.5 py-0.5 rounded bg-accent-600/15 text-accent-900">Garmin</span>}
                        {athlete.hasStrava && <span className="text-2xs font-bold px-1.5 py-0.5 rounded bg-band-3/15 text-band-3-ink">Strava</span>}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 flex items-center gap-1.5">
                    {blockedByMaintenance(athlete) && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-2xs font-semibold bg-accent-red/15 text-accent-red border border-accent-red/30">
                        <Lock className="h-3 w-3" /> {t('maintenanceBlockedBadge')}
                      </span>
                    )}
                    {canSeeMaintenance && maintenanceState.on && !blockedByMaintenance(athlete) && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-2xs font-semibold bg-accent-600/15 text-accent-900 border border-accent-600/30">
                        <Unlock className="h-3 w-3" /> {t('maintenanceAllowedBadge')}
                      </span>
                    )}
                    {getStatusBadge(athlete.status)}
                  </span>
                </div>
              </button>
            );
          })}
        </InsetSection>
      ) : (
        <EmptyState
          icon={UsersIcon}
          title={t('noAthletes')}
          description={query.trim() ? t('noSearchMatches') : filter !== 'all' ? t('noAthletesStatus') : t('inviteFirst')}
        />
      )}

      {/* Athlete actions — one shared sheet, opened from either the desktop
          table row or the mobile card (was two separate absolute-positioned
          dropdowns, the classic desktop-menu tell). */}
      <Sheet
        open={!!activeMenu}
        onOpenChange={(o) => { if (!o) { setActiveMenu(null); setFailedAt(null); setApproveFirst(false); } }}
        title={athletes.find((a) => a.id === activeMenu)?.name}
      >
        {(() => {
          const athlete = athletes.find((a) => a.id === activeMenu);
          if (!athlete) return null;
          return (
            <>
            {failedAt === 'menu' && <SaveFailed className="px-4 pb-2" text={approveFirst ? t('approveFirst') : undefined} />}
            <InsetSection>
              {/* The roster row itself cannot be the link: it is a <button> that
                  opens this sheet, and an <a> inside a <button> is invalid markup
                  that browsers un-nest — one of the two targets dies silently. So
                  the profile is the FIRST action in the sheet the row already
                  opens, which is also where the academy's MemberSheet puts it. */}
              <InsetRow
                icon={UserIcon}
                iconBg="bg-ink-300"
                label={tc('viewProfile')}
                href={teammateHref(athlete.id) ?? undefined}
              />
              <InsetRow
                icon={ArrowRightLeft}
                iconBg="bg-brand-600"
                label={t('moveToGroup')}
                onClick={() => { setMoveModal({ athleteId: athlete.id, athleteName: athlete.name }); setActiveMenu(null); }}
              />
              {athlete.status === 'active' ? (
                <InsetRow
                  icon={PauseCircle}
                  iconBg="bg-band-3"
                  label={t('pause')}
                  onClick={() => updateAthleteStatus(athlete.id, 'paused')}
                />
              ) : athlete.status === 'paused' ? (
                <InsetRow
                  icon={PlayCircle}
                  iconBg="bg-accent-600"
                  label={t('reactivate')}
                  onClick={() => updateAthleteStatus(athlete.id, 'active')}
                />
              ) : null}
              {/* Let them in, or shut them back out, without leaving the roster.
                  Writes the athlete ID (plus a real address if the row has one),
                  because the allowlist is matched against handles and an id is the
                  only one every member is guaranteed to have. */}
              {canSeeMaintenance && maintenanceState.on && (
                blockedByMaintenance(athlete) ? (
                  <InsetRow
                    icon={Unlock}
                    iconBg="bg-accent-600"
                    label={releasing === athlete.id ? t('maintenanceSaving') : t('maintenanceRelease')}
                    onClick={() => toggleMaintenanceFor(athlete, true)}
                  />
                ) : (
                  <InsetRow
                    icon={Lock}
                    iconBg="bg-accent-red"
                    label={releasing === athlete.id ? t('maintenanceSaving') : t('maintenanceBlock')}
                    onClick={() => toggleMaintenanceFor(athlete, false)}
                  />
                )
              )}
              <InsetRow
                icon={Wifi}
                iconBg="bg-band-3"
                label={athlete.stravaEnabled ? t('disableStrava') : t('enableStrava')}
                onClick={() => void saveSource({ athleteId: athlete.id, stravaEnabled: !athlete.stravaEnabled })}
              />
              {athlete.hasStrava && (
                <InsetRow
                  icon={ArrowRightLeft}
                  iconBg="bg-band-3"
                  label={athlete.dataSource === 'strava' ? t('switchToGarmin') : t('switchToStrava')}
                  onClick={() => void saveSource({ athleteId: athlete.id, dataSource: athlete.dataSource === 'strava' ? 'garmin' : 'strava' })}
                />
              )}
              {!isProtectedEmail(athlete.email) && (
                <InsetRow
                  icon={Trash2}
                  iconBg="bg-accent-red"
                  label={tc('delete')}
                  danger
                  onClick={() => { setConfirmDelete({ id: athlete.id, name: athlete.name }); setActiveMenu(null); }}
                />
              )}
            </InsetSection>
            </>
          );
        })()}
      </Sheet>

      {/* Move to another pack — the shared pack sheet (components/packs/PackSwitch). */}
      {/* The packs were not read: no move is offered, and nobody is called "without a pack". */}
      <Sheet open={!!moveModal && !groupsData} onOpenChange={(o) => { if (!o) setMoveModal(null); }} title={t('moveToGroup')}>
        {groupsError ? <LoadError onRetry={() => { void mutateGroups(); }} /> : <Skeleton className="mb-4 h-24 w-full rounded-xl" />}
      </Sheet>
      <PackSwitchSheet
        open={!!moveModal && !!groupsData}
        onOpenChange={(o) => { if (!o) setMoveModal(null); }}
        person={moveModal ? (() => {
          const a = athletes.find(x => x.id === moveModal.athleteId);
          return { id: moveModal.athleteId, name: moveModal.athleteName, groupId: a?.groupId ?? null };
        })() : null}
        groups={groups}
        onMove={(m) => { setMoveModal(null); setActiveMenu(null); packMove.move(m); }}
      />
      <PackMoveToast
        pending={packMove.pending}
        failed={packMove.failed}
        groups={groups}
        onUndo={packMove.undo}
        onDismiss={packMove.dismissFailed}
      />

      <Sheet open={!!deleteError} onOpenChange={(o) => { if (!o) setDeleteError(null); }} title={t('deleteAthlete')}>
        <p role="alert" dir="auto" className="px-2 pb-4 text-center text-sm text-accent-red">{deleteError}</p>
        <Button className="w-full" onClick={() => setDeleteError(null)}>{tc('close')}</Button>
      </Sheet>

      {/* Delete Confirmation */}
      <ConfirmSheet
        open={!!confirmDelete}
        onOpenChange={(o) => { if (!o) setConfirmDelete(null); }}
        title={t('deleteAthlete')}
        description={confirmDelete ? t('deleteConfirm', { name: confirmDelete.name }) : undefined}
        confirmLabel={tc('delete')}
        cancelLabel={tc('cancel')}
        onConfirm={() => { if (confirmDelete) deleteAthlete(confirmDelete.id); }}
      />
    </div>
  );
}
