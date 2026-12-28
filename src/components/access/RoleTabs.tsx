'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { alertWords } from '@/lib/notifications/alert-words';
import { LoadError, SaveFailed } from '@/components/ui';

// ═════════════════════════════════════════════════════════════════════════════
// הרשאות, stage 3 (mockups/access-hub.html, Ofer 10-23: one area; sentences, not a
// grid): what each role sees ("עמודים") and which staff alerts each role receives
// ("התראות"), written as one card per page / per alert with the roles that have it.
// A role chip toggles it. The same data and the same saves as the two screens these
// replace in Settings (role_tab_permissions via /api/admin/tab-permissions, and
// notification_routing via /api/admin/notifications). This is the only place that saves
// them: Settings shows the count and leads here (?tab=pages&role=, ?tab=alerts&kind=).
// ═════════════════════════════════════════════════════════════════════════════

// Copy lives in messages/{he,en}.json under `roleTabs` (i18n sweep 7): a role's name is
// `role_<role>`; a role with no key shows its code, as before. The alert names and hints
// come from the server.
/** The role's name, or its code when there is no key for it. */
function useRoleLabel(): (role: string) => string {
  const tr = useTranslations('roleTabs');
  return (role) => (tr.has(`role_${role}`) ? tr(`role_${role}`) : role);
}
const PAGE_ROLES = ['coach', 'academy_coach', 'runner', 'core_runner', 'academy_user', 'viewer'];
/** Every website page whose place in the menu is set by role. The settings screen counts these and leads here. */
export const PAGES: Array<{ key: string; nav: string }> = [
  { key: 'dashboard', nav: 'dashboard' }, { key: 'program', nav: 'program' }, { key: 'activities', nav: 'activities' },
  { key: 'records', nav: 'records' }, { key: 'athletes', nav: 'athletes' }, { key: 'groups', nav: 'groups' },
  { key: 'academy', nav: 'academy' }, { key: 'practice-attendance', nav: 'practiceAttendance' },
  { key: 'workout-feedback', nav: 'workoutFeedback' }, { key: 'team-volume', nav: 'teamVolume' },
  { key: 'plan/new', nav: 'planner' }, { key: 'history', nav: 'history' }, { key: 'review', nav: 'review' },
  { key: 'control-room', nav: 'controlRoom' }, { key: 'photos', nav: 'photos' }, { key: 'settings', nav: 'settings' },
];

function Chip({ on, locked, label, busy, marked, onClick }: { on: boolean; locked?: boolean; marked?: boolean; label: string; busy?: boolean; onClick?: () => void }) {
  const tr = useTranslations('roleTabs');
  return (
    <button type="button" disabled={locked || busy} onClick={onClick} aria-pressed={on}
      className={cn('inline-flex h-[28px] items-center rounded-full px-2.5 text-[12px] font-bold transition-colors disabled:cursor-default',
        on ? 'bg-[#EEF0FF] text-[#1D2A99]' : 'border-[1.5px] border-dashed border-[#d1d5db] bg-transparent text-ink-400',
        busy && 'opacity-50', marked && 'ring-2 ring-brand-600')}>
      {on ? label : `+ ${label}`}{locked ? ` · ${tr('always')}` : ''}
    </button>
  );
}

/** `role`: the role the reader came to change (a link from the settings), marked on every page. */
export function PagesTab({ role: asked }: { role?: string | null } = {}) {
  const t = useTranslations('nav');
  const tr = useTranslations('roleTabs');
  const roleLabel = useRoleLabel();
  const { data, error, mutate } = useApi<{ permissions?: Array<{ role: string; tab: string; enabled: boolean }> }>('/api/admin/tab-permissions');
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const has = (role: string, tab: string) => !!data?.permissions?.some((p) => p.role === role && p.tab === tab && p.enabled);
  const toggle = async (role: string, tab: string) => {
    setBusy(`${role}:${tab}`);
    setFailed(null);
    try {
      const res = await fetch('/api/admin/tab-permissions', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ role, tab, enabled: !has(role, tab) }) });
      if (!res.ok) setFailed(tab);
      await mutate();
    } catch { setFailed(tab); } finally { setBusy(null); }
  };
  // Not read, or not read again after a change: no chip to press on what may be wrong.
  if (error) return <LoadError onRetry={() => void mutate()} />;
  if (!data) return <div className="h-48 animate-pulse rounded-[16px] bg-card" />;
  return (
    <>
      <p className="mb-2.5 px-1 text-[12.5px] text-ink-500">{tr('pagesIntro')}</p>
      {PAGES.map((pg) => {
        const label = t.has(pg.nav as never) ? t(pg.nav as never) : pg.key;
        const on = PAGE_ROLES.filter((r) => has(r, pg.key));
        return (
          <section key={pg.key} className="mb-2 rounded-[16px] bg-card px-3 py-2.5">
            <b className="block text-[15px] text-ink-900">{label}</b>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <span className="w-[44px] shrink-0 text-[12px] font-extrabold text-[#15803d]">{tr('see')}</span>
              <Chip on locked label={roleLabel('admin')} />
              {PAGE_ROLES.map((r) => <Chip key={r} on={on.includes(r)} label={roleLabel(r)} marked={r === asked} busy={busy === `${r}:${pg.key}`} onClick={() => void toggle(r, pg.key)} />)}
            </div>
            {failed === pg.key && <SaveFailed className="mt-1.5" />}
          </section>
        );
      })}
    </>
  );
}

interface Routed { kind: string; label: string; hint: string; roles: Record<string, boolean>; recipients?: Array<{ name: string; muted: boolean; devices?: number }> }
/** `kind`: the alert the reader came to change (a link from the settings), brought into view and marked. */
export function AlertsTab({ kind: asked }: { kind?: string | null } = {}) {
  const tr = useTranslations('roleTabs');
  const roleLabel = useRoleLabel();
  const { data, error, mutate } = useApi<{ migrated: boolean; roles: Array<{ role: string; people: number }>; kinds: Routed[] }>('/api/admin/notifications');
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const askedRef = useRef<HTMLElement>(null);
  const ready = !!data && !error;
  useEffect(() => { if (ready) askedRef.current?.scrollIntoView?.({ block: 'center' }); }, [ready]);
  const toggle = async (k: Routed, role: string) => {
    setBusy(`${k.kind}:${role}`);
    setFailed(null);
    try {
      const res = await fetch('/api/admin/notifications', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ kind: k.kind, role, enabled: !k.roles[role] }) });
      if (!res.ok) setFailed(k.kind);
      await mutate();
    } catch { setFailed(k.kind); } finally { setBusy(null); }
  };
  // Not read, or not read again after a change: no chip to press on what may be wrong.
  if (error) return <LoadError onRetry={() => void mutate()} />;
  if (!data) return <div className="h-48 animate-pulse rounded-[16px] bg-card" />;
  if (!data.migrated) return <p className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">{tr('alertsNeedMigration')}</p>;
  const roles = data.roles.map((r) => r.role);
  const { alertName, alertHint } = alertWords(tr);
  return (
    <>
      <p className="mb-2.5 px-1 text-[12.5px] text-ink-500">{tr('alertsIntro')}</p>
      {data.kinds.map((k) => {
        const names = (k.recipients ?? []).map((p) => (p.muted ? tr('muted', { name: p.name }) : p.devices === 0 ? tr('noDevice', { name: p.name }) : p.name));
        const reached = (k.recipients ?? []).some((p) => !p.muted && p.devices !== 0);
        return (
          <section key={k.kind} ref={k.kind === asked ? askedRef : undefined} className={cn('mb-2 rounded-[16px] bg-card px-3 py-2.5', k.kind === asked && 'ring-2 ring-brand-600')}>
            <b className="block text-[15px] text-ink-900">{alertName(k)}</b>
            <small className="block text-[11.5px] text-ink-400">{alertHint(k)}</small>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <span className="w-[52px] shrink-0 text-[12px] font-extrabold text-[#15803d]">{tr('receive')}</span>
              {roles.map((r) => <Chip key={r} on={!!k.roles[r]} label={roleLabel(r)} busy={busy === `${k.kind}:${r}`} onClick={() => void toggle(k, r)} />)}
            </div>
            {failed === k.kind && <SaveFailed className="mt-1.5" />}
            {names.length > 0 && <p className="mt-1.5 text-[11.5px] text-ink-500">{tr('inPractice', { names: names.join(', ') })}</p>}
            {names.length > 0 && !reached && <p className="mt-1 text-[11.5px] font-bold text-[#b91c1c]">{tr('reachesNobody')}</p>}
            {names.length === 0 && <p className="mt-1.5 text-[11.5px] font-bold text-[#b91c1c]">{tr('nobody')}</p>}
          </section>
        );
      })}
    </>
  );
}
