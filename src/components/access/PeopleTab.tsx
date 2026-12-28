'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronLeft } from 'lucide-react';
import { apiHeaders, useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { alertWords } from '@/lib/notifications/alert-words';
import { personMatches } from '@/lib/search/match';
import { FeedAvatar } from '@/components/FeedAvatar';
import { CONTENT_TYPES, TYPE_ORDER, type ContentType } from '@/lib/content/hub';
import { rolesChangedTo, type GrantableRole, type RolePerson } from '@/lib/auth/roles';
import type { Grants, LogEntry } from '@/lib/access/grants';
import { BackNav, PartialNote, SaveFailed, Sheet } from '@/components/ui';

// ═════════════════════════════════════════════════════════════════════════════
// הרשאות › אנשים (mockups/access-people.html, Ofer 10-24: "a combination of the
// three — a view where it is clear what each one has, the groups view, and exact
// editing inside"). Two views of the same people — one sentence each, or by group
// with faces — and one page per person where everything is changed: role, switches,
// extra pages, Content, and what they receive. Roles and switches save through
// /api/admin/roles (the same save as the roles screen), Content through /api/admin/access.
// ═════════════════════════════════════════════════════════════════════════════

// Copy lives in messages/{he,en}.json under `accessPeople`.
export type T = ReturnType<typeof useTranslations<'accessPeople'>>;
export type Lvl = 0 | 1 | 2 | 3;
export type G = Grants & { __supers?: string[] };
export const DRAFTABLE: ContentType[] = ['messages', 'surveys', 'cheers', 'circle'];
/** A Content level's word (לא / רואה / באישור / מפרסם). */
export const levelText = (t: T, l: Lvl) => t(`level${l}`);
const ROLE_ORDER: GrantableRole[] = ['coach', 'academy_coach', 'academy_manager', 'admin'];

export const isSuper = (p: RolePerson, g?: G) => !!g?.__supers?.includes(p.id);
export const isStaff = (p: RolePerson, g?: G) => p.roles.length > 0 || isSuper(p, g);

export function levelOf(p: RolePerson, grants: G, k: ContentType): { level: Lvl; from: 'role' | 'switch' | 'grant' | null } {
  if (isStaff(p, grants)) return { level: 3, from: 'role' };
  if (k === 'share' && p.storyEditor) return { level: 3, from: 'switch' };
  const v = (grants as Grants)[p.id]?.content?.[k];
  return v === 3 || v === 2 || v === 1 ? { level: v, from: 'grant' } : { level: 0, from: null };
}

const list = (t: T, xs: string[]) => (xs.length <= 1 ? xs.join('') : t('listAnd', { head: xs.slice(0, -1).join(', '), last: xs[xs.length - 1] }));

/** The person's one-line role, and the one sentence saying what else they have. */
export function roleLine(p: RolePerson, g: G, t: T): string {
  if (isSuper(p, g) && !p.roles.includes('admin')) return t('role_super');
  if (p.roles.includes('admin')) return t('role_admin');
  if (p.roles.includes('academy_manager')) return t('role_academy_manager');
  if (p.roles.includes('coach')) return t('role_coach');
  if (p.roles.includes('academy_coach')) return t('role_academy_coach');
  return t('role_runner');
}
export function sentence(p: RolePerson, g: G, t: T): string {
  if (isSuper(p, g) || p.roles.includes('admin')) return t('s_all');
  const parts: string[] = [];
  const staffBits: string[] = [];
  if (p.roles.includes('coach')) staffBits.push(t('s_coachPages'));
  if (p.roles.includes('academy_manager')) staffBits.push(t('s_academyAll'));
  else if (p.roles.includes('academy_coach')) staffBits.push(t('s_academyOwn'));
  if (staffBits.length) parts.push(t('s_staff', { list: list(t, staffBits) }));
  if (!isStaff(p, g)) {
    const at = (l: Lvl) => TYPE_ORDER.filter((k) => levelOf(p, g, k).level === l).map((k) => t(`type_${k}`));
    if (at(3).length) parts.push(t('s_publishes', { list: list(t, at(3)) }));
    if (at(2).length) parts.push(t('s_drafts', { list: list(t, at(2)) }));
    if (at(1).length) parts.push(t('s_sees', { list: list(t, at(1)) }));
  }
  if (p.clubManager) parts.push(t('s_numbers'));
  if (p.coreRunner) parts.push(t('s_core'));
  if (p.academy) parts.push(t('s_trainee'));
  if ((g as Grants)[p.id]?.podium?.forOthers) parts.push(t('s_podium'));
  return parts.join(' · ') || t('s_default');
}
const special = (p: RolePerson, g: G) => isStaff(p, g) || !!p.storyEditor || !!p.coreRunner || !!p.clubManager || !!p.academy || !!(g as Grants)[p.id]?.content || !!(g as Grants)[p.id]?.podium?.forOthers;

/** Another admin changed the roles meanwhile: what they are now, so the next choice is made from that. */
export const rolesChangedText = (now: GrantableRole[], t: T) => t('errRolesChanged', { roles: (now.length ? now.map((r) => t(`role_${r}`)) : [t('role_runner')]).join(', ') });

// ── the save, for role and switches, through the roles route ──
export type Flags = { roles: GrantableRole[]; academy: boolean; storyEditor: boolean; coreRunner: boolean; clubManager: boolean };
export const flagsOf = (p: RolePerson): Flags => ({ roles: p.roles, academy: !!p.academy, storyEditor: !!p.storyEditor, coreRunner: !!p.coreRunner, clubManager: !!p.clubManager });
/** Does this answer to a save ask to check the Strava that is on the account (lib/strava/whose)? */
export const asksToCheck = async (res: Response) => ((await res.json().catch(() => ({}))) as { stravaToCheck?: boolean }).stravaToCheck === true;

/**
 * `was`: what the screen showed when the change was chosen. When its roles are not the saved ones any more, nothing is saved.
 * The switches are sent only where they differ from it, so another admin's change to one of the others stays; the core one
 * always goes, because saving the roles replaces the old "core" role. `say`: something to tell the admin about a save that worked.
 */
export async function saveFlags(athleteId: string, f: Flags, t: T, was: Flags, say?: (line: string) => void): Promise<string | null> {
  const moved = Object.fromEntries((['academy', 'storyEditor', 'clubManager'] as const).filter((k) => f[k] !== was[k]).map((k) => [k, f[k]]));
  const res = await fetch('/api/admin/roles', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ athleteId, roles: f.roles, seenRoles: was.roles, coreRunner: f.coreRunner, ...moved }) });
  if (res.ok) {
    if (say && await asksToCheck(res)) say(t('stravaToCheck'));
    return null;
  }
  const out = (await res.json().catch(() => ({}))) as { error?: string; code?: string; notReleased?: string[]; roleRemoved?: boolean };
  const now = rolesChangedTo(res.status, out);
  if (now) return rolesChangedText(now, t);
  if (out.roleRemoved) return t('errRoleRemoved', { names: out.notReleased?.join(', ') || '–' });
  if (out.notReleased?.length) return t('errNotReleased', { names: out.notReleased.join(', ') });
  if (out.code === 'last_admin') return t('errLastAdmin');
  return out.error === 'You cannot remove your own admin role.' ? t('errOwnAdmin') : res.status === 403 ? t('errAdminOnly') : t('errRetry');
}

/** "Order Podium for others" (10-29) is a grant, not a role flag: its own call. */
export async function savePodiumForOthers(athleteId: string, on: boolean, t: T, say?: (line: string) => void): Promise<string | null> {
  const res = await fetch('/api/admin/access', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ athleteId, podiumForOthers: on }) });
  if (!res.ok) return t('errTryAgain');
  if (say && await asksToCheck(res)) say(t('stravaToCheck'));
  return null;
}

/** A group's title and line are `group_<key>_title` / `group_<key>_sub` in `accessPeople`. */
type GroupKey = 'admin' | 'coach' | 'academy_manager' | 'academy_coach' | 'share' | 'podium' | 'content' | 'numbers' | 'core' | 'trainee';
const GROUPS: Array<{ key: GroupKey; color: string; has: (p: RolePerson, g: G) => boolean; add?: (f: Flags) => Flags; addGrant?: (p: RolePerson, t: T, say: (line: string) => void) => Promise<string | null> }> = [
  { key: 'admin', color: '#5B2DB8', has: (p, g) => p.roles.includes('admin') || isSuper(p, g), add: (f) => ({ ...f, roles: [...f.roles, 'admin'] }) },
  { key: 'coach', color: '#174EA6', has: (p) => p.roles.includes('coach'), add: (f) => ({ ...f, roles: [...f.roles, 'coach'] }) },
  { key: 'academy_manager', color: '#0B6B35', has: (p) => p.roles.includes('academy_manager'), add: (f) => ({ ...f, roles: [...f.roles, 'academy_manager'] }) },
  { key: 'academy_coach', color: '#34a853', has: (p) => p.roles.includes('academy_coach'), add: (f) => ({ ...f, roles: [...f.roles, 'academy_coach'] }) },
  { key: 'share', color: '#B0186F', has: (p) => !!p.storyEditor, add: (f) => ({ ...f, storyEditor: true }) },
  { key: 'podium', color: '#FF5A1F', has: (p, g) => !!(g as Grants)[p.id]?.podium?.forOthers, addGrant: (p, t, say) => savePodiumForOthers(p.id, true, t, say) },
  { key: 'content', color: '#6d3fd6', has: (p, g) => !isStaff(p, g) && !!(g as Grants)[p.id]?.content },
  { key: 'numbers', color: '#ff9500', has: (p) => !!p.clubManager, add: (f) => ({ ...f, clubManager: true }) },
  { key: 'core', color: '#8A4A0B', has: (p) => !!p.coreRunner, add: (f) => ({ ...f, coreRunner: true }) },
  { key: 'trainee', color: '#0f9d6b', has: (p) => !!p.academy, add: (f) => ({ ...f, academy: true }) },
];

export function PeopleTab({ people, grants, onOpen, onChanged }: { people: RolePerson[]; grants: G; onOpen: (p: RolePerson) => void; onChanged: () => void }) {
  const t = useTranslations('accessPeople');
  const title = (k: GroupKey) => t(`group_${k}_title`);
  const [view, setView] = useState<'person' | 'group'>('person');
  const [filter, setFilter] = useState<'special' | 'staff' | 'core' | 'all'>('special');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState<(typeof GROUPS)[number] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const searched = q.trim() ? people.filter((p) => personMatches(p.name, q)) : people;
  const order = (a: RolePerson, b: RolePerson) => Number(isStaff(b, grants)) - Number(isStaff(a, grants)) || a.name.localeCompare(b.name);
  const filtered = (q.trim() ? searched
    : filter === 'staff' ? searched.filter((p) => isStaff(p, grants))
      : filter === 'core' ? searched.filter((p) => p.coreRunner)
        : filter === 'all' ? searched : searched.filter((p) => special(p, grants))).slice().sort(order);
  const count = (f: typeof filter) => (f === 'staff' ? people.filter((p) => isStaff(p, grants)) : f === 'core' ? people.filter((p) => p.coreRunner) : f === 'all' ? people : people.filter((p) => special(p, grants))).length;

  return (
    <>
      <div className="mb-2 flex gap-[3px] rounded-[10px] bg-[#e4e4ea] p-[3px]">
        {([['person', t('viewPerson')], ['group', t('viewGroup')]] as const).map(([k, l]) => (
          <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)}
            className={cn('min-h-[32px] flex-1 rounded-[8px] text-[13px] font-bold', view === k ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500')}>{l}</button>
        ))}
      </div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('search')} aria-label={t('search')} className="mb-2 min-h-[42px] w-full rounded-[11px] bg-[#e4e4ea] px-3 text-base" />
      {msg && <p role="status" className="mb-2 rounded-[12px] bg-card px-3 py-2 text-13 font-bold text-ink-700">{msg}</p>}

      {view === 'person' && (
        <>
          {!q.trim() && (
            <div className="mb-2.5 flex flex-wrap gap-1.5">
              {([['special', t('filter_special')], ['staff', t('filter_staff')], ['core', t('filter_core')], ['all', t('filter_all')]] as const).map(([k, l]) => (
                <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}
                  className={cn('min-h-[32px] rounded-full px-3 text-[12.5px] font-bold', filter === k ? 'bg-ink-900 text-white' : 'bg-card text-ink-600')}>
                  {l}<span className="ms-1 opacity-60">{count(k)}</span>
                </button>
              ))}
            </div>
          )}
          <div className="overflow-hidden rounded-[16px] bg-card">
            {filtered.map((p) => (
              <button key={p.id} type="button" onClick={() => onOpen(p)} className="flex w-full items-center gap-2.5 border-t-[0.5px] border-black/[0.07] px-3 py-2.5 text-start first:border-t-0 active:bg-page">
                <FeedAvatar name={p.name} url={p.avatarUrl} className="h-9 w-9 shrink-0 text-[12px]" />
                <span className="min-w-0 flex-1">
                  <b dir="auto" className="block truncate text-[14.5px] text-ink-900">{p.name}</b>
                  <small className="block text-[12px] leading-snug text-ink-500">{sentence(p, grants, t)}</small>
                </span>
                <span className={cn('shrink-0 rounded-[7px] px-2 py-[3px] text-[11px] font-extrabold', isStaff(p, grants) ? 'bg-[#EDE7FB] text-[#5B2DB8]' : 'bg-page text-ink-500')}>{roleLine(p, grants, t)}</span>
                <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
              </button>
            ))}
            {filtered.length === 0 && <p className="px-3.5 py-3.5 text-13 text-ink-400">{t('emptyList')}</p>}
          </div>
        </>
      )}

      {view === 'group' && GROUPS.map((gr) => {
        const members = searched.filter((p) => gr.has(p, grants));
        return (
          <section key={gr.key} className="mb-2.5 rounded-[16px] bg-card px-3 pb-1.5 pt-2.5">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: gr.color }} />
              <b className="flex-1 text-[15.5px] text-ink-900">{title(gr.key)}</b>
              <span className="text-12 font-extrabold text-ink-400 tabular-nums">{members.length}</span>
            </div>
            <small className="mb-2 mt-0.5 block ps-[18px] text-[12px] text-ink-500">{t(`group_${gr.key}_sub`)}</small>
            <div className="flex gap-2.5 overflow-x-auto pb-1.5">
              {members.map((p) => (
                <button key={p.id} type="button" onClick={() => onOpen(p)} className="flex w-[52px] shrink-0 flex-col items-center gap-1">
                  <FeedAvatar name={p.name} url={p.avatarUrl} className="h-10 w-10 text-[12px]" />
                  <span dir="auto" className="block max-w-[52px] truncate text-[11px] text-ink-700">{p.name.split(' ')[0]}</span>
                </button>
              ))}
              {(gr.add || gr.addGrant) && (
                <button type="button" onClick={() => setAdding(gr)} className="flex w-[52px] shrink-0 flex-col items-center gap-1" aria-label={t('addTo', { group: title(gr.key) })}>
                  <span className="grid h-10 w-10 place-items-center rounded-full border-[1.5px] border-dashed border-[#d1d5db] text-[18px] font-bold text-ink-400">+</span>
                  <span className="text-[11px] text-ink-400">{t('add')}</span>
                </button>
              )}
            </div>
          </section>
        );
      })}

      <Sheet open={!!adding} onOpenChange={(o) => { if (!o) setAdding(null); }} title={adding ? t('addTo', { group: title(adding.key) }) : ''}>
        {adding && (
            <PickPerson people={people.filter((p) => !adding.has(p, grants))} onPick={async (p) => {
              let more = '';
              const say = (line: string) => { more = ` ${line}`; };
              const err = adding.addGrant ? await adding.addGrant(p, t, say) : await saveFlags(p.id, adding.add!(flagsOf(p)), t, flagsOf(p), say);
              setMsg(err ?? t('added', { name: p.name, group: title(adding.key) }) + more);
              setAdding(null);
              onChanged();
            }} />
        )}
      </Sheet>
    </>
  );
}

export function PickPerson({ people, onPick }: { people: RolePerson[]; onPick: (p: RolePerson) => void }) {
  const t = useTranslations('accessPeople');
  const [q, setQ] = useState('');
  const shown = useMemo(() => (q.trim() ? people.filter((p) => personMatches(p.name, q)) : people).slice(0, 40), [people, q]);
  return (
    <div dir="rtl">
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchRunner')} aria-label={t('searchRunner')} className="mb-2 min-h-[44px] w-full rounded-[11px] bg-page px-3 text-base" />
      {shown.map((p) => (
        <button key={p.id} type="button" onClick={() => onPick(p)} className="flex min-h-[48px] w-full items-center gap-2.5 px-1 text-start">
          <FeedAvatar name={p.name} url={p.avatarUrl} className="h-8 w-8 text-[11px]" /><span dir="auto" className="text-[15px] text-ink-900">{p.name}</span>
        </button>
      ))}
    </div>
  );
}

// ── one person, everything about them ─────────────────────────────────────────
interface Routed { kind: string; label: string; roles: Record<string, boolean> }

/** What a save of roles said: why it failed, or what to do about one that worked. */
export interface Said { err: string | null; note: string | null }
export const NOTHING_SAID: Said = { err: null, note: null };
export function SaidLines({ said }: { said: Said }) {
  return (
    <>
      {said.err && <p role="alert" className="mt-2 rounded-[12px] bg-[#FEE2E2] px-3 py-2 text-13 font-bold text-[#b91c1c]">{said.err}</p>}
      {said.note && <CheckNote>{said.note}</CheckNote>}
    </>
  );
}

export function PersonPage({ p, grants, log, onBack, onChanged, onSetLevel, busy, levelFailed, levelNote, said, onSaid }: {
  p: RolePerson; grants: G; log: LogEntry[]; onBack: () => void; onChanged: () => void | Promise<void>;
  onSetLevel: (k: ContentType, l: Lvl) => void; busy: boolean;
  /** The last content level was not saved. */
  levelFailed?: boolean;
  /** It was saved, and there is a Strava to check. */
  levelNote?: boolean;
  /** Held by the page, so that it is still said when this one is taken down. */
  said?: Said; onSaid?: React.Dispatch<React.SetStateAction<Said>>;
}) {
  const t = useTranslations('accessPeople');
  const { alertName } = alertWords(useTranslations('roleTabs'));
  const { data: routing, error: routingError, mutate: rereadRouting } = useApi<{ kinds: Routed[] }>('/api/admin/notifications');
  const [saving, setSaving] = useState(false);
  const [own, setOwn] = useState<Said>(NOTHING_SAID);
  const say = onSaid ?? setOwn;
  const setErr = (err: string | null) => say((s) => ({ ...s, err }));
  const setNote = (note: string | null) => say((s) => ({ ...s, note }));
  const f = flagsOf(p);
  const sup = isSuper(p, grants);
  const save = async (next: Flags) => {
    setSaving(true); setErr(null); setNote(null);
    // The chips stay off until the roles were read again: a tap before that would be chosen from the old ones.
    try { const e = await saveFlags(p.id, next, t, f, setNote); setErr(e); await onChanged(); } finally { setSaving(false); }
  };
  const roleSet = new Set(p.roles);
  const receives = (routing?.kinds ?? []).filter((k) => sup || [...roleSet].some((r) => k.roles[r]) || (sup && k.roles.admin)).map(alertName);
  const mine = log.filter((e) => e.athleteId === p.id).slice(0, 6);
  const first = p.name.split(' ')[0];

  return (
    <div className="pb-10" dir="rtl">
      <BackNav label={t('back')} onBack={onBack} />
      <div className="flex items-center gap-3 px-0.5 pb-2.5">
        <FeedAvatar name={p.name} url={p.avatarUrl} className="h-14 w-14 shrink-0 text-[17px]" />
        <span className="min-w-0"><b dir="auto" className="block text-[21px] font-extrabold text-ink-900">{p.name}</b><small className="text-13 text-ink-500">{roleLine(p, grants, t)}</small></span>
      </div>
      <p className="rounded-[16px] bg-card px-3.5 py-3 text-[14px] leading-relaxed text-ink-700"><b className="text-ink-900">{first}</b> — {sentence(p, grants, t)}.</p>
      <SaidLines said={said ?? own} />

      <Q>{t('qRole')}</Q>
      <div className="rounded-[16px] bg-card px-3 py-2.5">
        {sup ? <p className="text-13 text-ink-600">{t('superNote')}</p> : (
          <>
            <div className="flex flex-wrap gap-1.5">
              <RoleChip on={!p.roles.length} label={t('role_runner')} disabled={saving} onClick={() => p.roles.length && void save({ ...f, roles: [] })} />
              {ROLE_ORDER.map((r) => (
                <RoleChip key={r} on={roleSet.has(r)} label={t(`role_${r}`)} disabled={saving}
                  onClick={() => void save({ ...f, roles: roleSet.has(r) ? p.roles.filter((x) => x !== r) : [...p.roles, r] })} />
              ))}
            </div>
            <p className="mt-1.5 text-[11.5px] text-ink-400">{t('roleHint')}</p>
          </>
        )}
      </div>

      <Q>{t('qMore')}</Q>
      <div className="overflow-hidden rounded-[16px] bg-card">
        <SwitchRow label={t('sw_share_label')} sub={t('sw_share_sub')} on={f.storyEditor} disabled={saving} onToggle={() => void save({ ...f, storyEditor: !f.storyEditor })} />
        <SwitchRow label={t('sw_core_label')} sub={t('sw_core_sub')} on={f.coreRunner} disabled={saving} onToggle={() => void save({ ...f, coreRunner: !f.coreRunner })} />
        <SwitchRow label={t('sw_academy_label')} sub={t('sw_academy_sub')} on={f.academy} disabled={saving} onToggle={() => void save({ ...f, academy: !f.academy })} />
        {!(sup || p.roles.includes('admin')) && (
          <SwitchRow label={t('sw_podium_label')} sub={t('sw_podium_sub')} on={!!(grants as Grants)[p.id]?.podium?.forOthers} disabled={saving}
            onToggle={() => void (async () => {
              setSaving(true); setErr(null); setNote(null);
              try { setErr(await savePodiumForOthers(p.id, !(grants as Grants)[p.id]?.podium?.forOthers, t, setNote)); onChanged(); } finally { setSaving(false); }
            })()} />
        )}
      </div>

      <Q>{t('qPages')} <span className="font-semibold text-ink-400">{t('qPagesBeyond')}</span></Q>
      <div className="overflow-hidden rounded-[16px] bg-card">
        {isStaff(p, grants) && !p.clubManager && (p.roles.includes('admin') || sup)
          ? <p className="px-3.5 py-3 text-13 text-ink-500">{t('adminAllPages')}</p>
          : <SwitchRow label={t('sw_numbers_label')} sub={t('sw_numbers_sub')} on={f.clubManager} disabled={saving} onToggle={() => void save({ ...f, clubManager: !f.clubManager })} />}
        {!isStaff(p, grants) && (
          <div className="flex min-h-[50px] items-center gap-2.5 border-t-[0.5px] border-black/[0.07] px-3 py-2">
            <span className="min-w-0 flex-1"><b className="block text-[14px] text-ink-900">{t('contentTitle')}</b><small className="block text-[11.5px] text-ink-400">{t('contentSub')}</small></span>
            <span className={cn('rounded-full px-2 py-1 text-[11px] font-extrabold', TYPE_ORDER.some((k) => levelOf(p, grants, k).level >= 1) ? 'bg-[#E6F4EC] text-[#0B6B35]' : 'bg-page text-ink-400')}>
              {TYPE_ORDER.some((k) => levelOf(p, grants, k).level >= 1) ? t('contentOpen') : t('contentClosed')}
            </span>
          </div>
        )}
      </div>

      <Q>{t('qContent')}</Q>
      <div className="overflow-hidden rounded-[16px] bg-card">
        {TYPE_ORDER.map((k) => {
          const { level, from } = levelOf(p, grants, k);
          const locked = from === 'role' || from === 'switch';
          return (
            <div key={k} className="flex items-center gap-2 border-t-[0.5px] border-black/[0.06] px-3 py-2 first:border-t-0">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: CONTENT_TYPES[k].color }} />
              <b className="flex-1 text-[13.5px] text-ink-900">{t(`type_${k}`)}</b>
              {locked ? (
                <span className="rounded-full bg-[#E6F4EC] px-2 py-1 text-[11px] font-extrabold text-[#0B6B35]">{from === 'role' ? t('lockedRole') : t('lockedShare')}</span>
              ) : (
                <span className="flex gap-0.5 rounded-[9px] bg-page p-0.5">
                  {((DRAFTABLE.includes(k) ? [0, 1, 2, 3] : [0, 1, 3]) as Lvl[]).map((l) => (
                    <button key={l} type="button" disabled={busy} aria-pressed={level === l} onClick={() => level !== l && onSetLevel(k, l)}
                      className={cn('min-h-[30px] rounded-[7px] px-2 text-[11.5px] font-extrabold', level === l ? (l === 3 ? 'bg-[#DCFCE7] text-[#15803d]' : l === 2 ? 'bg-[#FEF3C7] text-[#b45309]' : l === 1 ? 'bg-[#EEF0FF] text-[#1D2A99]' : 'bg-white text-ink-700') : 'text-ink-400')}>{levelText(t, l)}</button>
                  ))}
                </span>
              )}
            </div>
          );
        })}
      </div>
      {levelNote && <CheckNote>{t('stravaToCheck')}</CheckNote>}
      {levelFailed && <SaveFailed text={t('errTryAgain')} className="mt-2 px-1" />}

      <Q>{t('qAlerts')}</Q>
      {routingError && !routing ? <PartialNote text={t('alertsUnread')} onRetry={() => void rereadRouting()} /> : <div className="rounded-[16px] bg-card px-3.5 py-3 text-13 leading-relaxed text-ink-600">
        {receives.length ? receives.join(' · ') : t('alertsNone')}
        <small className="mt-1 block text-[11.5px] text-ink-400">{t('alertsHint')}</small>
      </div>}

      <Q>{t('qRecent')}</Q>
      <div className="overflow-hidden rounded-[16px] bg-card">
        {mine.length === 0 && <p className="px-3.5 py-3 text-13 text-ink-400">{t('recentNone')}</p>}
        {mine.map((e, i) => (
          <div key={i} className="border-t-[0.5px] border-black/[0.07] px-3.5 py-2.5 first:border-t-0">
            <b className="block text-[13px] text-ink-900">{logText(e, t)}</b>
            <small className="block text-[11px] text-ink-400">{e.byName ?? '—'} · {dm(e.at)}</small>
          </div>
        ))}
      </div>
    </div>
  );
}

export function logText(e: LogEntry, t: T): string {
  if (e.what) return e.what;
  const k = e.kind ? (e.kind in CONTENT_TYPES ? t(`type_${e.kind as ContentType}`) : e.kind) : '';
  return `${k}: ${levelText(t, (e.from ?? 0) as Lvl)} ← ${levelText(t, (e.to ?? 0) as Lvl)}`;
}
export const dm = (iso: string) => { const d = new Date(iso); return `${d.getDate()}.${d.getMonth() + 1} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

export function CheckNote({ children }: { children: React.ReactNode }) {
  return <p role="status" className="mt-2 rounded-[12px] bg-[#FEF3C7] px-3 py-2 text-13 font-bold text-[#b45309]">{children}</p>;
}
function Q({ children }: { children: React.ReactNode }) {
  return <p className="px-1 pb-1.5 pt-4 text-[13px] font-extrabold text-ink-900">{children}</p>;
}
function RoleChip({ on, label, disabled, onClick }: { on: boolean; label: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" disabled={disabled} aria-pressed={on} onClick={onClick} className={cn('min-h-[34px] rounded-full px-3 text-[13px] font-bold disabled:opacity-60', on ? 'bg-ink-900 text-white' : 'bg-page text-ink-600')}>{label}</button>;
}
function SwitchRow({ label, sub, on, disabled, onToggle }: { label: string; sub?: string; on: boolean; disabled?: boolean; onToggle: () => void }) {
  return (
    <div className="flex min-h-[52px] items-center gap-3 border-t-[0.5px] border-black/[0.07] px-3 py-2 first:border-t-0">
      <span className="min-w-0 flex-1"><b className="block text-[14px] text-ink-900">{label}</b>{sub && <small className="block text-[11.5px] leading-snug text-ink-400">{sub}</small>}</span>
      <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onToggle}
        className={cn('relative h-[28px] w-[46px] shrink-0 rounded-full transition-colors disabled:opacity-60', on ? 'bg-[#34C759]' : 'bg-[#d4d4d8]')}>
        <span className={cn('absolute top-[2px] h-6 w-6 rounded-full bg-white shadow transition-all', on ? 'right-[20px]' : 'right-[2px]')} />
      </button>
    </div>
  );
}
