'use client';

import { useMemo, useRef, useState, type SetStateAction } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ShieldCheck } from 'lucide-react';
import { apiHeaders, useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { FeedAvatar } from '@/components/FeedAvatar';
import { CONTENT_TYPES, TYPE_ORDER, type ContentType } from '@/lib/content/hub';
import type { RolePerson } from '@/lib/auth/roles';
import type { Grants, LogEntry } from '@/lib/access/grants';
import { AlertsTab, PagesTab } from '@/components/access/RoleTabs';
import { asksToCheck, CheckNote, DRAFTABLE, NOTHING_SAID, PeopleTab, PersonPage, PickPerson, SaidLines, dm, isStaff, levelOf, levelText, logText, type G, type Lvl, type Said } from '@/components/access/PeopleTab';
import { BackNav, LoadError, SaveFailed, Sheet } from '@/components/ui';
import { onTabKeys } from '@/components/ui/tab-keys';

// ═════════════════════════════════════════════════════════════════════════════
// ניהול ← הרשאות — one place for who sees and publishes what (mockups/access-hub.html,
// access-people.html; Ofer 10-23/24). אנשים: one sentence each or by group, and one
// page per person where everything changes (components/access/PeopleTab). תוכן: each
// part in sentences. עמודים, התראות: per role (components/access/RoleTabs). יומן: who
// changed what — Content levels, roles, switches, pages.
// ═════════════════════════════════════════════════════════════════════════════

type Tab = 'people' | 'content' | 'pages' | 'alerts' | 'log';
const TABS: readonly string[] = ['people', 'content', 'pages', 'alerts', 'log'];
/** The settings screens that lead here, and so where "back" goes. */
const FROM: readonly string[] = ['tabs', 'notifRouting'];

export default function AccessPage() {
  const tp = useTranslations('accessPeople');
  const { data: roles, error: rolesError, mutate: reloadRoles } = useApi<{ people: RolePerson[] }>('/api/admin/roles');
  const { data: acc, error: accError, mutate } = useApi<{ grants: Grants; log: LogEntry[]; supers?: string[] }>('/api/admin/access');
  // ?tab= opens a tab, ?role= / ?kind= mark what the reader came to change.
  const params = useSearchParams();
  const asked = params?.get('tab') ?? '';
  const from = params?.get('from') ?? '';
  const [tab, setTab] = useState<Tab>(TABS.includes(asked) ? (asked as Tab) : 'people');
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ kind: ContentType; level: Lvl } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // The last content level was saved, and the account has a Strava to check.
  const [toCheck, setToCheck] = useState(false);
  // What the last save of roles said. Kept here: the person's page is taken down when the read after the save fails.
  const [said, setSaid] = useState<Said>(NOTHING_SAID);
  // Whose page is open now. A save that ends after that page was left is said on whichever page is open, with the person's name.
  const openRef = useRef<string | null>(null);
  const [away, setAway] = useState<Record<string, { name: string; said: Said }>>({});
  const sayAway = (id: string, name: string, change: SetStateAction<Said>) => setAway((all) => {
    const before = all[id]?.said ?? NOTHING_SAID;
    return { ...all, [id]: { name, said: typeof change === 'function' ? change(before) : change } };
  });
  const grants: G = useMemo(() => ({ ...(acc?.grants ?? {}), __supers: acc?.supers ?? [] }) as G, [acc]);
  const people = roles?.people ?? [];
  const setOpen = (p: RolePerson | null) => { setFailed(false); setToCheck(false); setSaid(NOTHING_SAID); setAway({}); openRef.current = p?.id ?? null; setOpenId(openRef.current); if (p) window.scrollTo({ top: 0 }); };

  const set = async (athleteId: string, kind: ContentType, level: Lvl) => {
    setBusy(true);
    setFailed(false);
    setToCheck(false);
    const from = openRef.current;
    const here = () => openRef.current === from;
    const name = people.find((p) => p.id === athleteId)?.name ?? '—';
    const notSaved = () => { if (here()) setFailed(true); else sayAway(athleteId, name, (s) => ({ ...s, err: tp('errTryAgain') })); };
    try {
      const res = await fetch('/api/admin/access', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ athleteId, kind, level }) });
      if (res.ok) { const check = await asksToCheck(res); if (here()) setToCheck(check); else if (check) sayAway(athleteId, name, (s) => ({ ...s, note: tp('stravaToCheck') })); await mutate(); }
      else notSaved();
      return res.ok;
    } catch { notSaved(); return false; } finally { setBusy(false); }
  };
  const reload = async () => { await Promise.all([reloadRoles(), mutate()]); };

  // Both answers are needed to say what somebody has. While one is missing, or could not be read again after a change, nothing
  // is said and nothing can be pressed: an empty list here reads as "nobody has access".
  const lost = !!rolesError || !!accError;
  const ready = !lost && !!roles && !!acc;
  const notReady = lost ? (
    <>
      <SaidLines said={said} />
      {toCheck && <div className="mb-2.5"><CheckNote>{tp('stravaToCheck')}</CheckNote></div>}
      {failed && <SaveFailed text={tp('errTryAgain')} className="mb-2 px-1" />}
      <LoadError onRetry={() => void reload()} />
    </>
  ) : <div className="h-40 animate-pulse rounded-[16px] bg-card" />;

  const awayLines = Object.entries(away).map(([id, { name, said: s }]) => (
    <div key={id} dir="rtl"><SaidLines said={{ err: s.err && `${name}: ${s.err}`, note: s.note && `${name}: ${s.note}` }} /></div>
  ));

  if (openId && !ready) return <div className="pb-10" dir="rtl">{awayLines}<BackNav label={tp('back')} onBack={() => setOpen(null)} />{notReady}</div>;
  const open = openId ? people.find((p) => p.id === openId) : null;
  if (open) {
    return <>{awayLines}<PersonPage p={open} grants={grants} log={acc?.log ?? []} busy={busy} levelFailed={failed} levelNote={toCheck} said={said} onSaid={(s) => { if (openRef.current === open.id) setSaid(s); else sayAway(open.id, open.name, s); }} onBack={() => setOpen(null)} onChanged={reload} onSetLevel={(k, l) => void set(open.id, k, l)} /></>;
  }

  return (
    <div className="pb-10" dir="rtl">
      {awayLines}
      {FROM.includes(from) ? <BackNav label={tp('toSettings')} href={`/dashboard/settings?tab=${from}`} /> : <BackNav label={tp('toManage')} href="/dashboard/coach-tools" />}
      <div className="flex items-center gap-3 pb-3">
        <span className="grid h-[46px] w-[46px] place-items-center rounded-[12px] bg-[#16A34A] text-white"><ShieldCheck className="h-6 w-6" /></span>
        <h1 className="text-[30px] font-extrabold tracking-[-0.4px] text-ink-900">{tp('back')}</h1>
      </div>
      <div className="mb-3 flex gap-[3px] rounded-[10px] bg-[#e4e4ea] p-[3px]" role="tablist" aria-label={tp('back')} onKeyDown={onTabKeys}>
        {(['people', 'content', 'pages', 'alerts', 'log'] as const).map((k) => (
          <button key={k} type="button" role="tab" id={`access-tab-${k}`} aria-selected={tab === k} aria-controls="access-panel" tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}
            className={cn('min-h-[34px] flex-1 rounded-[8px] text-[13px] font-bold', tab === k ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500')}>{tp(`tab_${k}`)}</button>
        ))}
      </div>

      <div role="tabpanel" id="access-panel" aria-labelledby={`access-tab-${tab}`}>
      {tab === 'people' && (ready ? <PeopleTab people={people} grants={grants} onOpen={setOpen} onChanged={reload} /> : notReady)}

      {(tab === 'content' || tab === 'log') && !ready && notReady}
      {tab === 'content' && ready && (
        <>
          <p className="mb-2.5 px-1 text-[12.5px] text-ink-500">{tp('contentIntro')}</p>
          {toCheck && <div className="mb-2.5"><CheckNote>{tp('stravaToCheck')}</CheckNote></div>}
          {TYPE_ORDER.map((k) => {
            const m = CONTENT_TYPES[k];
            const pub = people.filter((p) => !isStaff(p, grants) && levelOf(p, grants, k).level === 3);
            const see = people.filter((p) => !isStaff(p, grants) && levelOf(p, grants, k).level === 1);
            return (
              <section key={k} className="mb-2.5 overflow-hidden rounded-[16px] bg-card">
                <div className="flex items-center gap-2.5 px-3 pb-1.5 pt-3">
                  <span className="h-[26px] w-[26px] rounded-[8px]" style={{ background: m.color }} />
                  <b className="flex-1 text-[15.5px] text-ink-900">{tp(`type_${k}`)}</b>
                </div>
                <Line label={tp('linePublish')} tone="text-[#15803d]">
                  <Tag role>{tp('staffTag')}</Tag>
                  {pub.map((p) => <Tag key={p.id} p={p} onClick={() => setOpen(p)} />)}
                  <AddTag onClick={() => setAdding({ kind: k, level: 3 })} />
                </Line>
                {DRAFTABLE.includes(k) && (
                  <Line label={tp('lineApproval')} tone="text-[#b45309]">
                    {people.filter((p) => !isStaff(p, grants) && levelOf(p, grants, k).level === 2).map((p) => <Tag key={p.id} p={p} onClick={() => setOpen(p)} />)}
                    <AddTag onClick={() => setAdding({ kind: k, level: 2 })} />
                  </Line>
                )}
                <Line label={tp('lineSee')} tone="text-[#1D2A99]">
                  {see.map((p) => <Tag key={p.id} p={p} onClick={() => setOpen(p)} />)}
                  <AddTag onClick={() => setAdding({ kind: k, level: 1 })} />
                </Line>
                <p className="px-3 pb-3 text-[11.5px] text-ink-400">{tp('restDont')}</p>
              </section>
            );
          })}
        </>
      )}

      {tab === 'pages' && <PagesTab role={params?.get('role')} />}
      {tab === 'alerts' && <AlertsTab kind={params?.get('kind')} />}

      {tab === 'log' && ready && (
        <div className="overflow-hidden rounded-[16px] bg-card">
          {(acc?.log ?? []).length === 0 && <p className="px-3.5 py-3.5 text-13 text-ink-400">{tp('logEmpty')}</p>}
          {(acc?.log ?? []).map((e, i) => (
            <button key={i} type="button" onClick={() => { const p = people.find((x) => x.id === e.athleteId); if (p) setOpen(p); }}
              className="block w-full border-t-[0.5px] border-black/[0.08] px-3.5 py-2.5 text-start first:border-t-0">
              <b dir="auto" className="block text-[14px] text-ink-900">{e.name ?? '—'} · {logText(e, tp)}</b>
              <small className="block text-[11.5px] text-ink-400">{e.byName ?? '—'} · {dm(e.at)}</small>
            </button>
          ))}
        </div>
      )}

      </div>

      <Sheet open={!!adding && ready} onOpenChange={(o) => { if (!o) { setAdding(null); setFailed(false); } }}
        title={adding ? `${tp(`type_${adding.kind}`)} · ${levelText(tp, adding.level)}` : ''}>
        {adding && ready && (
          <>
            {failed && <SaveFailed className="mb-2 text-center" />}
            <PickPerson people={people.filter((p) => !isStaff(p, grants) && levelOf(p, grants, adding.kind).level !== adding.level)} onPick={async (p) => { if (await set(p.id, adding.kind, adding.level)) setAdding(null); }} />
          </>
        )}
      </Sheet>
    </div>
  );
}

function Line({ label, tone, children }: { label: string; tone: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 px-3 py-1.5">
      <span className={cn('w-[68px] shrink-0 whitespace-nowrap pt-[5px] text-[12px] font-extrabold', tone)}>{label}</span>
      <span className="flex flex-1 flex-wrap gap-1">{children}</span>
    </div>
  );
}
function Tag({ p, role, children, onClick }: { p?: RolePerson; role?: boolean; children?: React.ReactNode; onClick?: () => void }) {
  if (role) return <span className="inline-flex h-[26px] items-center rounded-full bg-[#EEF0FF] px-2.5 text-[12px] font-bold text-[#1D2A99]">{children}</span>;
  return (
    <button type="button" onClick={onClick} className="inline-flex h-[26px] items-center gap-1 rounded-full bg-page pe-2.5 ps-1 text-[12px] font-bold text-ink-700">
      <FeedAvatar name={p!.name} url={p!.avatarUrl} className="h-[18px] w-[18px] text-[8px]" /><span dir="auto">{p!.name}</span>
    </button>
  );
}
function AddTag({ onClick }: { onClick: () => void }) {
  const tp = useTranslations('accessPeople');
  return <button type="button" onClick={onClick} aria-label={tp('add')} className="inline-flex h-[26px] min-w-[26px] items-center justify-center rounded-full border-[1.5px] border-dashed border-[#d1d5db] px-2 text-13 font-bold text-ink-400">+</button>;
}
