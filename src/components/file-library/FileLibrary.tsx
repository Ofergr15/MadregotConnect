'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import useSWR, { useSWRConfig } from 'swr';
import { ChevronLeft, ChevronRight, File as FileIcon, FileText, Film, Folder, FolderPlus, Image as ImageIcon, Lock, MoreHorizontal, Pin, Search, Trash2, Type, Upload, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { TYPES } from '@/lib/file-library/types';
import { formatBytes } from '@/lib/review-context';
import { cn } from '@/lib/utils';
import { StaffOnlyNotice } from '@/components/StaffOnlyNotice';
import { Button, EmptyState, LoadError, PartialNote, Sheet, SkeletonList } from '@/components/ui';
import { call, CallError, FILES, problemOf, refusedHere, sendFile, type FolderList, type Item, type Listing, type Problem } from './client';

// ═════════════════════════════════════════════════════════════════════════════
// "ספריית קבצים" (item 136): the club's brand files, for admins. Folders, a search, the trash. A file is
// sent straight to storage and is in the list only after the server looked at it. Nothing here deletes for
// good. Names are only ever text; what may hold code (SVG, HTML) is downloaded, never drawn.
// ═════════════════════════════════════════════════════════════════════════════

interface Job { key: number; file: File; to: string | null; part: number; state: 'waiting' | 'sending' | 'checking' | 'failed'; id: string | null; problem: Problem | null }
type Open = { what: 'menu' | 'view' | 'move' | 'rename'; item: Item } | { what: 'folder' };
type Said = { text: string; bad?: boolean; undo?: Item };

const iconOf = (i: Item) => {
  if (i.kind === 'folder') return Folder;
  const family = i.ext ? TYPES[i.ext]?.family : null;
  return family === 'image' ? ImageIcon : family === 'video' ? Film : family === 'font' ? Type : family === 'pdf' || family === 'office' ? FileText : FileIcon;
};
const ACCEPT = Object.keys(TYPES).map((e) => `.${e}`).join(',');
/** Names, people and links here stay out of the analytics: no click, copy or recording of what is inside. A sheet is drawn outside the page, so each has it too. */
const PRIVATE = 'ph-no-capture';
const isFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');

export function FileLibrary() {
  const t = useTranslations('fileLibrary');
  const locale = useLocale();
  const [folder, setFolder] = useState<string | null>(null);
  const [trash, setTrash] = useState(false);
  const [words, setWords] = useState('');
  const [asked, setAsked] = useState('');
  useEffect(() => { const w = setTimeout(() => setAsked(words.trim()), 300); return () => clearTimeout(w); }, [words]);
  const searching = !trash && words.trim() !== '';

  const key = trash ? `${FILES}?trash=1` : searching ? (asked ? `${FILES}?q=${encodeURIComponent(asked)}` : null) : folder ? `${FILES}?folder=${folder}` : FILES;
  const { data, error, mutate } = useSWR<Listing>(key, (url: string) => call<Listing>(url), { keepPreviousData: false, errorRetryCount: 1 });
  const { mutate: write } = useSWRConfig();
  /** Every list that was read is old after a change: a thing can be in more than one. */
  const reread = () => write((k) => typeof k === 'string' && k.startsWith(FILES));

  const [open, setOpen] = useState<Open | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const uploads = useUploads(() => { void reread(); });

  const go = (to: string | null) => { setFolder(to); setTrash(false); setWords(''); setAsked(''); setSaid(null); setOpen(null); };

  const run = async (what: () => Promise<Said | null>) => {
    if (busy) return;
    setBusy(true); setSaid(null); setOpen(null);
    try { setSaid(await what()); } catch (err) { setSaid({ text: t(`problem_${problemOf(err)}`), bad: true }); } finally { setBusy(false); }
    void reread(); // after a refusal too: the list is what made us ask for it
  };
  const patch = (item: Item, body: object, done: (toTop: boolean) => Said | null) => run(async () => done(!!(await call<{ toTop?: boolean }>(`${FILES}/${item.id}`, 'PATCH', body)).toTop));
  const toTrash = (item: Item) => patch(item, { action: 'trash' }, () => ({ text: t('trashed', { name: item.name }), undo: item }));
  const back = (item: Item) => patch(item, { action: 'restore' }, (top) => ({ text: t(top ? 'restoredTop' : 'restored', { name: item.name }) }));
  const download = (item: Item) => run(async () => {
    const { url } = await call<{ url: string }>(`${FILES}/${item.id}/link`);
    const a = document.createElement('a');
    a.href = url; a.rel = 'noreferrer'; a.download = item.name;
    a.click();
    return null;
  });

  const e = error as CallError | undefined;
  if (e?.status === 401 || e?.status === 403) return <StaffOnlyNotice scope="admin" />;
  // The switch: off for the club, or turned off after the page was opened. A folder that is gone has a code of its own.
  if (e?.status === 404 && e.code !== 'folder_gone') return <Shell><EmptyState icon={Lock} title={t('notOpen')} description={t('notOpenBody')} className="rounded-card bg-card" /></Shell>;
  if (e?.code === 'not_set_up') return <Shell><EmptyState icon={Lock} title={t('notSetUp')} description={t('notSetUpBody')} className="rounded-card bg-card" /></Shell>;
  if (e?.status === 404) return <Shell><EmptyState icon={Folder} title={t('folderGone')} className="rounded-card bg-card" action={<Button onClick={() => go(null)}>{t('toTop')}</Button>} /></Shell>;

  const items = data?.items ?? [];
  const path = data?.path ?? [];
  const mayAdd = !trash && !searching && !!data;
  const add = (files: Iterable<File>) => { setSaid(null); uploads.add([...files], folder); };

  return (
    <Shell>
      <div
        data-testid="drop"
        onDragOver={(ev) => { if (mayAdd && isFiles(ev)) { ev.preventDefault(); setOver(true); } }}
        onDragLeave={(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(ev) => { setOver(false); if (!isFiles(ev)) return; ev.preventDefault(); if (mayAdd) add(ev.dataTransfer.files); }}
        className={cn('rounded-card', over && 'outline-dashed outline-2 outline-offset-4 outline-[#8A4308]')}
      >
        {!trash && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-h-[44px] min-w-[180px] flex-1 items-center gap-2 rounded-pill bg-card px-4">
              <Search className="h-4 w-4 shrink-0 text-ink-400" aria-hidden />
              <input type="search" value={words} onChange={(ev) => setWords(ev.target.value)} maxLength={100} dir="auto" placeholder={t('search')} aria-label={t('search')} className="w-full bg-transparent text-base text-ink-900 outline-none" />
            </label>
            <Button variant="secondary" disabled={!mayAdd || busy} onClick={() => setOpen({ what: 'folder' })}><FolderPlus className="h-4 w-4" aria-hidden />{t('newFolder')}</Button>
            <Button disabled={!mayAdd} onClick={() => picker.current?.click()}><Upload className="h-4 w-4" aria-hidden />{t('upload')}</Button>
            <input ref={picker} type="file" multiple accept={ACCEPT} hidden data-testid="picker" onChange={(ev) => { add(ev.target.files ?? []); ev.target.value = ''; }} />
          </div>
        )}

        <nav aria-label={t('path')} className="flex min-h-[44px] flex-wrap items-center gap-x-1 px-1 pt-1 text-sm">
          {trash || searching ? (
            <>
              <b className="text-ink-900">{t(trash ? 'trash' : 'results')}</b>
              <button type="button" onClick={() => { if (trash) go(null); else setWords(''); }} className="min-h-[44px] px-2 font-bold text-brand-600">{t(trash ? 'toFiles' : 'clear')}</button>
            </>
          ) : [{ id: null as string | null, name: t('all') }, ...path].map((c, n, whole) => (
            <span key={c.id ?? 'top'} className="flex items-center gap-1">
              {n > 0 && <ChevronLeft className="h-3.5 w-3.5 text-ink-400 ltr:rotate-180" aria-hidden />}
              {n === whole.length - 1
                ? <b aria-current="page" className="text-ink-900"><bdi>{c.name}</bdi></b>
                : <button type="button" onClick={() => go(c.id)} className="min-h-[44px] font-semibold text-brand-600"><bdi>{c.name}</bdi></button>}
            </span>
          ))}
        </nav>

        <div aria-live="polite">
          {said && (
            <p role={said.bad ? 'alert' : 'status'} className={cn('flex items-center gap-3 px-1 pb-2 text-sm font-bold', said.bad ? 'text-accent-red-ink' : 'text-accent-900')}>
              <span dir="auto">{said.text}</span>
              {said.undo && <button type="button" onClick={() => { void back(said.undo!); }} className="min-h-[44px] shrink-0 text-brand-600">{t('undo')}</button>}
            </p>
          )}
        </div>
        <Uploads {...uploads} />

        {trash && <p className="px-1 pb-2 text-xs text-ink-500">{t('trashNote')}</p>}
        {!data && !error && <SkeletonList count={4} />}
        {!data && error && <LoadError title={t('loadFailed')} description={t('loadFailedBody')} onRetry={() => { void mutate(); }} />}
        {data && error && <PartialNote text={t('oldList')} onRetry={() => { void mutate(); }} />}
        {data && items.length === 0 && (
          <EmptyState icon={trash ? Trash2 : searching ? Search : Folder} title={t(trash ? 'emptyTrash' : searching ? 'noResults' : 'empty')} description={trash || searching ? undefined : t('emptyBody')} className="rounded-card bg-card" />
        )}
        {items.length > 0 && (
          <ul className="overflow-hidden rounded-card bg-card divide-y divide-page">
            {items.map((i) => {
              const Icon = iconOf(i);
              const inner = (
                <>
                  <Icon className={cn('h-6 w-6 shrink-0', i.pinned ? 'text-[#8A4308]' : 'text-ink-400')} aria-hidden />
                  <span className="min-w-0 flex-1 text-start">
                    <b dir="auto" className="block truncate text-[15px] font-semibold text-ink-900">{i.name}</b>
                    <span className="block truncate text-xs text-ink-500">
                      {i.kind === 'folder' ? t('folder') : <bdi dir="ltr">{formatBytes(i.size ?? 0)}</bdi>}
                      {' · '}<bdi dir="ltr">{new Date(trash && i.trashedAt ? i.trashedAt : i.createdAt).toLocaleDateString(locale, { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'Asia/Jerusalem' })}</bdi>
                      {i.by && <> · <bdi>{i.by}</bdi></>}
                      {i.where && <> · {t('in')} <bdi>{i.where.length ? i.where.join(' / ') : t('all')}</bdi></>}
                    </span>
                  </span>
                  {i.pinned && <Pin className="h-4 w-4 shrink-0 text-[#8A4308]" aria-label={t('pinned')} />}
                </>
              );
              return (
                <li key={i.id} data-item={i.id} className="flex items-center">
                  {trash ? (
                    <>
                      <span className="flex min-h-[60px] min-w-0 flex-1 items-center gap-3 px-4 py-2">{inner}</span>
                      <button type="button" disabled={busy} onClick={() => { void back(i); }} className="min-h-[44px] shrink-0 px-4 text-sm font-bold text-brand-600">{t('restore')}</button>
                    </>
                  ) : (
                    <>
                      <button type="button" onClick={() => (i.kind === 'folder' ? go(i.id) : setOpen({ what: 'view', item: i }))} className="flex min-h-[60px] min-w-0 flex-1 items-center gap-3 px-4 py-2 active:bg-page/60">{inner}</button>
                      <button type="button" aria-label={t('actionsFor', { name: i.name })} onClick={() => setOpen({ what: 'menu', item: i })} className="grid h-11 w-11 shrink-0 place-items-center text-ink-500"><MoreHorizontal className="h-5 w-5" aria-hidden /></button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {data?.more && <p className="px-1 pt-2 text-xs text-ink-500">{t('more')}</p>}
        {!trash && !searching && <button type="button" onClick={() => { go(null); setTrash(true); }} className="mt-3 flex min-h-[44px] items-center gap-2 px-1 text-sm font-bold text-ink-500"><Trash2 className="h-4 w-4" aria-hidden />{t('trash')}</button>}
      </div>

      <Sheet className={PRIVATE} open={open?.what === 'menu'} onOpenChange={(v) => { if (!v) setOpen(null); }} title={open?.what === 'menu' ? <bdi>{open.item.name}</bdi> : ''}>
        {open?.what === 'menu' && (
          <div className="divide-y divide-page">
            {open.item.kind === 'file' && <Act onClick={() => { void download(open.item); }}>{t('download')}</Act>}
            <Act onClick={() => setOpen({ what: 'rename', item: open.item })}>{t('rename')}</Act>
            {open.item.pinned ? <p className="px-1 py-3 text-sm text-ink-500">{t('pinnedNote')}</p> : (
              <>
                <Act onClick={() => setOpen({ what: 'move', item: open.item })}>{t('move')}</Act>
                <Act danger onClick={() => { void toTrash(open.item); }}>{t('toTrash')}</Act>
              </>
            )}
          </div>
        )}
      </Sheet>
      <Sheet className={PRIVATE} open={open?.what === 'folder' || open?.what === 'rename'} onOpenChange={(v) => { if (!v) setOpen(null); }} title={t(open?.what === 'rename' ? 'rename' : 'newFolder')}>
        {open?.what === 'folder' && <NameForm first="" onSave={(name) => run(async () => { await call(`${FILES}/folders`, 'POST', { name, parentId: folder }); return { text: t('made', { name }) }; })} />}
        {open?.what === 'rename' && <NameForm first={open.item.name} onSave={(name) => patch(open.item, { action: 'rename', name }, () => ({ text: t('renamed') }))} />}
      </Sheet>
      <Sheet className={PRIVATE} open={open?.what === 'move'} onOpenChange={(v) => { if (!v) setOpen(null); }} title={t('moveTo')}>
        {open?.what === 'move' && <MoveList item={open.item} onPick={(to, name) => patch(open.item, { action: 'move', to }, (top) => ({ text: top ? t('movedTop') : t('moved', { folder: name }) }))} />}
      </Sheet>
      <Sheet className={PRIVATE} open={open?.what === 'view'} onOpenChange={(v) => { if (!v) setOpen(null); }} title={open?.what === 'view' ? <bdi>{open.item.name}</bdi> : ''}>
        {open?.what === 'view' && (
          <>
            <View key={open.item.id} item={open.item} />
            <div className="flex gap-2 pt-4">
              <Button className="flex-1" onClick={() => { void download(open.item); }}>{t('download')}</Button>
              <Button variant="secondary" onClick={() => setOpen({ what: 'menu', item: open.item })}>{t('actions')}</Button>
            </div>
          </>
        )}
      </Sheet>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const t = useTranslations('fileLibrary');
  return (
    <div className={cn(PRIVATE, 'mx-auto max-w-4xl pb-10')}>
      <Link href="/dashboard/coach-tools" className="inline-flex min-h-[44px] items-center gap-1 px-1 text-base text-brand-600">
        <ChevronRight className="h-4 w-4 ltr:rotate-180" aria-hidden />{t('back')}
      </Link>
      <h1 className="px-1 text-3xl font-extrabold tracking-tight text-ink-900">{t('title')}</h1>
      <p className="px-1 pt-1 text-sm text-ink-500">{t('intro')}</p>
      <p className="px-1 pb-4 pt-1 text-sm font-semibold text-ink-700">{t('notFor')}</p>
      {children}
    </div>
  );
}

const Act = ({ danger, onClick, children }: { danger?: boolean; onClick: () => void; children: React.ReactNode }) => (
  <button type="button" onClick={onClick} className={cn('block min-h-[52px] w-full px-1 text-start text-base font-semibold', danger ? 'text-accent-red-ink' : 'text-ink-900')}>{children}</button>
);

function NameForm({ first, onSave }: { first: string; onSave: (name: string) => Promise<void> }) {
  const t = useTranslations('fileLibrary');
  const [name, setName] = useState(first);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (name.trim() && name.trim() !== first) void onSave(name.trim()); }}>
      <label className="block pb-4 text-xs font-semibold text-ink-700">
        {t('name')}
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} dir="auto" autoFocus className="mt-1.5 min-h-[48px] w-full rounded-tile bg-page px-3 text-base font-normal text-ink-900" />
      </label>
      <Button type="submit" className="w-full" disabled={!name.trim() || name.trim() === first}>{t('save')}</Button>
    </form>
  );
}

function MoveList({ item, onPick }: { item: Item; onPick: (to: string | null, name: string) => Promise<void> }) {
  const t = useTranslations('fileLibrary');
  const { data, error, mutate } = useSWR<FolderList>(`${FILES}/folders`, (url: string) => call<FolderList>(url), { errorRetryCount: 1 });
  if (!data) return error ? <LoadError title={t('loadFailed')} description={t('loadFailedBody')} onRetry={() => { void mutate(); }} /> : <SkeletonList count={3} />;
  // Not into itself, nor into what is inside it.
  const rows = data.folders.filter((f) => !f.path.some((c) => c.id === item.id));
  return (
    <ul className="max-h-[55vh] divide-y divide-page overflow-y-auto">
      {[{ id: null as string | null, path: [{ id: '', name: t('all') }] }, ...rows].map((f) => {
        const name = f.path[f.path.length - 1].name;
        return (
          <li key={f.id ?? 'top'}>
            <button type="button" onClick={() => { void onPick(f.id, name); }} className="flex min-h-[52px] w-full items-center gap-3 px-1 text-start text-base text-ink-900" style={{ paddingInlineStart: `${Math.min(f.path.length - (f.id ? 0 : 1), 6) * 16}px` }}>
              <Folder className="h-5 w-5 shrink-0 text-ink-400" aria-hidden /><span dir="auto" className="truncate">{name}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Only what the server names as safe to draw. The link lives ten minutes and is asked for when the sheet opens. */
function View({ item }: { item: Item }) {
  const t = useTranslations('fileLibrary');
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (!item.preview) return;
    let here = true;
    call<{ url: string }>(`${FILES}/${item.id}/link?view=1`).then((r) => { if (here) setUrl(r.url); }, (err) => { if (here) setProblem(problemOf(err)); });
    return () => { here = false; };
  }, [item.id, item.preview]);

  if (!item.preview || broken) return <p className="rounded-card bg-page px-4 py-10 text-center text-sm text-ink-500">{t(broken ? 'viewBroken' : 'noView')}</p>;
  if (problem) return <p role="alert" className="py-6 text-center text-sm font-bold text-accent-red-ink">{t(`problem_${problem}`)}</p>;
  if (!url) return <SkeletonList count={2} />;
  if (item.preview === 'video') return <video src={url} controls playsInline preload="metadata" onError={() => setBroken(true)} className="max-h-[60vh] w-full rounded-card bg-page" />;
  if (item.preview === 'pdf') {
    return (
      <>
        <iframe src={url} title={item.name} referrerPolicy="no-referrer" className="h-[60vh] w-full rounded-card bg-page" />
        <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center text-sm font-bold text-brand-600">{t('openPdf')}</a>
      </>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element -- a private link of ten minutes: the image service must not keep a copy
  return <img src={url} alt={item.name} referrerPolicy="no-referrer" onError={() => setBroken(true)} className="mx-auto max-h-[60vh] max-w-full rounded-card bg-page object-contain" />;
}

/** One file at a time. A failed one stays with its reason until it is tried again or put aside. */
function useUploads(onIn: () => void) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const next = useRef(1);
  const running = useRef(false);
  const queue = useRef<Job[]>([]);
  const set = (key: number, over: Partial<Job>) => setJobs((all) => all.map((j) => (j.key === key ? { ...j, ...over } : j)));

  const work = async () => {
    if (running.current) return;
    running.current = true;
    for (let j = queue.current.shift(); j; j = queue.current.shift()) {
      const job = j;
      set(job.key, { state: job.id ? 'checking' : 'sending' });
      try {
        await sendFile(job.file, job.to, job.id, { part: (part) => set(job.key, { part }), sent: (id) => { job.id = id; set(job.key, { id, state: 'checking' }); } });
        setJobs((all) => all.filter((x) => x.key !== job.key));
        onIn();
      } catch (err) {
        const problem = problemOf(err);
        // A file that was looked at and refused, or never arrived, has to be sent anew.
        const again = job.id && (problem === 'unsure' || problem === 'failed') ? job.id : null;
        set(job.key, { state: 'failed', problem: problem === 'unsure' && !again ? 'failed' : problem, id: again, part: 0 });
      }
    }
    running.current = false;
  };
  const put = (list: Job[]) => { queue.current.push(...list.filter((j) => j.state === 'waiting').map((j) => ({ ...j }))); void work(); };

  const active = jobs.some((j) => j.state !== 'failed');
  useEffect(() => {
    if (!active) return;
    const stay = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [active]);

  return {
    jobs,
    add: (files: File[], to: string | null) => {
      const list = files.map((file): Job => { const problem = refusedHere(file); return { key: next.current++, file, to, part: 0, id: null, problem, state: problem ? 'failed' : 'waiting' }; });
      setJobs((all) => [...all, ...list]);
      put(list);
    },
    retry: (job: Job) => { const j: Job = { ...job, state: 'waiting', problem: null, part: 0 }; set(job.key, j); put([j]); },
    drop: (key: number) => setJobs((all) => all.filter((j) => j.key !== key)),
  };
}

function Uploads({ jobs, retry, drop }: Pick<ReturnType<typeof useUploads>, 'jobs' | 'retry' | 'drop'>) {
  const t = useTranslations('fileLibrary');
  if (!jobs.length) return null;
  return (
    <ul aria-label={t('uploads')} className="mb-3 overflow-hidden rounded-card bg-card divide-y divide-page">
      {jobs.map((j) => (
        <li key={j.key} className="flex min-h-[52px] items-center gap-3 px-4 py-2">
          <span className="min-w-0 flex-1">
            <b dir="auto" className="block truncate text-sm text-ink-900">{j.file.name}</b>
            {j.problem ? <span role="alert" className="block text-xs font-bold text-accent-red-ink">{t(`problem_${j.problem}`)}</span>
              : <span className="block text-xs text-ink-500">{j.state === 'sending' ? t('sending', { percent: Math.round(j.part * 100) }) : t(j.state)}</span>}
            {j.state === 'sending' && <progress value={j.part} max={1} aria-label={j.file.name} className="block h-1 w-full accent-ink-900" />}
          </span>
          {j.state === 'failed' && !refusedHere(j.file) && j.problem !== 'bad_content' && <button type="button" onClick={() => retry(j)} className="min-h-[44px] shrink-0 text-sm font-bold text-brand-600">{t('retry')}</button>}
          {j.state === 'failed' && <button type="button" onClick={() => drop(j.key)} aria-label={t('putAside', { name: j.file.name })} className="grid h-11 w-11 shrink-0 place-items-center text-ink-500"><X className="h-4 w-4" aria-hidden /></button>}
        </li>
      ))}
    </ul>
  );
}
