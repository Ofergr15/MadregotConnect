'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  Wrench, Search, Lock, Unlock, Bell, BellOff, Watch, Activity,
  CheckCircle2, UserCheck, ChevronLeft, Users as UsersIcon,
  UserPlus, Mail, Smartphone, AlertTriangle, HelpCircle,
  UserMinus, RotateCcw, Trash2, ShieldAlert, FileClock, GraduationCap,
} from 'lucide-react';
import { cn, getGroupChip, groupDisplayName, memberPackName } from '@/lib/utils';
import { useApi } from '@/lib/api';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { approvalWhatsAppText } from '@/lib/install/flag';
import { mailNotSentKey, requestMail, type MailNotSentKey, type RequestMail } from '@/lib/onboarding/approve-mail';
import { approveRefusal, type ApproveRefusal } from '@/lib/academy/approve-refusal';
import { ToAcademySheet } from '@/components/admin/ToAcademySheet';
import { ApproveRefused } from '@/components/admin/ApproveRefused';
import { Button, Card, EmptyState, Skeleton, SaveFailed } from '@/components/ui';
import { AthleteLink } from '@/components/AthleteLink';
import { SignupResults } from '@/components/admin/SignupResults';
import { RejectRequestSheet, reasonField } from '@/components/admin/RejectRequestSheet';
import type { RejectReason } from '@/lib/signup-decisions';
import { teammateHref } from '@/lib/athletes/profile-link';
import { personMatches } from '@/lib/search/match';
import {
  FLOW_GROUPS,
  FLOW_STEPS,
  flowFunnel,
  flowGroup,
  GROUP_OF_STEP,
  memberFlow,
  memberGaps,
  type EntryQueueMember,
  type FlowGroup,
  type FlowStep,
  type PendingSignupRequest,
} from '@/lib/admin/entry-queue';

// ═════════════════════════════════════════════════════════════════════════════
// "מחכים להיכנס" — the entry queue, as the flow somebody actually walks.
//
// One card per person who isn't all the way in, showing the SIX steps between
// signing up and being a working member, which of them they've passed, and the one
// that is stopping them right now — plus the one action that moves it.
//
// WHAT THIS REPLACED, and why. The screen used to show a row of five or six
// independent chips per person ("לא נכנס מעולם", "אין שעון", "הגדרה 0/5", …). Every
// fact was there and the ORDER wasn't, so reading a card meant reconstructing the
// sequence in your head, and two very different people looked identical: the member
// who never once tried to log in, and the member who logged in successfully and
// whose session was eaten by iOS's in-app browser sheet (migration 082). The first
// needs a reminder; the second needs to be told to reopen the app from its icon. A
// chip that says "לא נכנס מעולם" for both is worse than useless.
//
// So: `memberFlow()` in lib/admin/entry-queue orders the same facts, names the one
// blocking step, and the funnel at the top counts how far the club as a whole gets.
// The step evidence is all server-resolved — approval and the maintenance window
// (both doors), `auth.users` for "did they ever start", `last_seen_at` for "did they
// arrive", credentials for the watch, the scored setup tasks for the profile.
//
// The button still does both doors at once: POST /api/admin/approve approves AND
// takes them off the maintenance block (see lib/maintenance-release.ts).
// ═════════════════════════════════════════════════════════════════════════════

interface QueueResponse {
  maintenance: boolean;
  canApprove: boolean;
  /** Admin only, and separately from canApprove — see the remove route's header. */
  canRemove?: boolean;
  /** May let a request into the academy instead: approves, and manages the academy. */
  managesAcademy?: boolean;
  members: EntryQueueMember[];
  /** /register applicants with no athlete row yet — see PendingSignupRequest. */
  orphanRequests?: PendingSignupRequest[];
  groups?: Array<{ id: string; name: string }>;
}

/**
 * The list's filter: one group, everybody, or the people taken out of the club.
 *
 * 'removed' is deliberately a filter and not a group: those people are not on the
 * flow at all — they aren't walking it — and mixing them into 'mine' would show a
 * removed member as somebody stuck at signing up, which is the opposite of true.
 * It exists so the soft removal is REVERSIBLE from the same screen that did it; a
 * removal you can't find again is a delete with extra steps.
 */
type Filter = FlowGroup | 'all' | 'removed';

/** Deep links from Coach Tools predate the flow; keep them landing sensibly. */
const LEGACY_BUCKET: Record<string, Filter> = {
  waiting: 'mine',
  stuck: 'login',
  ready: 'ready',
  all: 'all',
};

/**
 * The funnel's colours: ONE hue for the journey, green only at the finish.
 *
 * Six different colours for six steps of a single journey is what the first cut
 * did, and it read as six unrelated categories — the eye hunts for what "orange"
 * means instead of comparing lengths, which is the only comparison on the card.
 * The bars are one blue, the last is green because finishing is different in kind,
 * and the alarm lives in the red drop-off number where it can be read as a number.
 */
const STEP_FILL: Record<FlowStep, string> = {
  signedUp: 'bg-brand-600',
  approved: 'bg-brand-600',
  loginStarted: 'bg-brand-600',
  loggedIn: 'bg-brand-600',
  watch: 'bg-brand-600',
  profile: 'bg-accent-600',
};

const STEP_ICON: Record<FlowStep, React.ComponentType<{ className?: string }>> = {
  signedUp: UserPlus,
  approved: Unlock,
  loginStarted: Smartphone,
  loggedIn: CheckCircle2,
  watch: Watch,
  profile: UserCheck,
};

export default function EntryQueuePage() {
  const t = useTranslations('entryQueue');
  const tp = useTranslations('people');
  const { data, error: loadError, isLoading, mutate } = useApi<QueueResponse>('/api/admin/entry-queue', undefined, { patientFirstLoad: true });
  // The allowlist comes back only to an approver, and it is what "shut them back
  // out" needs to write. Its absence — not `maintenance` — is what hides that
  // action, exactly as on the roster.
  const { data: maintenanceData, mutate: mutateMaintenance } =
    useApi<{ maintenance: boolean; allowlist?: string[] }>('/api/maintenance');
  const allowlist = maintenanceData?.allowlist;
  const canEditAllowlist = Array.isArray(allowlist);

  const searchParams = useSearchParams();
  // null = "haven't chosen", which resolves to 'mine' when somebody is waiting on
  // the coach and to 'all' when nobody is. Landing on an empty list because the
  // default filter happened to be empty is a dead end, and it was the first thing
  // this screen did every time the queue was clear.
  const [chosenFilter, setFilter] = useState<Filter | null>(() => {
    const at = searchParams.get('at');
    if (at && ([...FLOW_GROUPS, 'all', 'removed'] as string[]).includes(at)) return at as Filter;
    return LEGACY_BUCKET[searchParams.get('bucket') || ''] || null;
  });
  // ?q= — opened from the joining funnel with this person's name already searched.
  const [query, setQuery] = useState(() => searchParams.get('q') || '');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  // A closed window or a shut-out that was not saved: the person's id, or 'off' for the window itself.
  const [accessFailed, setAccessFailed] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<{
    sent: number;
    emailed: number;
    unreachable: number;
    failed: number;
    already?: number;
  } | null>(null);
  // A /register applicant has no דבוקה until somebody picks one, and approving
  // without one is a 400 from the API — so the choice lives on their card.
  const [orphanGroup, setOrphanGroup] = useState<Record<string, string>>({});
  const [declining, setDeclining] = useState<PendingSignupRequest | null>(null);
  // …and what the answer to an approval says about the mail to them.
  // Asked for a pack of the club, and goes to the academy instead: only for whoever may approve and manages the academy.
  const [toAcademy, setToAcademy] = useState<PendingSignupRequest | null>(null);
  const [nowInAcademy, setNowInAcademy] = useState<Array<{ id: string; who: string; coach: string | null; pack: string | null; mailed: boolean }>>([]);
  const [orphanMail, setOrphanMail] = useState<Record<string, RequestMail>>({});
  const [orphanResult, setOrphanResult] = useState<Record<string, 'approved' | 'rejected' | 'changed' | 'failed' | null>>({});
  // People approved on this visit, with their link: the card itself leaves the list
  // the moment it is approved, and "send it on WhatsApp" is the next thing to do.
  const [justApproved, setJustApproved] = useState<Array<{ id: string; email: string; url: string; groupName: string | null; fullName: string | null; whatsapp: string | null; mail: RequestMail }>>([]);
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  // Per-person outcome of a reminder: sent, sent-but-nowhere-to-land, or failed.
  const [nudged, setNudged] = useState<Record<string, 'sent' | 'emailed' | 'unreachable' | 'failed' | null>>({});
  // What the last "let in" did: both doors, or only the approval because the club
  // was already open. Two different facts, and the admin has to be able to tell.
  const [letInResult, setLetInResult] = useState<Record<string, 'released' | 'approved' | 'failed' | null>>({});
  // Refused with a reason.
  const [orphanRefused, setOrphanRefused] = useState<Record<string, ApproveRefusal | null>>({});
  const [letInRefused, setLetInRefused] = useState<Record<string, ApproveRefusal | null>>({});
  // Let in, but the mail that says so did not go: whoever approved is the only one who can tell them.
  const [letInMailFailed, setLetInMailFailed] = useState<Record<string, MailNotSentKey | null>>({});
  // Ending a membership asks twice. Not a browser confirm(): this is a phone, the
  // buttons are 44px apart, and the second tap has to be a different-looking button
  // in a different place — not the same spot the first tap was in.
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [removeRefusal, setRemoveRefusal] = useState<Record<string, string>>({});
  const [removeResult, setRemoveResult] = useState<Record<string, 'removed' | 'restored' | 'waiting' | 'failed' | null>>({});

  const allMembers = useMemo(() => data?.members || [], [data]);
  // Two lists, and everything below the split is about the first one. A removed
  // member is not on the flow, so they are out of the funnel, the group counts, the
  // bulk reminder and the search results — they have their own filter.
  const members = useMemo(() => allMembers.filter((m) => !m.removed), [allMembers]);
  const removedMembers = useMemo(() => allMembers.filter((m) => m.removed), [allMembers]);
  const maintenanceOn = !!data?.maintenance;
  const canApprove = !!data?.canApprove;
  const canRemove = !!data?.canRemove;
  const managesAcademy = !!data?.managesAcademy;

  const orphans = useMemo(() => data?.orphanRequests || [], [data]);
  const groups = useMemo(() => data?.groups || [], [data]);

  /** Every member's flow, computed once — the card, the counts and the sort. */
  const flows = useMemo(
    () => new Map(members.map((m) => [m.id, memberFlow(m)] as const)),
    [members],
  );
  const groupOf = useMemo(
    () => new Map(members.map((m) => [m.id, flowGroup(m)] as const)),
    [members],
  );

  // An orphan request is a person waiting on a decision, so it counts as one — in
  // the funnel, in the groups and in the headline. Anything less and the screen
  // says "nobody is waiting" while somebody is.
  const counts = useMemo(() => {
    const out = { mine: 0, academy: 0, login: 0, watch: 0, profile: 0, ready: 0, all: 0, removed: 0 } as Record<Filter, number>;
    for (const m of members) out[groupOf.get(m.id)!] += 1;
    out.mine += orphans.length;
    out.all = members.length + orphans.length;
    out.removed = removedMembers.length;
    return out;
  }, [members, orphans, groupOf, removedMembers]);

  /** The funnel: "signed up 25 → approved 23 → …". Orphans stop at step one. */
  const funnel = useMemo(() => {
    const f = flowFunnel(members);
    return { ...f, signedUp: f.signedUp + orphans.length };
  }, [members, orphans]);

  const filter: Filter = chosenFilter ?? (counts.mine > 0 ? 'mine' : 'all');

  const needle = query.trim().toLowerCase();
  const visible = members.filter((m) => {
    if (needle && !personMatches(m.name, needle, m.email)) return false;
    // A search looks at everybody, whichever group is chosen: somebody let in yesterday is no longer among the waiting.
    return !!needle || filter === 'all' || groupOf.get(m.id) === filter;
  });

  const visibleOrphans = orphans.filter(
    (r) => (needle ? personMatches(r.fullName, needle, r.email) : filter === 'mine' || filter === 'all'),
  );

  /** Only under their own filter, or found by a search: never mixed into a list of people getting in. */
  const visibleRemoved =
    filter === 'removed' || needle
      ? removedMembers.filter((m) => !needle || personMatches(m.name, needle, m.email))
      : [];

  /** Listed below by this screen itself, so the wider search under the box does not say them twice. */
  const shownIds = new Set([...visible, ...visibleRemoved, ...visibleOrphans].map((x) => x.id));

  /** The bulk target: everybody in view the app can still be nudged about. */
  const nudgeable = visible.filter((m) => {
    const g = groupOf.get(m.id);
    if (filter !== 'all' && g !== filter) return false;
    return g === 'login' || g === 'watch' || g === 'profile';
  });

  /**
   * Approve + release, in one request. Both doors, one tap.
   *
   * The response says which doors it actually opened, and that gets shown: a
   * release you can't see is a release nobody believes happened.
   */
  const letIn = async (member: EntryQueueMember) => {
    setBusyId(member.id);
    setLetInResult((prev) => ({ ...prev, [member.id]: null }));
    setLetInRefused((prev) => ({ ...prev, [member.id]: null }));
    try {
      const res = await fetch('/api/admin/approve', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ athleteId: member.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        setLetInMailFailed((prev) => ({ ...prev, [member.id]: mailNotSentKey(body) }));
        setLetInResult((prev) => ({ ...prev, [member.id]: body.released ? 'released' : 'approved' }));
        mutate();
        mutateMaintenance();
      } else {
        setLetInRefused((prev) => ({ ...prev, [member.id]: approveRefusal(res.status, body) }));
        setLetInResult((prev) => ({ ...prev, [member.id]: 'failed' }));
      }
    } catch {
      setLetInResult((prev) => ({ ...prev, [member.id]: 'failed' }));
    } finally {
      setBusyId(null);
    }
  };

  /**
   * The nudge for somebody nothing is holding out who hasn't finished. Push when
   * there is a subscription, email when there isn't — so the result names the
   * channel rather than just ticking. A tick that means "we tried" is the thing
   * this screen was built to stop.
   */
  const nudge = async (member: EntryQueueMember) => {
    setBusyId(member.id);
    setNudged((prev) => ({ ...prev, [member.id]: null }));
    try {
      const res = await fetch('/api/admin/entry-queue/nudge', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ athleteId: member.id }),
      });
      const body = await res.json().catch(() => ({}));
      setNudged((prev) => ({
        ...prev,
        [member.id]: !res.ok
          ? 'failed'
          : body.reachable
            ? 'sent'
            : body.emailed
              ? 'emailed'
              : 'unreachable',
      }));
    } catch {
      setNudged((prev) => ({ ...prev, [member.id]: 'failed' }));
    } finally {
      setBusyId(null);
    }
  };

  /**
   * The same reminder, to everybody currently in view who hasn't finished.
   *
   * The point of the club-members card: most of the "requests" in production are
   * existing members who just never finished connecting, and chasing them one card
   * at a time is why nobody did. The result is reported in four numbers because
   * that is how many outcomes there are once mail is in play, and "sent to 23"
   * would be a lie about most of them.
   */
  const remindEveryone = async () => {
    if (!nudgeable.length) return;
    setBulkBusy(true);
    setBulkResult(null);
    try {
      const res = await fetch('/api/admin/entry-queue/nudge', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ athleteIds: nudgeable.map((m) => m.id) }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        setBulkResult({
          sent: body.sent || 0,
          emailed: body.emailed || 0,
          unreachable: body.unreachable || 0,
          failed: body.failed || 0,
          already: body.alreadyToday?.length || 0,
        });
        setNudged((prev) => ({ ...prev, ...(body.results || {}) }));
      } else {
        setBulkResult({ sent: 0, emailed: 0, unreachable: 0, failed: nudgeable.length });
      }
    } catch {
      setBulkResult({ sent: 0, emailed: 0, unreachable: 0, failed: nudgeable.length });
    } finally {
      setBulkBusy(false);
    }
  };

  /** An approved request: the link is said to be mailed only when the answer says so. */
  const orphanWords = (mail: RequestMail | undefined) =>
    mail?.notSent ? t(mail.notSent) : mail?.linkSent ? t('orphanApproved') : tp('actApproved');

  /**
   * Approve or turn down a /register applicant.
   *
   * The public form is open to anybody with the link, so refusing one has to be
   * possible from the same card — otherwise a spam signup sits in the queue forever
   * and the count at the top stops meaning anything.
   */
  const decideOrphan = async (req: PendingSignupRequest, action: 'approve' | 'reject', reason: RejectReason | null = null, chosen = '', member: EntryQueueMember | null = null) => {
    const groupId = chosen || orphanGroup[req.id] || req.groupId;
    if (action === 'approve' && !groupId) return;
    setBusyId(req.id);
    setOrphanResult((prev) => ({ ...prev, [req.id]: null }));
    try {
      const res = await fetch('/api/admin/registrations/approve', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify(action === 'approve' ? { id: req.id, action, groupId, ...(req.email ? { shownEmail: req.email } : {}), ...(member ? { release: true } : {}) } : { id: req.id, action, ...reasonField(reason) }),
      });
      // Somebody else may have decided first: the answer is still ok, and names THEIR decision.
      const answer = await res.json().catch(() => ({}));
      const body = res.ok ? answer : {};
      setOrphanRefused((prev) => ({ ...prev, [req.id]: res.status === 403 ? approveRefusal(res.status, answer) : null }));
      const decided = res.status === 409 ? 'changed' : !res.ok ? 'failed' : body?.alreadyHandled ?? (action === 'approve' ? 'approved' : 'rejected');
      setOrphanMail((prev) => ({ ...prev, [req.id]: requestMail(body) }));
      setOrphanResult((prev) => ({ ...prev, [req.id]: decided === 'approved' || decided === 'rejected' || decided === 'changed' ? decided : 'failed' }));
      // The member's card stays on the list, so it says which doors were opened, like the button it stands in for.
      if (member && body?.released === true) {
        setLetInMailFailed((prev) => ({ ...prev, [member.id]: requestMail(body).notSent }));
        setLetInResult((prev) => ({ ...prev, [member.id]: 'released' }));
        mutateMaintenance();
      }
      if (action === 'approve' && typeof body?.joinUrl === 'string') {
        setJustApproved((prev) => [{ id: req.id, email: req.email, url: body.joinUrl, groupName: body.groupName ?? null, fullName: body.fullName ?? null, whatsapp: body.whatsapp ?? null, mail: requestMail(body) }, ...prev.filter((p) => p.id !== req.id)]);
      }
      // The address was corrected since: read the list again, so the next tap is on what is there now.
      if (res.ok || res.status === 409) mutate();
    } catch {
      setOrphanResult((prev) => ({ ...prev, [req.id]: 'failed' }));
    } finally {
      setBusyId(null);
    }
  };

  /** What somebody wrote on the form. On an applicant's card, and on a member card whose row waited for them. */
  const requestAnswers = (r: PendingSignupRequest) => (
    <>
      {r.joiner?.stravaWaiting && <p className="text-xs font-semibold text-ink-700 mt-1" dir="auto">{t('orphanStravaWaiting')}</p>}
      {/* What they told the unified sign-up (lib/join/intake): best time, how they came, the academy. */}
      {(!!r.intake?.length || !!r.joiner?.birthDate || !!r.joiner?.guardianPhone) && (
        <div className="mt-1.5 flex flex-wrap gap-1" dir="rtl">
          {(r.intake ?? []).map((line) => (
            <span key={line} className="rounded-full bg-brand-600/10 px-2 py-0.5 text-[12px] font-semibold text-brand-700">{line}</span>
          ))}
          {r.joiner?.birthDate && (
            <span className="rounded-full bg-brand-600/10 px-2 py-0.5 text-[12px] font-semibold text-brand-700">
              {t(r.joiner.minor ? 'requestBirthDateMinor' : 'requestBirthDate', { date: dateOnly(r.joiner.birthDate) || '—' })}
            </span>
          )}
          {r.joiner?.guardianPhone && (
            <span className="rounded-full bg-brand-600/10 px-2 py-0.5 text-[12px] font-semibold text-brand-700">
              {t('requestParentPhone')} <bdi dir="ltr">{r.joiner.guardianPhone}</bdi>
            </span>
          )}
        </div>
      )}
    </>
  );

  /** The pack, the two answers and how it went: one way to decide on a request, whichever card it is on. */
  const requestDecision = (r: PendingSignupRequest, chosen: string, member: EntryQueueMember | null = null, preset = r.groupId) => (
    <>
      {/* The דבוקה picker, because approval without one is refused by the
          API — and a disabled approve button with no way to fix it was the
          whole complaint about the screen this replaces. */}
      <p className="mt-3 text-xs font-semibold text-ink-700" dir="rtl">
        {r.groupId && groups.some((g) => g.id === r.groupId)
          // Chosen at sign-up and preselected below. Said out loud, so an approver
          // doesn't read "it never asked me for a pack" (Ofer, 2026-10-20).
          ? t(preset === r.groupId ? 'orphanRequestedGroup' : 'requestOtherGroup', { group: groupDisplayName(groups.find((g) => g.id === r.groupId)!.name) })
          : t('orphanPickGroup')}
      </p>
      <div className="flex flex-wrap gap-2 mt-2">
        {groups.map((g) => (
          <button
            key={g.id}
            type="button"
            onClick={() => setOrphanGroup((prev) => ({ ...prev, [r.id]: g.id }))}
            className={cn(
              // 44 tall: approval is refused without a דבוקה, so this is
              // the control the approve button waits on. It was 28.
              'inline-flex min-h-[44px] items-center rounded-full border px-3 text-xs font-semibold',
              chosen === g.id ? 'bg-brand-600 border-brand-600 text-white' : 'bg-card border-page text-ink-500',
            )}
          >
            {groupDisplayName(g.name)}
          </button>
        ))}
      </div>
      {canApprove && (
        <div className="flex items-center gap-2 mt-4">
          <Button
            variant="primary"
            className="flex-1"
            onClick={() => decideOrphan(r, 'approve', null, chosen, member)}
            disabled={busyId === r.id || !chosen}
            title={chosen ? undefined : t('orphanPickGroup')}
          >
            <UserCheck className="h-4 w-4" />
            {busyId === r.id ? t('saving') : t('orphanApprove')}
          </Button>
          <Button variant="ghost" onClick={() => setDeclining(r)} disabled={busyId === r.id}>
            {t('orphanReject')}
          </Button>
        </div>
      )}
      {canApprove && managesAcademy && (
        <button type="button" onClick={() => setToAcademy(r)} disabled={busyId === r.id}
          className="mt-2 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-pill border border-page bg-card px-3 text-sm font-bold text-ink-700 disabled:opacity-50">
          <GraduationCap className="h-4 w-4" />
          {t('toAcademy')}
        </button>
      )}
      {orphanResult[r.id] && (
        <p
          className={cn(
            'mt-2.5 text-xs font-semibold',
            orphanResult[r.id] === 'approved' ? 'text-accent-900'
              : orphanResult[r.id] === 'rejected' ? 'text-ink-400' : 'text-accent-red',
          )}
          dir="rtl"
        >
          {orphanResult[r.id] === 'approved'
            ? orphanWords(orphanMail[r.id])
            : orphanResult[r.id] === 'rejected'
              ? t('orphanRejected')
              : orphanResult[r.id] === 'changed'
                ? t('requestChanged')
                : orphanRefused[r.id] ? <ApproveRefused refusal={orphanRefused[r.id]!} /> : t('resultFailed')}
        </p>
      )}
    </>
  );

  /**
   * Take somebody out of the club, or put them back.
   *
   * Soft both ways: this writes `athletes.status` and nothing else, so their runs,
   * their PRs and their whole history survive and the restore is a single tap. The
   * card says so before the second tap, because "delete" on a phone is assumed to
   * mean gone and that assumption is what stops people using the button correctly —
   * either they never touch it, or they touch it believing it's reversible when it
   * isn't. Here it is, and it says which.
   */
  const setMembership = async (member: EntryQueueMember, action: 'remove' | 'restore') => {
    setBusyId(member.id);
    setRemoveResult((prev) => ({ ...prev, [member.id]: null }));
    try {
      const res = await fetch('/api/admin/entry-queue/remove', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ athleteId: member.id, action }),
      });
      if (res.ok) {
        const answer = (await res.json().catch(() => ({}))) as { waiting?: boolean };
        setRemoveResult((prev) => ({ ...prev, [member.id]: action === 'remove' ? 'removed' : answer.waiting ? 'waiting' : 'restored' }));
        setConfirmRemove(null);
        mutate();
        mutateMaintenance();
      } else {
        const answer = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        setRemoveRefusal((prev) => ({ ...prev, [member.id]: answer.code && answer.error ? answer.error : '' }));
        setRemoveResult((prev) => ({ ...prev, [member.id]: 'failed' }));
      }
    } catch {
      setRemoveResult((prev) => ({ ...prev, [member.id]: 'failed' }));
    } finally {
      setBusyId(null);
    }
  };

  /** Shut somebody back out of an open window — the undo for a mistaken release. */
  const blockAgain = async (member: EntryQueueMember) => {
    if (!canEditAllowlist) return;
    setBusyId(member.id);
    setAccessFailed(null);
    try {
      const handles = [member.id, member.email]
        .map((h) => String(h || '').toLowerCase().trim())
        .filter(Boolean);
      const res = await fetch('/api/maintenance', {
        method: 'PUT',
        headers: await bearerHeaders(),
        body: JSON.stringify({ allowlist: allowlist!.filter((entry) => !handles.includes(entry)) }),
      });
      if (res.ok) {
        mutate();
        mutateMaintenance();
      } else setAccessFailed(member.id);
    } catch {
      setAccessFailed(member.id);
    } finally {
      setBusyId(null);
    }
  };

  const turnMaintenanceOff = async () => {
    setTurningOff(true);
    setAccessFailed(null);
    try {
      const res = await fetch('/api/maintenance', {
        method: 'PUT',
        headers: await bearerHeaders(),
        body: JSON.stringify({ on: false }),
      });
      if (res.ok) {
        mutate();
        mutateMaintenance();
      } else setAccessFailed('off');
    } catch {
      setAccessFailed('off');
    } finally {
      setTurningOff(false);
    }
  };

  const dateOnly = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit' }) : null;

  /** Whole days since a date — how long the club has been failing this person. */
  const daysSince = (iso: string | null | undefined) => {
    if (!iso) return null;
    const ms = Date.now() - new Date(iso).getTime();
    return ms > 0 ? Math.floor(ms / 86_400_000) : 0;
  };

  /**
   * The one sentence that says what is wrong, per blocking step.
   *
   * The 'loggedIn' case is the one this screen exists for: a member with an auth
   * account and no last_seen_at logged in and never landed inside the app, which is
   * a specific, fixable iOS problem — not somebody ignoring the club.
   */
  const stuckLine = (m: EntryQueueMember, stuck: FlowStep) => {
    switch (stuck) {
      case 'approved':
        return m.approved ? t('whyBlocked') : t('whyPending');
      case 'loginStarted':
        return t('whyNoLogin');
      case 'loggedIn':
        return t('whyLoginStuck');
      case 'watch':
        return t('whyNoWatch');
      case 'profile':
        return t('whyProfile', {
          items: (m.setupMissing || []).map((k) => t(`missing_${k}` as never)).join(' · '),
        });
      default:
        return t('whySignedUp');
    }
  };

  /**
   * The gaps the reminder will name, in words — the same list the push is built
   * from (memberGaps), so the preview on the card cannot say one thing while the
   * notification says another.
   */
  const gapList = (m: EntryQueueMember) =>
    memberGaps(m).map((g) => (g === 'login' ? t('missing_login') : t(`missing_${g}` as never)));

  /** The date the current wait started, so "how long" is honest per step. */
  const waitingSince = (m: EntryQueueMember, stuck: FlowStep) => {
    if (stuck === 'approved') return m.createdAt;
    if (stuck === 'loginStarted') return m.approvedAt || m.createdAt;
    if (stuck === 'loggedIn') return m.lastSignInAt || m.authAccountAt;
    return m.lastSeenAt || m.approvedAt || m.createdAt;
  };

  // Words while it loads, not only grey blocks: opened from the "new sign-up" push, a
  // screen of skeletons read as a white, stuck page (Ofer, 2026-10-20).
  if (isLoading) {
    return (
      <div className="space-y-4" role="status" aria-busy="true">
        <p className="text-sm font-bold text-ink-400">{t('loading')}</p>
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-48 w-full rounded-card" />
        {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-52 w-full rounded-card" />)}
      </div>
    );
  }

  // A failed read is said, with a way to try again — not drawn as an empty queue,
  // which would tell the coach nobody is waiting.
  if (loadError && !data) {
    return (
      <Card variant="solid" className="space-y-3 text-center">
        <p className="font-bold text-ink-700">{t('loadFailed')}</p>
        <Button variant="primary" onClick={() => void mutate()}>
          <RotateCcw className="h-4 w-4" />
          {t('retry')}
        </Button>
      </Card>
    );
  }

  const notMailed = justApproved.filter((a) => a.mail.notSent);
  return (
    <div className="space-y-5">
      {nowInAcademy.length > 0 && (
        <Card variant="solid" className="border border-accent-600/30 bg-accent-600/5" dir="rtl">
          {nowInAcademy.map((a) => (
            <p key={a.id} className="text-sm font-semibold text-ink-700">
              {t(a.pack ? 'toAcademyDonePack' : 'toAcademyDone', { who: a.who, coach: a.coach ?? '', pack: a.pack ?? '' })}{' '}
              <span className="font-normal text-ink-500">{t(a.mailed ? 'toAcademyMailed' : 'toAcademyNotMailed')}</span>
            </p>
          ))}
        </Card>
      )}
      {justApproved.length > 0 && (
        <Card variant="solid" className="border border-accent-600/30 bg-accent-600/5" dir="rtl">
          <p className="text-sm font-black text-ink-700">{t('approvedNow')}</p>
          {notMailed.length > 0
            ? <p className="mt-0.5 text-xs text-ink-500">{t('resultApprovedMailFailed')} (<bdi>{notMailed.map((a) => a.fullName || a.email).join(', ')}</bdi>)</p>
            : justApproved.every((a) => a.mail.went) && <p className="mt-0.5 text-xs text-ink-500">{t('approvedMailWent')}</p>}
          <div className="mt-3 space-y-2">
            {justApproved.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-card p-2.5">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-700">
                  {a.fullName && <span className="me-1.5">{a.fullName}</span>}
                  <span dir="ltr" className="font-normal text-ink-400">{a.email}</span>
                </span>
                <a
                  // Straight to them when the form gave a phone; otherwise WhatsApp asks whom.
                  href={`https://wa.me/${a.whatsapp ?? ''}?text=${encodeURIComponent(approvalWhatsAppText(a.url, a.groupName, a.fullName))}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-[40px] items-center gap-1.5 rounded-pill bg-[#25D366] px-3.5 text-sm font-extrabold text-white"
                >
                  {t('sendWhatsApp')}
                </a>
                <button
                  type="button"
                  onClick={async () => {
                    try { await navigator.clipboard.writeText(a.url); setCopiedLink(a.id); setTimeout(() => setCopiedLink(null), 2000); } catch { /* shown below */ }
                  }}
                  className="min-h-[40px] rounded-pill border border-page bg-card px-3.5 text-sm font-bold text-ink-700"
                >
                  {t(copiedLink === a.id ? 'linkCopied' : 'copyTheLink')}
                </button>
              </div>
            ))}
          </div>
        </Card>
      )}
      {/* The window itself, and its off switch — this is the screen where you can
          see exactly who it costs, so it is the screen that should be able to end
          it. Shown to approvers only, who are the only callers allowed to write. */}
      {maintenanceOn && (
        <Card variant="solid" className="border border-accent-red/40 bg-accent-red/5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="shrink-0 w-9 h-9 rounded-full bg-accent-red/15 flex items-center justify-center">
                <Wrench className="h-4 w-4 text-accent-red" />
              </span>
              <div>
                <p className="font-semibold text-accent-red">{t('maintenanceOn')}</p>
                <p className="text-sm text-ink-400 mt-0.5">
                  {t('maintenanceBlockedCount', { count: members.filter((m) => m.blocked).length })}
                </p>
                {accessFailed === 'off' && <SaveFailed />}
              </div>
            </div>
            {canApprove && (
              <Button variant="primary" onClick={turnMaintenanceOff} disabled={turningOff}>
                <Wrench className="h-4 w-4" />
                {turningOff ? t('saving') : t('maintenanceTurnOff')}
              </Button>
            )}
          </div>
        </Card>
      )}

      <div>
        <h1 className="text-3xl font-extrabold text-ink-700 tracking-tight" dir="rtl">{t('title')}</h1>
        <p className="text-ink-400 mt-1 text-sm" dir="rtl">
          {t('subtitle', { waiting: counts.mine, total: counts.all })}
        </p>
      </div>

      {/* THE FUNNEL. Six steps, one row each, longest bar first — so where the club
          loses people is the shape of the card, and every row is the way into the
          people who are stuck at it. Rows rather than a stacked bar because six
          labels do not fit across a phone, and unlabelled segments are decoration. */}
      {counts.all > 0 && (
        <Card variant="solid">
          <p className="text-xs font-semibold text-ink-500" dir="rtl">{t('flowTitle', { total: counts.all })}</p>
          {/* Each row is a button — it filters the list to the people stuck at that
              step — and each one measured 311×12 on a phone: the height of its
              text. `min-h-[36px]` with the gap folded into it rather than a 44px
              row: the chips below open the same filters at a full 44, so these are
              the second route, and six 44s would double the card. Full-width at
              36 is a comfortable reach, not a miss. */}
          <div className="mt-2" dir="rtl">
            {FLOW_STEPS.map((step) => {
              const Icon = STEP_ICON[step];
              const n = funnel[step];
              const lost = step === 'signedUp' ? 0 : funnel[FLOW_STEPS[FLOW_STEPS.indexOf(step) - 1]] - n;
              return (
                <button
                  key={step}
                  type="button"
                  onClick={() => setFilter(GROUP_OF_STEP[step])}
                  className="w-full min-h-[36px] flex items-center gap-2 text-start group"
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 text-ink-400" />
                  <span className="w-[86px] shrink-0 text-2xs font-semibold text-ink-500 truncate">
                    {t(`step_${step}` as never)}
                  </span>
                  <span className="flex-1 h-2.5 rounded-full bg-page overflow-hidden">
                    <span
                      className={cn('block h-full rounded-full', STEP_FILL[step])}
                      style={{ width: `${counts.all ? (n / counts.all) * 100 : 0}%` }}
                    />
                  </span>
                  <span className="w-8 shrink-0 text-2xs font-bold tabular-nums text-ink-700 text-end">{n}</span>
                  {/* The drop-off, which is the number that actually matters: 25
                      signed up and 9 got in means 14 people the club lost here. */}
                  <span className="w-11 shrink-0 text-2xs tabular-nums text-accent-red text-end">
                    {lost > 0 ? `−${lost}` : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </Card>
      )}

      {/* The groups, by what the next action is: yours, a reminder, or nothing. */}
      <div className="flex flex-wrap items-center gap-2" dir="rtl">
        {/* 'removed' appears only once somebody is in it — an empty tab would
            advertise the button rather than the people. */}
        {([...FLOW_GROUPS, 'all', ...(removedMembers.length ? (['removed'] as const) : [])] as Filter[]).map((g) => {
          const on = filter === g;
          return (
            <button
              key={g}
              type="button"
              onClick={() => setFilter(g)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-2 min-h-[44px] text-xs font-semibold transition-colors',
                on ? 'bg-brand-600 border-brand-600 text-white' : 'bg-card border-page text-ink-500',
              )}
            >
              {t(`group_${g}` as never)}
              {/* ink-400: ink-300 is the hairline grey (1.92:1, "borders only" in
                  tailwind.config.ts) and the count is the part that says which
                  group needs you. */}
              <span className={cn('tabular-nums', on ? 'text-white/70' : 'text-ink-400')}>{counts[g]}</span>
            </button>
          );
        })}
      </div>

      <label className="relative block">
        <Search className="absolute top-1/2 -translate-y-1/2 start-3 h-4 w-4 text-ink-400 pointer-events-none" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('searchPlaceholder')}
          aria-label={t('searchPlaceholder')}
          className="w-full bg-card border border-page rounded-full ps-9 pe-4 py-2.5 min-h-[44px] text-[15px] focus:outline-none focus:ring-2 focus:ring-brand-600"
        />
      </label>

      {needle && data && (
        <SignupResults query={query} shown={shownIds} empty={shownIds.size ? null : <EmptyState icon={UsersIcon} title={t('noMatches')} />} />
      )}

      {/* One action for the whole group in view. This is the card the club needed:
          the people here are mostly existing members who never finished, and they
          were never going to be worked through 23 cards at a time. */}
      {canApprove && nudgeable.length > 1 && (
        <Card variant="solid">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0" dir="rtl">
              <span className="shrink-0 w-9 h-9 rounded-full bg-brand-600/15 flex items-center justify-center">
                <UsersIcon className="h-4 w-4 text-brand-600" />
              </span>
              <div className="min-w-0">
                <p className="text-[15px] font-semibold text-ink-700">{t('bulkTitle', { count: nudgeable.length })}</p>
                <p className="text-xs text-ink-400 mt-0.5">
                  {/* An inbox counts: `m.email` is already the REAL address or null
                      (the synthetic Strava one is stripped in entry-queue.ts), so
                      this is exactly who the reminder can actually land on. */}
                  {t('bulkSubtitle', {
                    reachable: nudgeable.filter((m) => m.hasPush || !!m.email).length,
                  })}
                </p>
              </div>
            </div>
            <Button variant="primary" onClick={remindEveryone} disabled={bulkBusy}>
              <Bell className="h-4 w-4" />
              {bulkBusy ? t('saving') : t('bulkRemind', { count: nudgeable.length })}
            </Button>
          </div>
          {bulkResult && (
            <p className="mt-2.5 text-xs font-semibold text-ink-500" dir="rtl">
              {t('bulkResult', bulkResult)}
              {!!bulkResult.already && ` · ${t('bulkAlready', { count: bulkResult.already })}`}
            </p>
          )}
        </Card>
      )}

      {/* The /register applicants, ahead of the members: somebody outside the club
          is waiting on an answer, which outranks a member who hasn't finished. */}
      <RejectRequestSheet
        who={declining ? declining.fullName || declining.email : null}
        onClose={() => setDeclining(null)}
        onReject={(reason) => { if (declining) void decideOrphan(declining, 'reject', reason); }}
      />
      {toAcademy && (
        <ToAcademySheet
          request={toAcademy}
          onClose={() => setToAcademy(null)}
          onDone={(done) => {
            const r = toAcademy;
            setToAcademy(null);
            if (done) setNowInAcademy((prev) => [{ id: r.id, who: r.fullName || r.email, ...done }, ...prev.filter((p) => p.id !== r.id)]);
            mutate();
          }}
        />
      )}
      {visibleOrphans.length > 0 && (
        <div className="space-y-3">
          {visibleOrphans.map((r) => {
            const chosen = orphanGroup[r.id] || r.groupId || '';
            return (
              <Card key={r.id} variant="solid">
                <div className="flex items-start gap-3 min-w-0">
                  <span className="shrink-0 w-9 h-9 rounded-full bg-brand-600/20 flex items-center justify-center">
                    <UserPlus className="h-4 w-4 text-brand-600" />
                  </span>
                  <div className="min-w-0 flex-1">
                    {/* Wraps instead of truncating. For an applicant with no athlete row the
                        address IS the identity, and an ellipsis took the domain —
                        the part that tells gmail from a typo. */}
                    {r.fullName && <p className="text-[15px] font-semibold text-ink-700" dir="auto">{r.fullName}</p>}
                    <p className={r.fullName ? 'text-xs text-ink-500 break-all' : 'text-[15px] font-semibold text-ink-700 break-all'} dir="ltr">{r.email || (r.fullName ? '' : '—')}</p>
                    <p className="text-xs text-ink-400 mt-0.5" dir="rtl">
                      {t('orphanLine', { date: dateOnly(r.createdAt) || '—' })}
                    </p>
                    {requestAnswers(r)}
                  </div>
                </div>

                {/* The same track as a member's, so an applicant reads on the same
                    scale: they are at step one of six and everything is ahead. */}
                <FlowTrack
                  reached={1}
                  stuckIndex={1}
                  unknownAfter={1}
                  label={(step) => t(`stepShort_${step}` as never)}
                />
                <p className="mt-2 text-xs font-semibold text-accent-red flex items-center gap-1.5" dir="rtl">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {t('whyPending')}
                  <Chip tone="muted" icon={Mail} label={t('orphanNoAccount')} />
                </p>

                {requestDecision(r, chosen)}
              </Card>
            );
          })}
        </div>
      )}

      {/* The people who were taken out of the club. No flow track and no chips:
          there is exactly one thing to know about them (they're out) and one thing
          to do (put them back), and drawing six steps for somebody who isn't
          walking them would say they're stuck when they're simply not here. */}
      {/* Their card left this list with the answer, so it is said here, until they are approved. */}
      {filter === 'removed' && members.filter((m) => removeResult[m.id] === 'waiting' && !m.approved).map((m) => (
        <p key={m.id} role="status" dir="auto" className="text-sm font-semibold text-ink-700">{t('restoreWaiting', { name: m.name })}</p>
      ))}

      {visibleRemoved.length > 0 && (
        <div className="space-y-3">
          <p className="text-xs text-ink-400 leading-relaxed" dir="rtl">{t('removedIntro')}</p>
          {visibleRemoved.map((m) => {
            const busy = busyId === m.id;
            return (
              <Card key={m.id} variant="solid" className="opacity-90">
                <div className="flex items-center justify-between gap-3">
                  {/* A removed member still has an athlete row, so their profile
                      still opens — which is exactly what an admin wants before
                      deciding whether to put them back. */}
                  <AthleteLink athleteId={m.id} name={m.name} className="flex items-center gap-3 min-w-0">
                    <span className="shrink-0 w-9 h-9 rounded-full bg-page flex items-center justify-center">
                      <UserMinus className="h-4 w-4 text-ink-400" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[15px] font-semibold text-ink-500 truncate" dir="auto">{m.name}</span>
                      {m.email && <span className="block text-xs text-ink-400 truncate">{m.email}</span>}
                    </span>
                  </AthleteLink>
                  {canRemove && (
                    <Button variant="secondary" onClick={() => setMembership(m, 'restore')} disabled={busy}>
                      <RotateCcw className="h-4 w-4" />
                      {busy ? t('saving') : t('restoreToClub')}
                    </Button>
                  )}
                </div>
                {removeResult[m.id] === 'failed' && (
                  <p className="mt-2.5 text-xs font-semibold text-accent-red" dir="rtl">{t('resultFailed')}</p>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {visible.length === 0 ? (
        !needle && visibleOrphans.length === 0 && visibleRemoved.length === 0 && (
          <EmptyState
            icon={UsersIcon}
            title={t(`empty_${filter}` as never)}
            description={t('emptyDescription')}
          />
        )
      ) : (
        <div className="space-y-3">
          {visible.map((m) => {
            const flow = flows.get(m.id)!;
            const stuck = flow.stuckAt;
            const initials = m.name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2);
            const groupStyle = getGroupChip(m.groupName);
            const busy = busyId === m.id;
            const mine = groupOf.get(m.id) === 'mine';
            // In the academy's intake: its calls come first, and access opens from
            // the academy screen, so no approve and no reminder here.
            const academy = groupOf.get(m.id) === 'academy';
            const days = stuck ? daysSince(waitingSince(m, stuck)) : null;
            // They sent the form although this row was here: what they wrote, and the decision goes through the request.
            const request = canApprove && !m.approved ? m.request : undefined;
            // Anybody can type somebody else's address: until it is proven, the pack on the row goes before the one in the form.
            const proven = !!request?.joiner?.addressProven;
            const ownPack = groups.find((g) => g.name === m.groupName)?.id ?? null;
            const preset = (proven ? request?.groupId ?? ownPack : ownPack ?? request?.groupId) ?? null;
            return (
              <Card key={m.id} variant="solid">
                <div className="flex items-start justify-between gap-3">
                  {/* `m.id` is athletes.id (the queue is built straight off that
                      table), so the identity block links even for somebody who has
                      not finished walking the flow — a half-onboarded member is
                      still the person the coach is about to phone. The דבוקה chip
                      beside it stays outside the link. */}
                  {/* min-h-[44px]: the name + address block measured 36–38 tall. */}
                  <AthleteLink athleteId={m.id} name={m.name} className="flex min-h-[44px] items-start gap-3 min-w-0">
                    <span className="shrink-0 w-9 h-9 rounded-full bg-brand-600/20 flex items-center justify-center">
                      <span className="text-brand-600 font-semibold text-xs">{initials}</span>
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[15px] font-semibold text-ink-700 truncate" dir="auto">{m.name}</span>
                      {m.email && <span className="block text-xs text-ink-400 truncate">{m.email}</span>}
                    </span>
                  </AthleteLink>
                  {/* דבוקה — the first thing asked about anybody in this queue, and
                      the coach's call rather than the member's, so its absence is
                      information too. */}
                  <span
                    className={cn(
                      'shrink-0 inline-flex items-center px-2.5 py-1 rounded-full text-2xs font-semibold',
                      m.groupName ? cn(groupStyle?.bg, groupStyle?.text) : 'bg-page text-ink-400',
                    )}
                  >
                    {m.groupName ? memberPackName(m.groupName) : t('noGroup')}
                  </span>
                </div>

                {/* How the approval will reach a waiting Strava sign-in — the one
                    member who has no address of their own on file (2026-10-19). */}
                {m.notifyEmail !== undefined && (
                  m.notifyEmail ? (
                    <p className="mt-2 text-[13px] font-semibold text-accent-900 flex items-start gap-1.5" dir="rtl">
                      <Mail className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span dir="auto">{t('notifyByEmail', { email: m.notifyEmail })}</span>
                    </p>
                  ) : (
                    <p className="mt-2 text-[13px] font-semibold text-accent-red flex items-start gap-1.5" dir="rtl">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span>{t('notifyNone')}</span>
                    </p>
                  )
                )}

                {request && (
                  <div className="mt-2">
                    {request.fullName && request.fullName !== m.name && <p className="text-[13px] font-semibold text-ink-700" dir="auto">{request.fullName}</p>}
                    <p className="text-xs text-ink-400 mt-0.5" dir="rtl">{t('orphanLine', { date: dateOnly(request.createdAt) || '—' })}</p>
                    {!proven && <p className="text-xs font-semibold text-accent-red mt-1" dir="auto">{t('requestAddressUnproven')}</p>}
                    {requestAnswers(request)}
                  </div>
                )}
                {!request && canApprove && !m.approved && m.requestDeclinedAt && (
                  <p className="mt-2 text-xs font-semibold text-accent-red" dir="auto">{t('requestDeclined', { date: dateOnly(m.requestDeclinedAt) || '—' })}</p>
                )}

                {/* The track: where they got to, and the step that stopped them. */}
                <FlowTrack
                  reached={flow.reached}
                  stuckIndex={stuck ? FLOW_STEPS.indexOf(stuck) : -1}
                  passedLater={flow.steps.map((s) => s.done)}
                  unknown={flow.steps.map((s) => s.unknown)}
                  label={(step) => t(`stepShort_${step}` as never)}
                />

                {/* The one sentence: what is wrong, and for how long. */}
                {stuck ? (
                  <div className="mt-3" dir="rtl">
                    <p className={cn(
                      'text-[13px] font-semibold flex items-start gap-1.5',
                      mine ? 'text-accent-red' : 'text-band-3-ink',
                    )}>
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span>{academy ? t('whyAcademy') : stuckLine(m, stuck)}</span>
                    </p>
                    {days !== null && (
                      <p className="text-2xs text-ink-400 mt-1 ps-5">
                        {t('waitingDays', { days, date: dateOnly(waitingSince(m, stuck)) || '—' })}
                      </p>
                    )}
                    {/* The fix for the iOS sheet, spelled out — the coach has to be
                        able to tell them what to do, not just that it's broken. */}
                    {stuck === 'loggedIn' && (
                      <p className="text-2xs text-ink-500 mt-1.5 ps-5 leading-relaxed">{t('hintLoginStuck')}</p>
                    )}
                  </div>
                ) : (
                  <p className="mt-3 text-[13px] font-semibold text-accent-900 flex items-center gap-1.5" dir="rtl">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    {t('whyReady', { date: dateOnly(m.lastSeenAt) || '—' })}
                  </p>
                )}

                {/* The connections, each named and each answered — Garmin and Strava
                    separately, because "אין שעון" hid which one they tried. */}
                <div className="flex flex-wrap items-center gap-1.5 mt-3">
                  <Chip tone={m.hasGarmin ? 'ok' : 'muted'} icon={Watch} label={t(m.hasGarmin ? 'garminOn' : 'garminOff')} />
                  <Chip tone={m.hasStrava ? 'ok' : 'muted'} icon={Activity} label={t(m.hasStrava ? 'stravaOn' : 'stravaOff')} />
                  <Chip tone={m.hasPush ? 'ok' : 'muted'} icon={m.hasPush ? Bell : BellOff} label={t(m.hasPush ? 'pushOn' : 'pushOff')} />
                  <Chip tone={m.setupDone >= m.setupTotal ? 'ok' : 'muted'} icon={UserCheck} label={t('setupProgress', { done: m.setupDone, total: m.setupTotal })} />
                </div>

                {/* ── "ISN'T THIS SOMEBODY WE ALREADY HAVE?" ──────────────────
                    A Strava sign-in the app could not place, sitting one tap away
                    from an approve button that will create a duplicate member. This
                    warning used to live on the retired הרשמות list, which is where
                    the approve button used to be; that screen is no longer anybody's
                    destination, so the warning had to move to where the decision is
                    actually made. The EMPTY case is stated too, on purpose: an
                    unplaced sign-in with nothing resembling it looks exactly like an
                    ordinary stranger, and going quiet is how the fifth duplicate got
                    through 35 seconds after it arrived. */}
                {m.unplaced && (
                  <div className="mt-3 rounded-xl bg-band-3/15 px-3 py-2.5" dir="rtl">
                    <p className="text-[13px] font-semibold text-band-3-ink flex items-start gap-1.5">
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span>{t('dupHeading')}</span>
                    </p>
                    {m.matchCandidates?.length ? (
                      <>
                        <p className="mt-1 text-2xs text-ink-500 leading-relaxed">{t('dupHint')}</p>
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {m.matchCandidates.map((c) => (
                            <AthleteLink
                              key={c.id}
                              athleteId={c.id}
                              name={c.name || '—'}
                              className="inline-flex items-center gap-1 rounded-full bg-card px-2.5 py-1 text-2xs font-semibold text-ink-700"
                            >
                              <span className="text-ink-400">{t(`dupConfidence_${c.confidence}` as never)}</span>
                              <span dir="auto">{c.name || '—'}</span>
                            </AthleteLink>
                          ))}
                        </div>
                      </>
                    ) : (
                      <p className="mt-1 text-2xs text-ink-500 leading-relaxed">{t('dupNone')}</p>
                    )}
                  </div>
                )}

                {/* What the reminder will actually say, before it is sent, and
                    whether it will light up a phone or only land in the in-app
                    inbox. Both were only discoverable by tapping and reading the
                    result — which is a strange way to find out you just sent a
                    stranger's phone a notification about their shirt size. */}
                {stuck && !mine && !academy && canApprove && (
                  <p className="mt-2.5 text-2xs text-ink-400 leading-relaxed" dir="rtl">
                    {gapList(m).length > 0
                      ? t('reminderWillSay', { items: gapList(m).join(' · ') })
                      : t('reminderWillSayGeneral')}
                    {!m.hasPush && (
                      <>
                        {' '}
                        ·{' '}
                        <span className="text-band-3-ink font-semibold">
                          {m.email ? t('reminderByEmail') : t('reminderInboxOnly')}
                        </span>
                      </>
                    )}
                  </p>
                )}

                {request && requestDecision(request, orphanGroup[request.id] || preset || '', m, preset)}

                {/* One action per card. For anybody the club is holding out, it is
                    the same button whichever door is shut: approve and release. */}
                <div className="flex items-center gap-2 mt-4">
                  {academy ? (
                    <Link href="/dashboard/academy?tab=funnel" className="flex-1">
                      <Button variant="secondary" className="w-full">
                        <GraduationCap className="h-4 w-4" />
                        {t('openAcademy')}
                      </Button>
                    </Link>
                  ) : request ? null : mine && canApprove && !m.approved && !m.groupName ? (
                    // No pack, no approve (the server refuses it: group_required). The
                    // pack is picked on the approvals card in Settings → Users.
                    <Link href="/dashboard/settings?tab=users" className="flex-1">
                      <Button variant="secondary" className="w-full">
                        <UsersIcon className="h-4 w-4" />
                        {t('pickPackFirst')}
                      </Button>
                    </Link>
                  ) : mine && canApprove ? (
                    <Button variant="primary" className="flex-1" onClick={() => letIn(m)} disabled={busy}>
                      <Unlock className="h-4 w-4" />
                      {busy ? t('saving') : m.approved ? t('releaseEntry') : t('approveEntry')}
                    </Button>
                  ) : stuck && canApprove ? (
                    // Nothing is holding them out — they just haven't finished. This
                    // is the only way the app has to reach them at all.
                    <Button variant="secondary" className="flex-1" onClick={() => nudge(m)} disabled={busy}>
                      <Bell className="h-4 w-4" />
                      {busy
                        ? t('saving')
                        : nudged[m.id] === 'sent'
                          ? t('reminderSent')
                          : nudged[m.id] === 'emailed'
                            ? t('reminderEmailed')
                            : nudged[m.id] === 'unreachable'
                              ? t('reminderUnreachable')
                              : nudged[m.id] === 'failed'
                                ? t('reminderFailed')
                                : t('sendReminder')}
                    </Button>
                  ) : (
                    <Link href={teammateHref(m.id) ?? '/dashboard/athletes'} className="flex-1">
                      <Button variant="secondary" className="w-full">
                        <ChevronLeft className="h-4 w-4" />
                        {t('openProfile')}
                      </Button>
                    </Link>
                  )}
                  {stuck && !mine && !academy && canApprove && (
                    <Link href={teammateHref(m.id) ?? '/dashboard/athletes'}>
                      <Button variant="ghost" title={t('openProfile')}>
                        <ChevronLeft className="h-4 w-4" />
                      </Button>
                    </Link>
                  )}
                  {/* The undo, and only where it means something: an open window and
                      somebody who is currently exempt. */}
                  {accessFailed === m.id && <SaveFailed className="self-center" />}
                  {maintenanceOn && !m.blocked && canEditAllowlist && (
                    <Button variant="ghost" onClick={() => blockAgain(m)} disabled={busy} title={t('blockAgain')}>
                      <Lock className="h-4 w-4" />
                    </Button>
                  )}
                  {/* Admin only. Last in the row, and it opens a question rather
                      than doing anything — see the confirm block below.

                      Trash2, not UserMinus. This button was a person-with-a-minus,
                      which is the glyph this very screen uses as the *status
                      badge* for somebody already out of the club (see the removed
                      list above, and the 'removed' badge on dashboard/athletes) —
                      so the destructive action and the after-state it produces
                      were the same picture, sitting a few hundred pixels apart on
                      one screen. It also read as "unfollow" or "move out of my
                      group" rather than as a delete, which is why it was reported.
                      Every other destructive action in the app is already a bin
                      (athletes, settings, badges, perks, challenges, store, feed,
                      comments); this was the last outlier. */}
                  {canRemove && confirmRemove !== m.id && (
                    <Button
                      variant="ghost"
                      onClick={() => setConfirmRemove(m.id)}
                      disabled={busy}
                      title={t('removeFromClub')}
                      aria-label={t('removeFromClub')}
                    >
                      <Trash2 className="h-4 w-4 text-accent-red" />
                    </Button>
                  )}
                </div>

                {/* The second tap. It states what survives, because that is the
                    only fact that makes this button usable: everything the member
                    ever ran stays, and putting them back is one tap from the
                    'removed' filter. */}
                {confirmRemove === m.id && (
                  <div className="mt-3 rounded-card border border-accent-red/40 bg-accent-red/5 p-3" dir="rtl">
                    <p className="text-[13px] font-semibold text-accent-red">{t('removeConfirmTitle', { name: m.name })}</p>
                    <p className="text-2xs text-ink-500 mt-1 leading-relaxed">{t('removeConfirmBody')}</p>
                    <div className="flex items-center gap-2 mt-3">
                      {/* Same glyph as the button that opened this question, so the
                          confirm is visibly the same action and not a new one. */}
                      <Button variant="danger" className="flex-1" onClick={() => setMembership(m, 'remove')} disabled={busy}>
                        <Trash2 className="h-4 w-4" />
                        {busy ? t('saving') : t('removeConfirmYes')}
                      </Button>
                      <Button variant="ghost" onClick={() => setConfirmRemove(null)} disabled={busy}>
                        {t('removeConfirmNo')}
                      </Button>
                    </div>
                  </div>
                )}

                {removeResult[m.id] && !(removeResult[m.id] === 'waiting' && m.approved) && (
                  <p
                    className={cn(
                      'mt-2.5 text-xs font-semibold',
                      removeResult[m.id] === 'failed' ? 'text-accent-red' : 'text-ink-400',
                    )}
                    dir="rtl"
                  >
                    {removeResult[m.id] === 'removed'
                      ? t('removeDone')
                      : removeResult[m.id] === 'restored'
                        ? t('restoreDone')
                        : removeResult[m.id] === 'waiting'
                          ? t('restoreWaiting', { name: m.name })
                        : removeRefusal[m.id] || t('resultFailed')}
                  </p>
                )}

                {/* What the tap did. 'released' is the half that makes an approval
                    felt during a window; while the club is open there is nothing
                    to release and claiming otherwise would be a lie. */}
                {letInResult[m.id] && (
                  <p
                    className={cn(
                      'mt-2.5 text-xs font-semibold flex items-center gap-1.5',
                      letInResult[m.id] === 'released' ? 'text-accent-900'
                        : letInResult[m.id] === 'failed' ? 'text-accent-red' : 'text-ink-400',
                    )}
                  >
                    {letInResult[m.id] === 'failed'
                      ? <Lock className="h-3 w-3" />
                      : letInResult[m.id] === 'released' ? <Unlock className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
                    {letInResult[m.id] === 'released'
                      ? t(letInMailFailed[m.id] ?? 'resultReleased')
                      : letInResult[m.id] === 'approved'
                        ? t(letInMailFailed[m.id] ?? 'resultApproved')
                        : letInRefused[m.id] ? <ApproveRefused refusal={letInRefused[m.id]!} /> : t('resultFailed')}
                  </p>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {/* ── THE ONE WAY OUT OF THIS SCREEN, AND IT IS DOWNSTREAM ───────────────
          The old הרשמות list is not a second answer to "who is waiting" any more —
          every notification, every email and every alert card now lands here. What
          it still owns is the paperwork: the whole submission log including the
          people who were turned down, re-sending a join link whose mail never
          arrived, and copying an invite link by hand. Those are things you go
          looking for, so they are one labelled link at the bottom rather than a
          rival destination that the club's own alerts used to open. */}
      {canApprove && (
        <Link
          href="/dashboard/settings?tab=registrations"
          className="mt-5 flex items-center gap-3 rounded-2xl bg-card px-4 py-3.5"
        >
          <span className="shrink-0 w-8 h-8 rounded-lg bg-ink-700 flex items-center justify-center">
            <FileClock className="h-4 w-4 text-white" />
          </span>
          <span className="min-w-0 flex-1" dir="rtl">
            <span className="block text-[15px] font-semibold text-ink-700">{t('openLog')}</span>
            <span className="block text-2xs text-ink-400 leading-relaxed">{t('openLogHint')}</span>
          </span>
          <ChevronLeft className="h-4 w-4 text-ink-300 shrink-0" />
        </Link>
      )}
    </div>
  );
}

/**
 * One person's six steps, right to left.
 *
 * Three states, and each differs in SHAPE as well as colour, because a track read
 * on colour alone is a track half the readers can't read: passed is a filled dot on
 * a filled rail, the blocking step is a ringed dot with the label in red, and a step
 * not reached yet is a hollow dot on a grey rail. `unknown` is the fourth and rarest
 * — a question mark, only when the auth listing couldn't be read.
 *
 * `passedLater` is what keeps the track honest about a non-monotone flow: the club
 * backfill connected Garmin for members who have never logged in, so a later step
 * can be done while an earlier one isn't. Those show as passed but the rail before
 * them stays grey, which is exactly the truth — done, but out of order.
 */
function FlowTrack({
  reached,
  stuckIndex,
  passedLater,
  unknown,
  unknownAfter,
  label,
}: {
  reached: number;
  stuckIndex: number;
  passedLater?: boolean[];
  unknown?: boolean[];
  /** Everything from this index on is unknowable (an applicant with no account). */
  unknownAfter?: number;
  label: (step: FlowStep) => string;
}) {
  return (
    <div className="mt-3.5 flex items-start" dir="rtl">
      {FLOW_STEPS.map((step, i) => {
        const passed = i < reached || !!passedLater?.[i];
        const isStuck = i === stuckIndex;
        const isUnknown = !!unknown?.[i] || (unknownAfter !== undefined && i >= unknownAfter && !passed);
        return (
          <div key={step} className="flex-1 flex flex-col items-center min-w-0">
            {/* `h-4` — the height of the LARGEST dot, fixed rather than left to
                the content. The dots differ in size on purpose (the blocking step
                is h-4, a passed one h-3), and with an auto-height row each column
                was as tall as its own dot: the outer `items-start` then top-aligned
                them, so the rail either side of the ringed step was centred 2px
                lower than the rest of the track and the labels under it sat 2px
                low too. Reported (6bbca669) as "the line between the steps isn't
                straight" — it was six straight rails on five different axes. */}
            <div className="flex items-center w-full h-4">
              {/* Rails, drawn as the halves either side of the dot so the ends of
                  the track don't hang off it. */}
              <span className={cn('h-0.5 flex-1', i === 0 ? 'bg-transparent' : passed ? 'bg-accent-600' : 'bg-page')} />
              <span
                className={cn(
                  'shrink-0 rounded-full flex items-center justify-center transition-colors',
                  isStuck
                    ? 'h-4 w-4 border-2 border-accent-red bg-card'
                    : passed
                      ? 'h-3 w-3 bg-accent-600'
                      : isUnknown
                        ? 'h-3.5 w-3.5 border border-dashed border-ink-300 bg-card'
                        : 'h-3 w-3 border border-page bg-card',
                )}
              >
                {isStuck && <span className="h-1.5 w-1.5 rounded-full bg-accent-red" />}
                {!isStuck && isUnknown && <HelpCircle className="h-2.5 w-2.5 text-ink-300" />}
              </span>
              <span
                className={cn(
                  'h-0.5 flex-1',
                  i === FLOW_STEPS.length - 1 ? 'bg-transparent' : passed && (i + 1 < reached || !!passedLater?.[i + 1]) ? 'bg-accent-600' : 'bg-page',
                )}
              />
            </div>
            <span
              className={cn(
                'mt-1.5 text-3xs leading-tight text-center w-full px-0.5',
                // Steps not reached yet were ink-300, the hairline grey — 1.92:1 at
                // 9px. Now the text grey; "not yet" is still carried by the weight
                // (regular vs semibold) and by the empty dot above the label.
                isStuck ? 'font-bold text-accent-red' : passed ? 'font-semibold text-ink-500' : 'text-ink-400',
              )}
            >
              {label(step)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** One state chip. Four tones, because a chip that is all one colour says nothing. */
function Chip({
  tone,
  icon: Icon,
  label,
}: {
  tone: 'ok' | 'warn' | 'bad' | 'muted';
  icon: React.ComponentType<{ className?: string }>;
  label: string;
}) {
  const tones: Record<string, string> = {
    ok: 'bg-accent-600/15 text-accent-900 border-accent-600/30',
    warn: 'bg-band-3/20 text-band-3-ink border-band-3/30',
    bad: 'bg-accent-red/15 text-accent-red border-accent-red/30',
    muted: 'bg-page text-ink-400 border-page',
  };
  return (
    <span className={cn('inline-flex items-center gap-1 px-2 py-1 rounded-full text-2xs font-semibold border', tones[tone])}>
      <Icon className="h-3 w-3" />
      {label}
    </span>
  );
}
