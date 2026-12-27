'use client';

import { useCoreConfirm } from '@/components/CoreAddConfirm';
import { useState, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Settings, Users, Loader2, CheckCircle2, ChevronDown, ChevronRight, AlertTriangle, X, Layout, Trash2, Shield, Watch, Mail, Clock, Filter, Bug, Lightbulb, Dumbbell, MessageCircle, Smartphone, BellRing, User as UserIcon, Trophy, UserPlus, Wrench, Lock, Unlock, DoorOpen } from 'lucide-react';
import { cn, resolveGroup } from '@/lib/utils';
import { NotificationCenter } from '@/components/NotificationCenter';
import { NotificationPrefs } from '@/components/NotificationPrefs';
import { PersonalInfo } from '@/components/PersonalInfo';
import { BadgeManager } from '@/components/BadgeManager';
import { ChallengeManager } from '@/components/ChallengeManager';
import { StoreManager } from '@/components/StoreManager';
import { PerksManager } from '@/components/PerksManager';
import CoreRunnersManager from '@/components/CoreRunnersManager';
import { MaintenanceRow, MaintenanceAllowlist } from '@/components/MaintenanceToggle';
import { CoachTourSwitchRow } from '@/components/tour/CoachTourSwitchRow';
import { CoachSpaceSwitchRow } from '@/components/coach-space/CoachSpaceSwitchRow';
import { WatchAlertsCard } from '@/components/WatchAlertsCard';
import { ReminderConfig } from '@/components/ReminderConfig';
import { MapPrefsRow } from '@/components/MapPrefsRow';
import { GarminHistoryImport } from '@/components/admin/GarminHistoryImport';
import NotificationRouting from '@/components/admin/NotificationRouting';
import RegistrationsQueue, { usePendingRegistrationsCount } from '@/components/RegistrationsQueue';
import { canGrantAdmin } from '@/lib/constants';
import { FeedbackAdmin } from '@/components/FeedbackAdmin';
import { CORE_RUNNER_LABEL, CORE_RUNNER_MARK } from '@/lib/core-runner';
import { apiHeaders, useApi } from '@/lib/api';
import { useAthleteId } from '@/lib/use-athlete-id';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { useTranslations } from 'next-intl';
import { mailNotSentKey, type MailNotSentKey } from '@/lib/onboarding/approve-mail';
import { approveRefusal } from '@/lib/academy/approve-refusal';
import { ApproveRefused } from '@/components/admin/ApproveRefused';
import { Sheet, ConfirmSheet, SegmentedControl, EmptyState, LoadingBlock, BackNav } from '@/components/ui';
import { AthleteLink } from '@/components/AthleteLink';
import { InsetSection, InsetRow } from '@/components/ui/InsetList';
import { WhatsNewSettingsRow } from '@/components/whats-new/WhatsNewSheet';
import { AcademyIntakeList } from '@/components/admin/AcademyIntakeList';
import { personMatches } from '@/lib/search/match';

type TFunc = ReturnType<typeof useTranslations>;

interface User {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'coach' | 'academy_coach' | 'runner' | 'core_runner' | 'academy_user' | 'viewer';
  groupId?: string;
  onboardingStatus?: string;
  approved?: boolean;
  approvedAt?: string | null;
  lastSeenAt?: string | null;
  createdAt?: string | null;
  /** In the גרעין — the flag (migration 091) OR the legacy role. See lib/core-runner. */
  isCoreRunner?: boolean;
  /** The maintenance window is keeping them out right now (server's verdict). */
  blocked?: boolean;
  /** A watch credential is on file — not `onboardingStatus`, which goes stale. */
  hasWatch?: boolean;
  /** Came in through the academy form — see AcademyIntakeList. */
  isAcademy?: boolean;
}

type Role = 'admin' | 'coach' | 'academy_coach' | 'runner' | 'core_runner' | 'academy_user' | 'viewer';

interface GroupOption {
  id: string;
  name: string;
}

// Single source of truth for a role's display label — 'core_runner' has its
// own settings-namespace key, and so do 'academy_coach'/'academy_user'
// (roleAcademyCoach / roleAcademyUser — until 2.40.131 they fell back to the
// English roleConfig label, so a Hebrew roster said "Academy Coach").
// Duplicating this per-component is exactly how it drifted before: the
// RoleDropdown picker had this special-casing, ConfirmDialog didn't, so
// confirming a change TO or FROM an academy role showed the raw
// "settings.academy_user" translation key instead of "Academy".
function getRoleLabel(role: Role, t: TFunc): string {
  if (role === 'core_runner') return t('coreRunner');
  if (role === 'academy_coach') return t('roleAcademyCoach');
  if (role === 'academy_user') return t('roleAcademyUser');
  return t(role);
}

const roleConfig = {
  admin: { label: 'Admin', bg: 'bg-purple-500/15', text: 'text-purple-800', border: 'border-purple-500/30', dot: 'bg-purple-400' },
  coach: { label: 'Coach', bg: 'bg-band-2/15', text: 'text-band-2-ink', border: 'border-band-2/30', dot: 'bg-band-2' },
  academy_coach: { label: 'Academy Coach', bg: 'bg-band-2/15', text: 'text-band-2-ink', border: 'border-band-2/30', dot: 'bg-band-2' },
  runner: { label: 'Runner', bg: 'bg-accent-600/15', text: 'text-accent-900', border: 'border-accent-600/30', dot: 'bg-accent-600' },
  core_runner: { label: 'Core Runner', bg: 'bg-accent-600/15', text: 'text-accent-900', border: 'border-accent-600/30', dot: 'bg-accent-600' },
  academy_user: { label: 'Academy', bg: 'bg-brand-600/15', text: 'text-brand-600', border: 'border-brand-600/30', dot: 'bg-brand-600' },
  viewer: { label: 'Viewer', bg: 'bg-ink-300/15', text: 'text-ink-400', border: 'border-ink-300/30', dot: 'bg-ink-300' },
};

/**
 * An address, or nothing.
 *
 * Login is Strava-only, so most members carry `strava_<id>@strava.madregot.local`
 * on their row. Printing it under their name filled the roster with a string that
 * looks like a contact detail, isn't one, and is the same for everybody except
 * the digits. Nothing is more honest than a fake inbox.
 */
function realAddress(email: string | null | undefined): string | null {
  const value = String(email || '').trim();
  return value && !value.toLowerCase().endsWith('.local') ? value : null;
}

/** How long somebody has been waiting — the queue's actual priority signal. */
function waitingSince(user: User, t: TFunc): string | null {
  if (!user.createdAt) return null;
  const days = Math.floor((Date.now() - new Date(user.createdAt).getTime()) / 86400000);
  return days <= 0 ? t('signedUpToday') : t('signedUpDaysAgo', { days });
}

/** One small state chip. Same four tones as the entry-queue cards. */
function StateChip({ tone, icon: Icon, label }: {
  tone: 'ok' | 'warn' | 'bad' | 'muted';
  icon: React.ComponentType<{ className?: string }>;
  label: string;
}) {
  const tones: Record<string, string> = {
    ok: 'bg-accent-600/15 text-accent-900 border-accent-600/25',
    warn: 'bg-band-3/20 text-band-3-ink border-band-3/30',
    // -ink, not accent-red: at 10px on its own tint the plain red was 4.09:1.
    bad: 'bg-accent-red/15 text-accent-red-ink border-accent-red/25',
    muted: 'bg-page text-ink-400 border-page',
  };
  return (
    <span className={cn('inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-3xs font-semibold border', tones[tone])}>
      <Icon className="w-2.5 h-2.5" />
      {label}
    </span>
  );
}

/**
 * What the approve tap actually did, in a sentence.
 *
 * The two outcomes are genuinely different and the admin needs to tell them
 * apart: during a maintenance window the release is the half that makes the
 * approval felt, and while the club is open there is nothing to release and
 * saying "removed from the block" would be a lie.
 */
function ApprovalOutcome({ outcome, mailFailed, t }: { outcome?: 'released' | 'approved'; mailFailed?: MailNotSentKey | null; t: TFunc }) {
  const tq = useTranslations('entryQueue');
  if (!outcome && !mailFailed) return null;
  const released = mailFailed ? mailFailed === 'resultReleasedMailFailed' : outcome === 'released';
  return (
    <p className={cn(
      'mt-2 text-xs font-semibold flex items-center gap-1.5',
      released ? 'text-accent-900' : 'text-ink-400',
    )}>
      {released ? <Unlock className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
      {mailFailed ? tq(mailFailed) : released ? t('approvedAndReleased') : t('approvedClubOpen')}
    </p>
  );
}

/**
 * The דבוקה picker, sitting next to the role picker on the same member row.
 *
 * Both facts about a member — what they may do (role) and which squad's paces
 * they are prescribed (דבוקה) — are now edited in one place. Before this, moving
 * somebody between squads meant leaving the roster entirely: the only staff path
 * was /api/athletes PUT, reachable from the athletes list, so the roster could
 * show a member's group (it already grouped rows by it) without being able to
 * fix it. `null` is a real choice, not an empty state: a brand-new member has no
 * squad yet and un-assigning one is how you park them.
 */
function GroupDropdown({ value, groups, onChange, disabled, t, warnEmpty = false }: {
  value: string | null | undefined;
  groups: GroupOption[];
  onChange: (groupId: string | null) => void;
  disabled: boolean;
  t: TFunc;
  /** The approvals card: no pack is something to fix before approving, so say so. */
  warnEmpty?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const current = groups.find(g => g.id === value);
  const resolved = current ? resolveGroup(current.name) : null;
  const warn = warnEmpty && !resolved;

  return (
    <>
      <button
        onClick={() => !disabled && setOpen(true)}
        disabled={disabled}
        className={cn(
          'flex items-center gap-1.5 px-2.5 min-h-[44px] rounded-lg border text-xs font-semibold transition-colors',
          warn ? 'border-band-3/30 bg-band-3/10 text-band-3-ink' : 'border-page text-ink-500 bg-page/60',
          disabled ? 'opacity-50 cursor-not-allowed' : 'hover:brightness-95 cursor-pointer'
        )}
      >
        <span
          className={cn('w-1.5 h-1.5 rounded-full shrink-0', warn && 'bg-band-3')}
          style={warn ? undefined : { backgroundColor: resolved ? resolved.hex : '#969696' }}
        />
        {resolved ? resolved.displayName : warn ? t('noGroupPick') : t('noGroup')}
        <ChevronDown className="h-3 w-3" />
      </button>

      <Sheet open={open} onOpenChange={setOpen} title={t('changeGroup')}>
        <div className="rounded-2xl bg-page/40 overflow-hidden divide-y divide-page/50">
          {groups.map(g => {
            const r = resolveGroup(g.name);
            return (
              <InsetRow
                key={g.id}
                label={r.displayName}
                onClick={() => { onChange(g.id); setOpen(false); }}
                trailing={g.id === value ? <CheckCircle2 className="h-4 w-4 text-brand-600" /> : <span className="w-4 h-4" />}
              />
            );
          })}
          <InsetRow
            label={t('noGroup')}
            onClick={() => { onChange(null); setOpen(false); }}
            trailing={!value ? <CheckCircle2 className="h-4 w-4 text-brand-600" /> : <span className="w-4 h-4" />}
          />
        </div>
      </Sheet>
    </>
  );
}

function RoleDropdown({ value, onChange, disabled, canGrantAdmin, t }: { value: Role; onChange: (role: Role) => void; disabled: boolean; canGrantAdmin: boolean; t: TFunc }) {
  const [open, setOpen] = useState(false);
  const config = roleConfig[value];

  return (
    <>
      <button
        onClick={() => !disabled && setOpen(true)}
        disabled={disabled}
        className={cn(
          // 44, not 38 (or the 30 of the old py-1.5): these are the point of
          // this screen, and three still fit one line of a 375 card.
          'flex items-center gap-2 px-3 min-h-[44px] rounded-lg border text-xs font-semibold transition-colors',
          config.bg, config.text, config.border,
          disabled ? 'opacity-50 cursor-not-allowed' : 'hover:brightness-125 cursor-pointer'
        )}
      >
        <span className={cn('w-1.5 h-1.5 rounded-full', config.dot)}></span>
        {getRoleLabel(value, t)}
        <ChevronDown className="h-3 w-3" />
      </button>

      {/* Native-style bottom sheet role picker — replaces the hand-rolled
          absolutely-positioned floating menu (no iOS equivalent for that). */}
      <Sheet open={open} onOpenChange={setOpen} title={t('changeRole')}>
        <div className="rounded-2xl bg-page/40 overflow-hidden divide-y divide-page/50">
          {allRoles
            // Only the club admin account may assign the Admin role; hide it for
            // everyone else. The server (PUT /api/admin/users) enforces this too.
            .filter(role => role !== 'admin' || canGrantAdmin)
            .map(role => {
              const isSelected = role === value;
              return (
                <InsetRow
                  key={role}
                  label={getRoleLabel(role, t)}
                  onClick={() => { onChange(role); setOpen(false); }}
                  trailing={isSelected ? <CheckCircle2 className="h-4 w-4 text-brand-600" /> : <span className="w-4 h-4" />}
                />
              );
            })}
        </div>
      </Sheet>
    </>
  );
}

// A filter-bar chip that opens a bottom sheet of tappable InsetRows — the
// mobile-native replacement for a raw `<select>` used for closed-but-longer
// option sets (role, group) where a SegmentedControl wouldn't fit a row.
function FilterPickerButton<T extends string>({ value, onChange, options, title, label }: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string }>;
  title: string;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find(o => o.value === value);
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 px-3 h-11 rounded-lg bg-page border border-page text-sm text-ink-700 hover:border-ink-300 transition-colors"
      >
        <span className="truncate max-w-[110px]">{current?.label ?? label}</span>
        <ChevronDown className="h-3.5 w-3.5 text-ink-400 shrink-0" />
      </button>
      <Sheet open={open} onOpenChange={setOpen} title={title}>
        <div className="rounded-2xl bg-page/40 overflow-hidden divide-y divide-page/50">
          {options.map(opt => (
            <InsetRow
              key={opt.value}
              label={opt.label}
              onClick={() => { onChange(opt.value); setOpen(false); }}
              trailing={opt.value === value ? <CheckCircle2 className="h-4 w-4 text-brand-600" /> : <span className="w-4 h-4" />}
            />
          ))}
        </div>
      </Sheet>
    </>
  );
}

interface ConfirmDialogProps {
  user: User;
  newRole: Role;
  onConfirm: () => void;
  onCancel: () => void;
  t: TFunc;
  tc: TFunc;
}

function ConfirmDialog({ user, newRole, onConfirm, onCancel, t, tc }: ConfirmDialogProps) {
  const warning =
    (newRole === 'admin' || newRole === 'coach') && user.role !== 'admin' && user.role !== 'coach'
      ? t('roleChangeWarnToCoach')
      : (newRole === 'runner' || newRole === 'core_runner' || newRole === 'viewer') && (user.role === 'admin' || user.role === 'coach')
        ? t('roleChangeWarnToAthlete')
        : '';

  const description = [
    t('changeRoleConfirm', { name: user.name, oldRole: getRoleLabel(user.role, t), newRole: getRoleLabel(newRole, t) }),
    warning,
  ].filter(Boolean).join(' ');

  return (
    <ConfirmSheet
      open
      onOpenChange={(o) => { if (!o) onCancel(); }}
      title={t('changeRole')}
      description={description}
      confirmLabel={t('confirmChange')}
      cancelLabel={tc('cancel')}
      danger={false}
      onConfirm={onConfirm}
    />
  );
}

interface TabPermission {
  role: string;
  tab: string;
  enabled: boolean;
}

const allTabs = [
  { key: 'dashboard' },
  // Admin-only by construction (nothing grants it), and listed here so it can be
  // GRANTED to a coach without a migration — everything behind it is staff-gated
  // server-side, so a coach who is given it gets a working screen.
  { key: 'control-room' },
  { key: 'plan/new' },
  { key: 'athletes' },
  { key: 'academy' },
  { key: 'groups' },
  { key: 'practice-attendance' },
  { key: 'workout-feedback' },
  { key: 'team-volume' },
  { key: 'activities' },
  { key: 'program' },
  { key: 'review' },
  { key: 'history' },
  { key: 'photos' },
  // Member-facing, and listed here so it can be granted per role without a
  // migration. Ungranted it is admin-only in the nav, but the page itself is
  // linked from every member's profile — see the note in lib/nav-items.ts.
  { key: 'records' },
  { key: 'settings' },
];

const allMobileTabs = [
  { key: 'dashboard' },
  { key: 'athletes' },
  { key: 'academy' },
  { key: 'activities' },
  { key: 'program' },
  { key: 'practice' },
  { key: 'photos' },
  { key: 'settings' },
];

// Each tab's name is its key in the `nav` messages; these are the ones whose nav
// key differs from the tab key. settingsTabLabels.test.ts checks both languages.
const TAB_NAV_KEY: Record<string, string> = {
  'control-room': 'controlRoom', 'plan/new': 'planner', 'practice-attendance': 'practiceAttendance',
  'workout-feedback': 'workoutFeedback', 'team-volume': 'teamVolume',
};

const allRoles: Role[] = ['admin', 'coach', 'academy_coach', 'runner', 'core_runner', 'academy_user', 'viewer'];

type SettingsTab = 'users' | 'tabs' | 'feedback' | 'notifications' | 'notifRouting' | 'reminders' | 'notifprefs' | 'personalInfo' | 'badges' | 'challenges' | 'store' | 'perks' | 'registrations' | 'coreRunners' | 'garminHistory';

// The detail screens `?tab=` can open. Keys only: their rows (name, icon, colour)
// live in Coach Tools, translated there.
const settingsTabs: SettingsTab[] = [
  // NOTE: 'registrations' is deliberately absent. Its row now opens the entry
  // queue, which holds the same people with their actual state. The old screen is
  // the submission LOG now, not a second queue: nothing that alerts an approver
  // points at it any more, it is reached by one labelled link from the bottom of
  // the entry queue, and it keeps only what it alone holds (the full log including
  // rejections, re-sending a join link, merging a Strava sign-in into an existing
  // member). Listed by hand in ALL_TAB_KEYS below rather than here.
  'users',
  // Directly under User Manager, because that is where somebody looking to tag a
  // person goes first — and the גרעין is no longer something the role dropdown there
  // can express (migration 091).
  'coreRunners',
  'tabs',
  'feedback',
  'notifications',
  // Directly under it: that row SENDS a notification, this one decides who
  // receives the club's automatic ones (bug report, pain flag, sign-up, the
  // health checks) and shows what every member gets. Migration 099.
  'notifRouting',
  'badges',
  'challenges',
  'store',
  'perks',
  // A repair tool rather than a manager: it pulls the Garmin history that the
  // 100-activity sync never asked for (see lib/garmin/history-backfill.ts). Last
  // in the list because it is something you reach for when a PR looks wrong, not
  // something you visit.
  'garminHistory',
];

// getOnboardingStep is gone with the two chips it fed. It read a Google →
// Garmin funnel that no longer exists — sign-in is Strava-only, so "Google" was
// grey for every member forever — and it decided "has a watch" from
// onboarding_status, which still says garmin_authed for people whose credential
// has since been cleared. Both facts now come from the credentials themselves
// (User.hasWatch, resolved server-side in /api/admin/users).

export default function SettingsPage() {
  const t = useTranslations('settings');
  const tNav = useTranslations('nav');
  const tFailed = useTranslations('manageMembersSheets');
  const tPeople = useTranslations('accessPeople');
  const tc = useTranslations('common');

  // null = the Settings landing (iOS-style list); a value = a detail screen
  // open. The 8 "ניהול" rows now live in Coach Tools and link here with
  // ?tab=<key> so their detail screens still open directly, no duplication.
  // personalInfo/notifprefs aren't in that grid (they're their own always-
  // visible rows above it) but are still real, refreshable deep-link targets.
  const router = useRouter();
  const searchParams = useSearchParams();
  // 'reminders' is listed by hand because it has a detail screen (ReminderConfig)
  // but no entry in `settingsTabs` — so Coach Tools' ?tab=reminders link was
  // being rejected here and silently dropped the reader on the landing list.
  const ALL_TAB_KEYS: SettingsTab[] = [...settingsTabs, 'personalInfo', 'notifprefs', 'reminders', 'registrations'];
  const [activeTab, setActiveTabState] = useState<SettingsTab | null>(() => {
    const tab = searchParams.get('tab');
    return ALL_TAB_KEYS.includes(tab as SettingsTab) ? (tab as SettingsTab) : null;
  });
  // Keeps the URL in sync with whichever detail screen is open — without
  // this, opening a tab via setActiveTab (as opposed to a real ?tab= link)
  // left the URL at bare /dashboard/settings, so refreshing while inside any
  // such screen silently dropped back to the landing grid instead of staying
  // put. replace (not push) so tab switches don't pile up browser history.
  const setActiveTab = (tab: SettingsTab | null) => {
    setActiveTabState(tab);
    router.replace(tab ? `/dashboard/settings?tab=${tab}` : '/dashboard/settings');
  };
  // The signed-in athlete's own id — powers the personal notification-prefs
  // detail (coaches are athletes too; null if this account has no athlete row).
  // Read on the first render so the prefs request starts (and the persisted cache
  // paints) without waiting for a mount effect — see src/lib/use-athlete-id.ts.
  const notifPrefsAthleteId = useAthleteId();
  const [users, setUsers] = useState<User[]>([]);
  // These three start true meaning "not fetched yet" — the fetches are lazy now
  // (see the activeTab effect below), so the flag has to already be set when the
  // screen that reads it first renders, or it flashes an empty roster / "no
  // feedback yet" for a frame before its request has even started. Each is only
  // ever read inside its own detail screen, so one staying true forever because
  // that screen was never opened costs nothing.
  const [loading, setLoading] = useState(true);
  // Whether the signed-in account may grant the admin role. Still computed from
  // the address, because ADMIN_GRANTER_EMAIL is the club account and not affected
  // by the synthetic-email problem below. The server re-checks it anyway.
  const [canGrantAdminHere, setCanGrantAdminHere] = useState(false);
  const [updatingUsers, setUpdatingUsers] = useState<Set<string>>(new Set());
  const [savedUsers, setSavedUsers] = useState<Set<string>>(new Set());
  const [error, setError] = useState<React.ReactNode>(null);
  const [pendingChange, setPendingChange] = useState<{ user: User; newRole: Role } | null>(null);
  const { ask: askCore, sheet: coreSheet } = useCoreConfirm();
  const [pendingDelete, setPendingDelete] = useState<User | null>(null);
  const [permissions, setPermissions] = useState<TabPermission[]>([]);
  const [savedPermissions, setSavedPermissions] = useState<TabPermission[]>([]);
  const [permissionsLoading, setPermissionsLoading] = useState(true);
  const [savingPermissions, setSavingPermissions] = useState(false);
  const [mobilePermissions, setMobilePermissions] = useState<TabPermission[]>([]);
  const [savedMobilePermissions, setSavedMobilePermissions] = useState<TabPermission[]>([]);
  const [mobilePermissionsLoading, setMobilePermissionsLoading] = useState(true);
  const [savingMobilePermissions, setSavingMobilePermissions] = useState(false);
  // Group names, to label the group sub-sections in User Manager. Same SWR key
  // the Header holds on every screen, so this is a cache read; keyed on the tab
  // so the landing still doesn't ask for it.
  const { data: groupsData } = useApi<{ groups?: Array<{ id: string; name: string }> }>(
    activeTab === 'users' ? '/api/groups' : null,
  );
  const groupsById: Record<string, string> = {};
  (groupsData?.groups || []).forEach(g => { groupsById[g.id] = g.name; });
  // Squads in the order the club thinks of them (1, 2, 3) rather than however
  // /api/groups happened to return them, so the picker reads the same as the
  // filter bar above it and the section headers below.
  const groupOptions: GroupOption[] = [...(groupsData?.groups || [])].sort(
    (a, b) => resolveGroup(a.name).index - resolveGroup(b.name).index,
  );
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  const [uSearch, setUSearch] = useState('');
  const [uRole, setURole] = useState<'all' | Role>('all');
  const [uGroup, setUGroup] = useState<'all' | '0' | '1' | '2' | 'none'>('all');
  const [uGarmin, setUGarmin] = useState<'all' | 'with' | 'without'>('all');
  // Is the maintenance window on, per the roster response — the second door.
  const [maintenanceOn, setMaintenanceOn] = useState(false);
  // Show only people the window is currently keeping out. Only offered while it
  // is on, because otherwise it filters to nobody and reads as a broken screen.
  const [uBlockedOnly, setUBlockedOnly] = useState(false);
  /**
   * What the last approve actually DID, per member.
   *
   * 'released' = approved and taken off the maintenance block; 'approved' = the
   * club was open, so there was nothing to release. This exists because the
   * release was invisible: the endpoint has released people since 2.39.127 and
   * the only way to find out was to read the response in devtools or ask the
   * member. An action whose effect you can't see is an action you can't trust.
   */
  const [approveOutcome, setApproveOutcome] = useState<Record<string, 'released' | 'approved'>>({});
  // …and the words when the mail to them did not go. They stay until the next action on that person: somebody has to tell them.
  const [approveMailFailed, setApproveMailFailed] = useState<Record<string, MailNotSentKey | null>>({});
  const beginAction = (id: string) => {
    setUpdatingUsers(prev => new Set(prev).add(id));
    setApproveMailFailed(prev => ({ ...prev, [id]: null }));
  };

  useEffect(() => {
    const me = localStorage.getItem('coach_email') || localStorage.getItem('athlete_email') || '';
    setCanGrantAdminHere(canGrantAdmin(me));
  }, []);

  // Approver rights come from the server, not from the address in localStorage.
  // Two reasons the old way was wrong: localStorage is not identity, and an
  // account signed in through Strava carries a synthetic address that can never
  // match APPROVER_EMAILS — so the Approve button vanished for a genuine
  // approver. /api/auth/me resolves it from the athlete row (migration 084) or
  // the literal, whichever says yes. The Header holds this same SWR key on every
  // screen, so this is a cache read rather than another request.
  const { data: meData } = useApi<{ canApprove?: boolean }>('/api/auth/me');
  const canApproveHere = !!meData?.canApprove;

  // Drives the badge on the "הרשמות" row. Same SWR key the queue itself reads,
  // so opening it is a cache hit and the count on the landing can't disagree
  // with the list inside.
  const pendingRegistrations = usePendingRegistrationsCount(canApproveHere);

  // Which datasets have already been requested, so re-opening a detail screen
  // (or bouncing back to the landing and in again) doesn't refetch. The mutation
  // handlers below call their fetcher directly and deliberately bypass this.
  const requested = useRef(new Set<string>());
  const loadOnce = (key: string, load: () => void) => {
    if (requested.current.has(key)) return;
    requested.current.add(key);
    load();
  };

  // Load per detail screen, not on mount. This page is a landing list of rows
  // that drill into detail screens, and it used to open five requests before
  // rendering any of it — the whole roster, both permission matrices and every
  // feedback item — for a screen showing three rows, none of which use any of
  // it. Worse, the render was gated on `if (loading)`, so the landing sat behind
  // a full-page spinner waiting for /api/admin/users to deliver data it never
  // displayed. Landing is now zero requests, and each screen pays only for
  // itself. `activeTab` is already set from ?tab= on the first render, so a
  // deep link straight into a screen still fetches immediately.
  useEffect(() => {
    if (activeTab === 'users') {
      loadOnce('users', fetchUsers);
    } else if (activeTab === 'tabs') {
      loadOnce('permissions', fetchPermissions);
      loadOnce('mobilePermissions', fetchMobilePermissions);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const toggleSection = (key: string) =>
    setCollapsedSections(prev => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  // One member row (used inside the role/group sections of User Manager).
  const renderUserRow = (user: User) => {
    const isAdmin = user.role === 'admin';
    let lastSeenLabel = t('never');
    // accent-900, not accent-600: the green at 11px on the grey card was 2.7:1.
    let lastSeenColor = 'text-ink-400';
    if (user.lastSeenAt) {
      const hoursAgo = (Date.now() - new Date(user.lastSeenAt).getTime()) / 3600000;
      if (hoursAgo < 1) { lastSeenLabel = t('online'); lastSeenColor = 'text-accent-900'; }
      else if (hoursAgo < 24) { lastSeenLabel = t('hoursAgo', { hours: Math.floor(hoursAgo) }); lastSeenColor = 'text-accent-900'; }
      else { lastSeenLabel = t('daysAgo', { days: Math.floor(hoursAgo / 24) }); lastSeenColor = hoursAgo < 72 ? 'text-ink-400' : 'text-ink-400'; }
    }
    return (
      <div
        key={user.id}
        className={cn(
          'p-3.5 rounded-xl transition-all',
          isAdmin
            ? 'bg-purple-500/5 border border-purple-500/20'
            : 'bg-page/40 border border-transparent hover:border-page/50 hover:bg-page/60'
        )}
      >
      <div className="flex items-center gap-3">
        {/* `user.id` is athletes.id — /api/admin/users reads straight off that
            table — so both halves of the identity link to the same profile. Two
            SEPARATE links rather than one around the whole block, because the
            second line carries chips and the block sits beside a delete button;
            keeping the target on the face and the name leaves every control in
            this row exactly as tappable as it was. */}
        <AthleteLink athleteId={user.id} name={user.name} className={cn('w-11 h-11 rounded-full flex items-center justify-center shrink-0', isAdmin ? 'bg-purple-500/20' : 'bg-page/50')}>
          {isAdmin ? (
            <Shield className="w-4.5 h-4.5 text-purple-600" />
          ) : (
            <span className="text-xs font-bold text-ink-500">{user.name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)}</span>
          )}
        </AthleteLink>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            {/* The WCAG 24 floor, not 44: the 44px face beside it is the same link. */}
            <AthleteLink athleteId={user.id} name={user.name} className="inline-flex min-h-[24px] min-w-0 items-center">
              <p className="text-sm font-semibold text-ink-700 truncate" dir="auto">{user.name}</p>
            </AthleteLink>
            {/* No role badge here: the role control two lines below already says
                "מנהל", and printing it twice on one card read as two different
                facts. The purple shield avatar is the at-a-glance admin marker. */}
            {user.isCoreRunner && <span className="text-xs" title={CORE_RUNNER_LABEL}>{CORE_RUNNER_MARK}</span>}
          </div>
          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
            {/* A real address if there is one; otherwise say how they signed in
                rather than printing a synthetic mailbox nobody can write to. */}
            <span className="text-xs text-ink-400 truncate">{realAddress(user.email) || t('stravaSignIn')}</span>
            <span className={cn('text-2xs font-medium', lastSeenColor)}>{lastSeenLabel}</span>
            {/* Credentials, not onboarding_status — that column still said
                garmin_authed for people whose credential had been cleared. */}
            {user.hasWatch && <StateChip tone="ok" icon={Watch} label={t('watchConnected')} />}
            {user.approved === false && (
              <span className="text-3xs font-bold px-1.5 py-0.5 rounded bg-accent-red/15 text-accent-red-ink border border-accent-red/20">{t('pending')}</span>
            )}
            {/* Approved, active, and still can't open the app. This is the state
                that had no name anywhere before. */}
            {user.blocked && <StateChip tone="bad" icon={Lock} label={t('blockedByMaintenance')} />}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {savedUsers.has(user.id) && <CheckCircle2 className="w-4 h-4 text-accent-600" />}
          {updatingUsers.has(user.id) && <Loader2 className="w-4 h-4 text-ink-400 animate-spin" />}
          {!isAdmin && (
            <button
              onClick={() => setPendingDelete(user)}
              disabled={updatingUsers.has(user.id)}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center text-ink-400 hover:text-accent-red active:text-accent-red hover:bg-accent-red/10 active:bg-accent-red/10 rounded-lg transition-colors disabled:opacity-50"
              title={t('deleteUser')}
              aria-label={t('deleteUser')}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* The three things a member actually gets managed on, on one line.
          Own row rather than trailing the name, because at 402px three controls
          plus a name and an address do not fit side by side — the pickers were
          what got squeezed, and they are the point of this screen.
          Role is admin-protected (as before); the דבוקה and the גרעין are not,
          because both are orthogonal to the role — a coach can be in the גרעין,
          and the club admin still runs with a squad. */}
      {/* Full card width, NOT indented under the name. The ps-[52px] that used
          to align these with the name spent 52 of the card's 328px, leaving 246
          for three controls that measure 239 + 16 of gaps — so the גרעין button
          orphaned onto a second line on every single row and the block read as
          a broken staircase. Alignment with the name is worth less than the
          three controls sitting on one line. */}
      <div className="mt-2.5 flex items-center gap-2 flex-wrap">
        {isAdmin ? (
          <span className={cn('flex items-center gap-1.5 px-2.5 min-h-[44px] rounded-lg border text-xs font-semibold', roleConfig.admin.bg, roleConfig.admin.text, roleConfig.admin.border)}>
            <span className={cn('w-1.5 h-1.5 rounded-full', roleConfig.admin.dot)} />
            {getRoleLabel('admin', t)}
          </span>
        ) : (
          <RoleDropdown value={user.role} onChange={(role) => handleRoleSelect(user, role)} disabled={updatingUsers.has(user.id)} canGrantAdmin={canGrantAdminHere} t={t} />
        )}
        <GroupDropdown
          value={user.groupId}
          groups={groupOptions}
          onChange={(groupId) => handleGroupSelect(user, groupId)}
          disabled={updatingUsers.has(user.id)}
          t={t}
        />
        <button
          onClick={() => handleCoreToggle(user)}
          disabled={updatingUsers.has(user.id)}
          aria-pressed={!!user.isCoreRunner}
          className={cn(
            'flex items-center gap-1.5 px-2.5 min-h-[44px] rounded-lg border text-xs font-semibold transition-colors disabled:opacity-50',
            user.isCoreRunner
              ? 'bg-accent-600/15 text-accent-900 border-accent-600/30'
              : 'bg-page/60 text-ink-400 border-page'
          )}
        >
          <span>{CORE_RUNNER_MARK}</span>
          {t('coreRunner')}
        </button>
        {/* Let them in without leaving the roster. Same endpoint as approve —
            it is idempotent on an already-approved row and releases from the
            window, which is precisely what this person needs and nothing else. */}
        {user.blocked && canApproveHere && (
          <button
            onClick={() => handleApprove(user)}
            disabled={updatingUsers.has(user.id)}
            className="flex items-center gap-1.5 px-2.5 min-h-[44px] rounded-lg border border-accent-red/30 bg-accent-red/10 text-xs font-semibold text-accent-red-ink transition-colors hover:bg-accent-red/20 disabled:opacity-50"
          >
            <Unlock className="w-3.5 h-3.5" />
            {t('releaseFromBlock')}
          </button>
        )}
      </div>
      <ApprovalOutcome outcome={approveOutcome[user.id]} mailFailed={approveMailFailed[user.id]} t={t} />
      </div>
    );
  };

  const fetchPermissions = async () => {
    try {
      setPermissionsLoading(true);
      const response = await fetch('/api/admin/tab-permissions', { headers: await apiHeaders() });
      if (!response.ok) throw new Error('Failed to fetch permissions');
      const data = await response.json();
      setPermissions(data.permissions || []);
      setSavedPermissions(data.permissions || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load permissions');
    } finally {
      setPermissionsLoading(false);
    }
  };

  const fetchMobilePermissions = async () => {
    try {
      setMobilePermissionsLoading(true);
      // GET is requireStaff (03.12): send the bearer.
      const response = await fetch('/api/admin/mobile-tab-permissions', { headers: await apiHeaders() });
      if (!response.ok) {
        setMobilePermissions([]);
        setSavedMobilePermissions([]);
        return;
      }
      const data = await response.json();
      setMobilePermissions(data.permissions || []);
      setSavedMobilePermissions(data.permissions || []);
    } catch {
      setMobilePermissions([]);
      setSavedMobilePermissions([]);
    } finally {
      setMobilePermissionsLoading(false);
    }
  };

  const toggleMobilePermission = (role: string, tab: string, currentEnabled: boolean) => {
    setMobilePermissions(prev =>
      prev.map(p => p.role === role && p.tab === tab ? { ...p, enabled: !currentEnabled } : p)
    );
  };

  const hasMobilePermissionChanges = mobilePermissions.some(p => {
    const saved = savedMobilePermissions.find(s => s.role === p.role && s.tab === p.tab);
    return saved?.enabled !== p.enabled;
  });

  const saveMobilePermissions = async () => {
    setSavingMobilePermissions(true);
    try {
      const changed = mobilePermissions.filter(p => {
        const saved = savedMobilePermissions.find(s => s.role === p.role && s.tab === p.tab);
        return saved?.enabled !== p.enabled;
      });
      // One token read for the whole batch, not one per changed row.
      const headers = await bearerHeaders();
      const answers = await Promise.all(
        changed.map(p =>
          fetch('/api/admin/mobile-tab-permissions', {
            method: 'PUT',
            headers,
            body: JSON.stringify({ role: p.role, tab: p.tab, enabled: p.enabled }),
          })
        )
      );
      // A refusal is not saved: the changes stay marked, and another save sends them again.
      if (answers.some(r => !r.ok)) throw new Error(tFailed('saveFailed'));
      setSavedMobilePermissions([...mobilePermissions]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save mobile permissions');
    } finally {
      setSavingMobilePermissions(false);
    }
  };

  const discardMobilePermissionChanges = () => {
    setMobilePermissions([...savedMobilePermissions]);
  };

  const isMobileTabEnabled = (role: string, tab: string) => {
    const perm = mobilePermissions.find(p => p.role === role && p.tab === tab);
    return perm?.enabled ?? false;
  };

  const togglePermission = (role: string, tab: string, currentEnabled: boolean) => {
    setPermissions(prev =>
      prev.map(p => p.role === role && p.tab === tab ? { ...p, enabled: !currentEnabled } : p)
    );
  };

  const hasPermissionChanges = permissions.some(p => {
    const saved = savedPermissions.find(s => s.role === p.role && s.tab === p.tab);
    return saved?.enabled !== p.enabled;
  });

  const savePermissions = async () => {
    setSavingPermissions(true);
    try {
      const changed = permissions.filter(p => {
        const saved = savedPermissions.find(s => s.role === p.role && s.tab === p.tab);
        return saved?.enabled !== p.enabled;
      });
      const headers = await bearerHeaders();
      const answers = await Promise.all(
        changed.map(p =>
          fetch('/api/admin/tab-permissions', {
            method: 'PUT',
            headers,
            body: JSON.stringify({ role: p.role, tab: p.tab, enabled: p.enabled }),
          })
        )
      );
      if (answers.some(r => !r.ok)) throw new Error(tFailed('saveFailed'));
      setSavedPermissions([...permissions]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save permissions');
    } finally {
      setSavingPermissions(false);
    }
  };

  const discardPermissionChanges = () => {
    setPermissions([...savedPermissions]);
  };

  const isTabEnabled = (role: string, tab: string) => {
    const perm = permissions.find(p => p.role === role && p.tab === tab);
    return perm?.enabled ?? false;
  };

  const fetchUsers = async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await fetch('/api/admin/users', { headers: await apiHeaders() });
      if (!response.ok) throw new Error('Failed to fetch users');
      const data = await response.json();
      setUsers(data.users || []);
      setMaintenanceOn(!!data.maintenance);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load users');
    } finally {
      setLoading(false);
    }
  };

  /**
   * Approve — which is also "let them in".
   *
   * One request opens both doors: it sets `approved` AND adds the athlete to the
   * maintenance allowlist (see lib/maintenance-release.ts). That has been true
   * since 2.39.127 and completely invisible here, which is why "does approving
   * remove the block?" kept being an open question. The response says which of
   * the two happened, and now so does the screen.
   *
   * Safe to call on somebody already approved: the release is idempotent and the
   * row is not rewritten — that is exactly the path the "שחרר" button uses.
   */
  const handleApprove = async (user: User) => {
    beginAction(user.id);
    try {
      // The approver is taken from the verified session server-side — sending it
      // from here would only be advisory.
      const response = await fetch('/api/admin/approve', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ athleteId: user.id }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        const refused = approveRefusal(response.status, data);
        if (refused) { setError(<ApproveRefused refusal={refused} />); return; }
        throw new Error(data.error === 'group_required' ? t('pickPackFirst') : data.error || data.message || 'Failed to approve');
      }
      const result = await response.json().catch(() => ({}));
      await fetchUsers();
      setApproveMailFailed(prev => ({ ...prev, [user.id]: mailNotSentKey(result) }));
      setApproveOutcome(prev => ({ ...prev, [user.id]: result.released ? 'released' : 'approved' }));
      setSavedUsers(prev => new Set(prev).add(user.id));
      setTimeout(() => {
        setSavedUsers(prev => { const s = new Set(prev); s.delete(user.id); return s; });
      }, 2000);
      // Longer than the tick: this is a sentence to read, not a flash of state.
      setTimeout(() => {
        setApproveOutcome(prev => { const n = { ...prev }; delete n[user.id]; return n; });
      }, 8000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to approve user');
    } finally {
      setUpdatingUsers(prev => { const s = new Set(prev); s.delete(user.id); return s; });
    }
  };

  const handleDelete = async () => {
    if (!pendingDelete) return;
    const user = pendingDelete;
    setPendingDelete(null);
    beginAction(user.id);
    try {
      const response = await fetch(`/api/admin/users?id=${user.id}`, { method: 'DELETE', headers: await apiHeaders() });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Failed to delete');
      }
      await fetchUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete user');
    } finally {
      setUpdatingUsers(prev => { const s = new Set(prev); s.delete(user.id); return s; });
    }
  };

  const handleRoleSelect = (user: User, newRole: Role) => {
    if (newRole === user.role) return;
    setPendingChange({ user, newRole });
  };

  /**
   * One saving wrapper for the two non-role edits, so both get the spinner, the
   * green tick and the same failure behaviour (surface the message AND refetch,
   * because a half-applied write must not be left on screen as if it took).
   * Deliberately no confirmation step, unlike the role change: moving somebody
   * between squads or in and out of the גרעין is reversible in one more tap,
   * whereas a role change can hand out or revoke staff access.
   */
  const saveUserEdit = async (user: User, run: () => Promise<Response>, fallback: string) => {
    beginAction(user.id);
    setSavedUsers(prev => { const s = new Set(prev); s.delete(user.id); return s; });
    try {
      const response = await run();
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.detail || data.message || data.error || fallback);
      }
      await fetchUsers();
      setSavedUsers(prev => new Set(prev).add(user.id));
      setTimeout(() => {
        setSavedUsers(prev => { const s = new Set(prev); s.delete(user.id); return s; });
      }, 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
      fetchUsers();
    } finally {
      setUpdatingUsers(prev => { const s = new Set(prev); s.delete(user.id); return s; });
    }
  };

  // Staff group changes go through /api/athletes PUT — the same handler the
  // athletes list uses — not /api/athletes/update-group, which is the ungated
  // sign-up path and would reject an already-active member anyway.
  const handleGroupSelect = (user: User, groupId: string | null) =>
    groupId === (user.groupId || null)
      ? undefined
      : saveUserEdit(
          user,
          async () => fetch('/api/athletes', {
            method: 'PUT',
            headers: await apiHeaders(true),
            body: JSON.stringify({ id: user.id, groupId }),
          }),
          t('failedToUpdateGroup'),
        );

  // The גרעין keeps its own route on purpose: /api/admin/users PUT writes `role`,
  // and migration 091 exists precisely to stop membership from being a role.
  const handleCoreToggle = async (user: User) => {
    // Asked first (CoreAddConfirm): who it is and the pushes; the sheet does the save.
    const res = await askCore({ id: user.id, name: user.name || '' }, !user.isCoreRunner);
    if (!res) return;
    await saveUserEdit(user, async () => res, t('failedToUpdateCoreRunner'));
  };

  const confirmRoleChange = async () => {
    if (!pendingChange) return;
    const { user, newRole } = pendingChange;
    setPendingChange(null);

    beginAction(user.id);
    setSavedUsers(prev => { const s = new Set(prev); s.delete(user.id); return s; });

    try {
      // No actorEmail — who may grant a role (and specifically who may grant
      // 'admin') is decided from the verified session server-side.
      const response = await fetch('/api/admin/users', {
        method: 'PUT',
        headers: await apiHeaders(true),
        body: JSON.stringify({ email: user.email, role: newRole }),
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.code === 'last_admin' ? tPeople('errLastAdmin') : data.message || data.error || 'Failed to update user role');
      }

      await fetchUsers();
      setSavedUsers(prev => new Set(prev).add(user.id));
      setTimeout(() => {
        setSavedUsers(prev => { const s = new Set(prev); s.delete(user.id); return s; });
      }, 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user');
      fetchUsers();
    } finally {
      setUpdatingUsers(prev => { const s = new Set(prev); s.delete(user.id); return s; });
    }
  };

  // Oldest signup first: somebody who has been waiting a week outranks somebody
  // who signed up an hour ago, and the previous order was by email address.
  // Academy applicants are NOT here: they wait on the academy's calls, not on an
  // approve tap, and get their own group below (AcademyIntakeList).
  const pendingUsers = users
    .filter(u => u.approved === false && !u.isAcademy)
    .sort((a, b) => (a.createdAt || '9999').localeCompare(b.createdAt || '9999'));
  const academyApplicants = users.filter(u => u.approved === false && u.isAcademy);
  const allActiveUsers = users.filter(u => u.approved !== false);
  // Approved and still shut out — the state that has no other name on any screen.
  const blockedActive = allActiveUsers.filter(u => u.blocked);
  // Apply the User Manager filter bar (name / role / group / garmin).
  const activeUsers = allActiveUsers.filter(u => {
    if (uSearch.trim()) {
      const q = uSearch.trim().toLowerCase();
      if (!personMatches(u.name, q, u.email)) return false;
    }
    if (uRole !== 'all' && u.role !== uRole) return false;
    if (uGroup !== 'all') {
      const idx = u.groupId ? resolveGroup(groupsById[u.groupId]).index : -1;
      if (uGroup === 'none' ? idx >= 0 : idx !== Number(uGroup)) return false;
    }
    if (uGarmin !== 'all') {
      // Credentials on file, not `onboarding_status`: every member has a declared
      // source and only some have anything behind it, so the old filter answered
      // a different question than the one on the button.
      const hasWatch = !!u.hasWatch;
      if (uGarmin === 'with' ? !hasWatch : hasWatch) return false;
    }
    if (uBlockedOnly && !u.blocked) return false;
    return true;
  });
  const uFiltersActive =
    uSearch.trim() !== '' || uRole !== 'all' || uGroup !== 'all' || uGarmin !== 'all' || uBlockedOnly;

  return (
    <div className="max-w-4xl mx-auto">
      {coreSheet}
      {pendingChange && (
        <ConfirmDialog
          user={pendingChange.user}
          newRole={pendingChange.newRole}
          onConfirm={confirmRoleChange}
          onCancel={() => setPendingChange(null)}
          t={t}
          tc={tc}
        />
      )}

      <ConfirmSheet
        open={!!pendingDelete}
        onOpenChange={(o) => { if (!o) setPendingDelete(null); }}
        title={t('deleteUser')}
        description={pendingDelete ? t('deleteUserConfirm', { name: pendingDelete.name, email: pendingDelete.email }) : undefined}
        confirmLabel={t('deleteUser')}
        cancelLabel={tc('cancel')}
        onConfirm={handleDelete}
      />

      {/* ═══ HEADER — large title on the landing; back-nav on a detail screen ═══ */}
      {activeTab === null ? (
        <div className="mb-5">
          <h1 className="text-3xl font-extrabold text-ink-700 tracking-tight" dir="rtl">{t('title')}</h1>
        </div>
      ) : (
        <BackNav label={t('title')} onBack={() => setActiveTab(null)} className="mb-4" />
      )}

      {/* ═══ LANDING — iOS-Settings inset lists (drill into detail screens) ═══ */}
      {activeTab === null && (
        <>
          {/* People waiting to be let into the club — first thing an approver
              sees, with the count on the row so the answer to "is anyone
              waiting?" costs no taps at all. Hidden entirely for everyone else:
              this screen is a list of strangers' email addresses. */}
          {canApproveHere && (
            <InsetSection>
              <InsetRow
                icon={UserPlus}
                iconBg="bg-accent-600"
                label={t('registrations')}
                sublabel={
                  pendingRegistrations === null
                    ? undefined
                    : pendingRegistrations === 0
                      ? t('registrationsNoneWaiting')
                      : t('registrationsWaiting', { count: pendingRegistrations })
                }
                // Straight to the entry queue, which now holds these people too:
                // 23 of the 24 pending "requests" are existing members who already
                // had a card there, so two screens were listing the same club and
                // the settings one couldn't see anybody's actual state.
                onClick={() => router.push('/dashboard/entry-queue?bucket=waiting')}
                trailing={
                  <span className="flex items-center gap-2 shrink-0">
                    {!!pendingRegistrations && (
                      <span className="min-w-[22px] px-1.5 py-0.5 rounded-pill bg-accent-red text-white text-2xs font-bold text-center tabular-nums">
                        {pendingRegistrations}
                      </span>
                    )}
                    <ChevronRight className="h-4 w-4 text-ink-400 shrink-0 rotate-180" />
                  </span>
                }
              />
            </InsetSection>
          )}

          {/* Challenge Manager, back on the Settings landing.
              The other 9 management rows live only in Coach Tools (see the
              comment above ALL_TAB_KEYS) and that stays true — but "create a
              challenge" is the one of them an admin goes looking for *in
              Settings*, and until now the only way in was Coach Tools or a
              hand-typed ?tab=challenges. Same detail screen either way. */}
          {canApproveHere && (
            <InsetSection header={t('management')}>
              <InsetRow
                icon={Trophy}
                iconBg="bg-band-3"
                label={t('challengeManager')}
                onClick={() => setActiveTab('challenges')}
                trailing={<ChevronRight className="h-4 w-4 text-ink-400 shrink-0 rotate-180" />}
              />
            </InsetSection>
          )}

          {/* First card: maintenance toggle + reminders, grouped like the reference. */}
          <InsetSection>
            <MaintenanceRow />
            <CoachTourSwitchRow />
            <CoachSpaceSwitchRow />
            <InsetRow
              icon={UserIcon}
              iconBg="bg-violet-500"
              label={t('personalInfo')}
              onClick={() => setActiveTab('personalInfo')}
              trailing={<ChevronRight className="h-4 w-4 text-ink-400 shrink-0 rotate-180" />}
            />
            <InsetRow
              icon={BellRing}
              iconBg="bg-accent-red"
              label={t('notificationPrefs')}
              onClick={() => setActiveTab('notifprefs')}
              trailing={<ChevronRight className="h-4 w-4 text-ink-400 shrink-0 rotate-180" />}
            />
            <MapPrefsRow />
            {/* The half of the what's-new module that is not a popup: closing the
                sheet is final, which is only honest because this row never goes
                away. Hides itself when there is nothing to show. */}
            <WhatsNewSettingsRow />
          </InsetSection>

          {/* Allowlist editor — only appears while maintenance is on. */}
          <MaintenanceAllowlist />

          {/* Moved here from the (now hero-only) home page — a settings-style
              tip, self-dismissible, doesn't belong on a "what do I do today" screen. */}
          <div className="mb-5">
            <WatchAlertsCard />
          </div>
        </>
      )}

      {/* Registrations detail — the /register approval queue. The component
          re-checks canApprove against /api/auth/me itself, so a hand-typed
          ?tab=registrations doesn't get a list. */}
      {activeTab === 'registrations' && <RegistrationsQueue />}

      {/* Reminders detail */}
      {activeTab === 'reminders' && <ReminderConfig />}

      {/* Garmin history import — the repair tool for the 100-activity sync cap.
          Staff-gated by the route it calls, same as every other tab here. */}
      {activeTab === 'garminHistory' && <GarminHistoryImport />}

      {/* Notification preferences detail (per-user category toggles) */}
      {activeTab === 'notifprefs' && notifPrefsAthleteId && <NotificationPrefs athleteId={notifPrefsAthleteId} />}
      {activeTab === 'notifprefs' && !notifPrefsAthleteId && (
        <p className="text-sm text-ink-400 text-center py-10" dir="auto">{t('notifPrefsSignIn')}</p>
      )}

      {/* Personal info detail (birth date / gender / shoe size) */}
      {activeTab === 'personalInfo' && notifPrefsAthleteId && <PersonalInfo athleteId={notifPrefsAthleteId} />}
      {activeTab === 'personalInfo' && !notifPrefsAthleteId && (
        <p className="text-sm text-ink-400 text-center py-10" dir="auto">{t('personalInfoSignIn')}</p>
      )}

      {error && (
        <div className="mb-6 p-4 bg-accent-red/10 border border-accent-red/20 rounded-xl flex items-center gap-3">
          <AlertTriangle className="w-4 h-4 text-accent-red shrink-0" />
          <p className="text-accent-red text-sm">{error}</p>
          <button onClick={() => setError(null)} className="ms-auto min-h-[44px] min-w-[44px] flex items-center justify-center text-accent-red hover:text-accent-red -my-2 -me-2">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* User Manager Tab — the roster spinner belongs HERE, not around the whole
          page: the landing and every other detail screen render without it. */}
      {activeTab === 'users' && loading && <LoadingBlock className="min-h-[60vh]" size={32} />}
      {activeTab === 'users' && !loading && (
        <div className="space-y-4">
          {/* ═══ THE SECOND DOOR ═══
              A roster that shows only `approved` is a roster that lies while a
              maintenance window is open: 19 of 28 members were approved AND
              locked out at the same time, and nothing on this screen said so.
              The count is the server's own verdict per member, and the row is a
              way out — either into the queue panel, which shows one card per
              person, or straight to a filter of exactly who it costs. */}
          {maintenanceOn && (
            <div className="rounded-2xl border border-accent-red/30 bg-accent-red/5 p-4">
              <div className="flex flex-wrap items-center gap-3">
                <span className="w-9 h-9 rounded-full bg-accent-red/15 flex items-center justify-center shrink-0">
                  <Wrench className="w-4 h-4 text-accent-red" />
                </span>
                <div className="flex-1 min-w-[160px]">
                  <p className="text-sm font-semibold text-accent-red">{t('maintenanceUsersTitle')}</p>
                  <p className="text-xs text-ink-400 mt-0.5">
                    {t('maintenanceUsersBlocked', { count: blockedActive.length })}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {blockedActive.length > 0 && (
                    <button
                      onClick={() => setUBlockedOnly(v => !v)}
                      className={cn(
                        'flex items-center gap-1.5 px-3 min-h-[38px] rounded-lg border text-xs font-semibold transition-colors',
                        uBlockedOnly
                          ? 'bg-accent-red text-white border-accent-red'
                          : 'bg-card text-accent-red border-accent-red/30 hover:bg-accent-red/10',
                      )}
                    >
                      <Lock className="w-3.5 h-3.5" />
                      {t('showBlockedOnly')}
                    </button>
                  )}
                  <Link
                    href="/dashboard/entry-queue"
                    className="flex items-center gap-1.5 px-3 min-h-[38px] rounded-lg border border-page bg-card text-xs font-semibold text-ink-700 hover:bg-page"
                  >
                    <DoorOpen className="w-3.5 h-3.5" />
                    {t('openEntryQueue')}
                  </Link>
                </div>
              </div>
            </div>
          )}

          {/* Pending Approval Section (collapsible) */}
          {pendingUsers.length > 0 && (() => {
            const pendOpen = !collapsedSections.has('pending');
            return (
            <div className="rounded-2xl border border-band-3/20 bg-band-3/5 p-4">
              <button
                onClick={() => toggleSection('pending')}
                className="w-full flex items-center gap-2 min-h-[44px] -mt-2 mb-1"
              >
                {pendOpen ? <ChevronDown className="w-4 h-4 text-band-3" /> : <ChevronRight className="w-4 h-4 text-band-3" />}
                <Clock className="w-4 h-4 text-band-3" />
                <h3 className="text-sm font-semibold text-band-3-ink">{t('pendingApproval')} ({pendingUsers.length})</h3>
              </button>
              {pendOpen && (
              <div className="space-y-2">
                <p className="text-xs text-ink-400 -mt-1 mb-1">{t('pendingApprovalHint')}</p>
                {pendingUsers.map(user => (
                  <div key={user.id} className="p-3 rounded-xl bg-card/80 border border-page/50">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-full bg-band-3/15 flex items-center justify-center shrink-0">
                        <span className="text-xs font-bold text-band-3-ink">
                          {user.name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)}
                        </span>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-ink-700 truncate" dir="auto">{user.name}</p>
                        <p className="text-xs text-ink-400 truncate">
                          {waitingSince(user, t) || realAddress(user.email) || t('stravaSignIn')}
                        </p>
                      </div>
                      {canApproveHere ? (
                        <button
                          onClick={() => handleApprove(user)}
                          // No pack, no approve: the server refuses it too (group_required).
                          disabled={updatingUsers.has(user.id) || !user.groupId}
                          className="flex items-center gap-1.5 px-3 min-h-[44px] text-xs font-semibold text-white bg-accent-700 hover:opacity-90 rounded-lg transition-colors disabled:opacity-50 shrink-0"
                        >
                          {updatingUsers.has(user.id) ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Unlock className="w-3.5 h-3.5" />
                          )}
                          {/* "אשר" alone under-sold it: while a window is open this
                              also takes them off the block, and the button should
                              say what it does. */}
                          {maintenanceOn ? t('approveAndLetIn') : t('approve')}
                        </button>
                      ) : (
                        <span className="text-3xs font-medium text-ink-400 shrink-0 px-2 py-1 rounded bg-page/40">
                          {t('awaitingApproval')}
                        </span>
                      )}
                      <button
                        onClick={() => setPendingDelete(user)}
                        disabled={updatingUsers.has(user.id)}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center text-ink-400 hover:text-accent-red active:text-accent-red hover:bg-accent-red/10 active:bg-accent-red/10 rounded-lg transition-colors disabled:opacity-50 shrink-0"
                        aria-label={t('deleteUser')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {/* The chips that decide whether approving is enough: a watch
                        on file, and whether the window is also in their way. */}
                    <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                      {/* The pack they will land in, fixable before the approve. */}
                      <GroupDropdown
                        value={user.groupId}
                        groups={groupOptions}
                        onChange={(groupId) => handleGroupSelect(user, groupId)}
                        disabled={updatingUsers.has(user.id)}
                        t={t}
                        warnEmpty
                      />
                      {!user.groupId && canApproveHere && (
                        <span className="text-3xs font-semibold text-band-3-ink">{t('pickPackFirst')}</span>
                      )}
                      <StateChip tone={user.hasWatch ? 'ok' : 'muted'} icon={Watch}
                        label={user.hasWatch ? t('watchConnected') : t('noWatchYet')} />
                      {maintenanceOn && (
                        <StateChip tone={user.blocked ? 'bad' : 'ok'} icon={user.blocked ? Lock : Unlock}
                          label={user.blocked ? t('blockedByMaintenance') : t('allowedThrough')} />
                      )}
                    </div>
                    {/* Who this is before letting them in: which door, and an address. */}
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 mt-2 pt-2 border-t border-page/50 text-xs">
                      <dt className="text-ink-400">{t('signedUpVia')}</dt>
                      <dd className="font-semibold text-ink-700">
                        {/* The best the row can tell: a Strava login leaves a synthetic address, and
                            the sign-up form records a Garmin connect in onboarding_status. */}
                        {!realAddress(user.email) || user.onboardingStatus === 'strava_authed'
                          ? 'Strava'
                          : user.onboardingStatus === 'garmin_authed' ? 'Garmin' : 'Google'}
                      </dd>
                      <dt className="text-ink-400">{t('emailLabel')}</dt>
                      <dd className="font-semibold text-ink-700 truncate" dir="ltr" style={{ textAlign: 'right' }}>
                        {realAddress(user.email) || t('noEmailStrava')}
                      </dd>
                    </dl>
                    <ApprovalOutcome outcome={approveOutcome[user.id]} mailFailed={approveMailFailed[user.id]} t={t} />
                  </div>
                ))}
              </div>
              )}
            </div>
            );
          })()}

          <AcademyIntakeList applicants={academyApplicants} />

          {/* Active Users — collapsible section per role, split by group inside */}
          <div className="rounded-card border border-page/50 bg-card/50 overflow-hidden">
            <div className="px-5 py-4 border-b border-page/50 flex items-center gap-2">
              <Users className="w-4 h-4 text-ink-400" />
              <h2 className="text-sm font-semibold text-ink-700">
                {t('members')} ({uFiltersActive ? `${activeUsers.length} of ${allActiveUsers.length}` : activeUsers.length})
              </h2>
            </div>

            {/* Filter bar: name / role / group / garmin */}
            <div className="px-4 py-3 border-b border-page/50 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[160px]">
                <Filter className="absolute start-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-ink-400" />
                <input
                  value={uSearch}
                  onChange={e => setUSearch(e.target.value)}
                  placeholder={t('searchNameOrEmail')}
                  aria-label={t('searchNameOrEmail')}
                  className="w-full bg-page border border-page rounded-lg ps-9 pe-3 h-11 text-sm text-ink-700 placeholder:text-ink-400 focus:outline-none focus:border-brand-600"
                />
              </div>
              <FilterPickerButton<'all' | Role>
                value={uRole}
                onChange={setURole}
                title={t('filterByRole')}
                label={t('allRoles')}
                options={[
                  { value: 'all', label: t('allRoles') },
                  ...allRoles.map(r => ({ value: r, label: getRoleLabel(r, t) })),
                ]}
              />
              <FilterPickerButton<'all' | '0' | '1' | '2' | 'none'>
                value={uGroup}
                onChange={setUGroup}
                title={t('filterByGroup')}
                label={t('allGroups')}
                options={[
                  { value: 'all', label: t('allGroups') },
                  { value: '0', label: t('group1') },
                  { value: '1', label: t('group2') },
                  { value: '2', label: t('group3') },
                  { value: 'none', label: t('noGroup') },
                ]}
              />
              {/* Its own full row: squeezed in after the two pickers each segment
                  got 55px and "בלי Garmin" was cut to "בלי ...in". */}
              <SegmentedControl<'all' | 'with' | 'without'>
                className="w-full"
                value={uGarmin}
                onChange={setUGarmin}
                options={[
                  { value: 'all', label: t('anyGarmin') },
                  { value: 'with', label: t('withGarmin') },
                  { value: 'without', label: t('withoutGarmin') },
                ]}
              />
              {uFiltersActive && (
                <button
                  onClick={() => { setUSearch(''); setURole('all'); setUGroup('all'); setUGarmin('all'); }}
                  className="flex items-center gap-1 px-2.5 h-11 rounded-lg text-ink-400 hover:text-ink-900 hover:bg-page text-xs font-semibold"
                >
                  <X className="h-3.5 w-3.5" /> {t('clear')}
                </button>
              )}
            </div>

            {activeUsers.length === 0 ? (
              <EmptyState
                icon={Users}
                title={uFiltersActive ? t('noUsersMatchFilters') : t('noActiveUsers')}
                className="px-6 py-12"
              />
            ) : (
              <div className="divide-y divide-page/40">
                {allRoles
                  .map(role => ({ role, members: activeUsers.filter(u => u.role === role) }))
                  .filter(s => s.members.length > 0)
                  .map(({ role, members }) => {
                    const rc = roleConfig[role];
                    const roleKey = `role:${role}`;
                    const roleOpen = uFiltersActive || !collapsedSections.has(roleKey);
                    // Does this role have members assigned to real groups? If so, split.
                    const hasGroups = members.some(u => u.groupId && resolveGroup(groupsById[u.groupId]).index >= 0);
                    // Buckets 0,1,2 = Group 1/2/3, 99 = No group. Ordered.
                    const buckets: { key: number; label: string; hex: string; list: User[] }[] = [];
                    if (hasGroups) {
                      [0, 1, 2].forEach(idx => {
                        const list = members.filter(u => u.groupId && resolveGroup(groupsById[u.groupId]).index === idx);
                        if (list.length) buckets.push({ key: idx, label: t(`group${idx + 1}` as 'group1'), hex: resolveGroup(`group ${idx + 1}`).hex, list });
                      });
                      const none = members.filter(u => !u.groupId || resolveGroup(groupsById[u.groupId]).index < 0);
                      if (none.length) buckets.push({ key: 99, label: t('noGroup'), hex: '#969696', list: none });
                    }
                    return (
                      <div key={role}>
                        {/* Role header */}
                        <button
                          onClick={() => toggleSection(roleKey)}
                          className="w-full flex items-center gap-2.5 px-5 py-3 hover:bg-page/60 transition-colors"
                        >
                          {roleOpen ? <ChevronDown className="w-4 h-4 text-ink-400" /> : <ChevronRight className="w-4 h-4 text-ink-400" />}
                          <span className={cn('w-2 h-2 rounded-full', rc?.dot || 'bg-ink-300')} />
                          <span className="text-sm font-semibold text-ink-700">{getRoleLabel(role, t)}</span>
                          <span className="text-xs text-ink-400">({members.length})</span>
                        </button>

                        {roleOpen && (
                          <div className="px-3 pb-3 space-y-2">
                            {hasGroups ? (
                              buckets.map(b => {
                                const gKey = `${roleKey}:g${b.key}`;
                                const gOpen = uFiltersActive || !collapsedSections.has(gKey);
                                return (
                                  <div key={b.key} className="rounded-xl bg-page/30">
                                    <button
                                      onClick={() => toggleSection(gKey)}
                                      className="w-full flex items-center gap-2 px-3 py-2 hover:bg-page/40 transition-colors rounded-xl"
                                    >
                                      {gOpen ? <ChevronDown className="w-3.5 h-3.5 text-ink-400" /> : <ChevronRight className="w-3.5 h-3.5 text-ink-400" />}
                                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: b.hex }} />
                                      <span className="text-xs font-semibold text-ink-500">{b.label}</span>
                                      <span className="text-2xs text-ink-400">({b.list.length})</span>
                                    </button>
                                    {gOpen && <div className="px-2 pb-2 space-y-2">{b.list.map(renderUserRow)}</div>}
                                  </div>
                                );
                              })
                            ) : (
                              members.map(renderUserRow)
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Feedback Tab — the same component the dedicated inbox at
          /dashboard/review/all renders. It used to be ~215 lines inline here,
          which meant the only way to give reports a real destination was a
          second copy of the triage logic. */}
      {activeTab === 'feedback' && <FeedbackAdmin />}

      {/* Tab Manager Tab */}
      {activeTab === 'tabs' && (
        <div className="rounded-card border border-page/50 bg-card/50">
          <div className="px-5 py-4 border-b border-page/50">
            <div className="flex items-center gap-2">
              <Layout className="w-4 h-4 text-ink-400" />
              <h2 className="text-sm font-semibold text-ink-700">{t('tabPermissions')}</h2>
            </div>
            <p className="text-xs text-ink-400 mt-1">{t('tabPermissionsDesc')}</p>
            <div className="flex items-center gap-4 mt-3 text-3xs font-semibold text-ink-400">
              <div className="flex items-center gap-1.5">
                <div className="w-3 h-3 rounded bg-brand-600 flex items-center justify-center"><Layout className="w-2 h-2 text-ink-700" /></div>
                {t('web')}
              </div>
              <div className="flex items-center gap-1.5">
                <div className="w-3 h-3 rounded bg-accent-600 flex items-center justify-center"><Smartphone className="w-2 h-2 text-ink-700" /></div>
                {t('mobile')}
              </div>
            </div>
          </div>

          {(permissionsLoading || mobilePermissionsLoading) ? (
            <LoadingBlock />
          ) : (
            <div className="p-5 space-y-5">
              {allRoles.map(role => {
                const combinedTabs = [...new Set([...allTabs.map(t => t.key), ...allMobileTabs.map(t => t.key)])];
                const tabLabels: Record<string, string> = {};
                combinedTabs.forEach(key => { tabLabels[key] = tNav(TAB_NAV_KEY[key] ?? key); });

                return (
                  <InsetSection key={role} header={getRoleLabel(role, t)}>
                    {combinedTabs.map(tabKey => {
                      const webEnabled = isTabEnabled(role, tabKey);
                      const mobileEnabled = isMobileTabEnabled(role, tabKey);
                      const isWebTab = allTabs.some(t => t.key === tabKey);
                      const isMobileTab = allMobileTabs.some(t => t.key === tabKey);
                      // The admin sees every tab there is, whatever these rows say —
                      // it's the role that fixes the club, so a screen it can't open
                      // is a screen nobody can (see resolveNavItems). So the whole
                      // admin column is stated as a fact rather than offered as
                      // switches: a toggle that changes nothing is worse than none.
                      const unavailable = role === 'admin';

                      return (
                        <InsetRow
                          key={tabKey}
                          label={tabLabels[tabKey]}
                          value={unavailable ? t('adminSeesEverything') : undefined}
                          valueMuted={unavailable}
                          trailing={
                            unavailable ? <span /> :
                            <div className="flex items-center gap-1.5 shrink-0">
                              {isWebTab && (
                                <button
                                  onClick={() => togglePermission(role, tabKey, webEnabled)}
                                  className={cn(
                                    'min-h-[44px] min-w-[44px] rounded-lg flex items-center justify-center transition-all',
                                    webEnabled ? 'bg-brand-600 text-white' : 'bg-page text-ink-400 hover:bg-ink-300/40'
                                  )}
                                  aria-label={t('web')}
                                  title={t('web')}
                                >
                                  <Layout className="w-4 h-4" />
                                </button>
                              )}
                              {isMobileTab && (
                                <button
                                  onClick={() => toggleMobilePermission(role, tabKey, mobileEnabled)}
                                  className={cn(
                                    'min-h-[44px] min-w-[44px] rounded-lg flex items-center justify-center transition-all',
                                    mobileEnabled ? 'bg-accent-700 text-white' : 'bg-page text-ink-400 hover:bg-ink-300/40'
                                  )}
                                  aria-label={t('mobile')}
                                  title={t('mobile')}
                                >
                                  <Smartphone className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          }
                        />
                      );
                    })}
                  </InsetSection>
                );
              })}

              {(hasPermissionChanges || hasMobilePermissionChanges) && (
                <div className="flex items-center justify-between p-4 bg-page border border-brand-600/30 rounded-xl">
                  <p className="text-sm text-ink-500">{t('unsavedChanges')}</p>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => { discardPermissionChanges(); discardMobilePermissionChanges(); }}
                      className="px-4 py-2 text-sm text-ink-500 hover:text-ink-900 rounded-lg border border-ink-300 hover:bg-page transition-colors"
                    >
                      {t('discard')}
                    </button>
                    <button
                      onClick={async () => {
                        setError(null); // once for both tables: the second must not clear the first one's refusal
                        if (hasPermissionChanges) await savePermissions();
                        if (hasMobilePermissionChanges) await saveMobilePermissions();
                      }}
                      disabled={savingPermissions || savingMobilePermissions}
                      className="px-4 py-2 text-sm text-white bg-brand-600 hover:bg-brand-700 rounded-lg transition-colors font-medium flex items-center gap-2"
                    >
                      {(savingPermissions || savingMobilePermissions) && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {tc('save')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === 'notifications' && (
        <NotificationCenter />
      )}

      {/* Badge Manager detail (create additional milestone badges by distance/time) */}
      {activeTab === 'badges' && <BadgeManager />}

      {/* Challenge Manager detail (roadmap #13, Phase 4) */}
      {activeTab === 'challenges' && <ChallengeManager />}

      {/* Store Manager detail (roadmap #9) */}
      {activeTab === 'store' && <StoreManager />}

      {/* Perks Manager detail (roadmap #5) */}
      {activeTab === 'perks' && <PerksManager />}

      {/* הגרעין — the core squad list (migration 091) */}
      {activeTab === 'coreRunners' && <CoreRunnersManager />}

      {/* Who receives each management alert, and what every member gets (migration 099) */}
      {activeTab === 'notifRouting' && <NotificationRouting />}
    </div>
  );
}
