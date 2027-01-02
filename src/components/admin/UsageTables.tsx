'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Spinner } from '@/components/ui';
import type { Counts, Usage } from '@/lib/admin/usage';
import { useApi } from '@/lib/api';

const DASH = '—';

function Table({ title, head, rows }: { title: string; head: string[]; rows: Array<{ key: string; cells: ReactNode[] }> }) {
  return (
    <section className="mt-6">
      <h2 className="text-lg font-bold text-ink-700">{title}</h2>
      <div className="mt-2 overflow-x-auto rounded-2xl bg-card">
        <table className="w-full text-start text-sm text-ink-700">
          <thead><tr>{head.map((h) => <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 text-start font-semibold text-ink-400">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => <tr key={r.key} className="border-t border-page">{r.cells.map((c, i) => <td key={head[i]} className="whitespace-nowrap px-3 py-2"><bdi>{c}</bdi></td>)}</tr>)}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Plain tables, before a drawing. What is missing or left out is said on the page. `ph-no-capture`: names, so it is in no recording. */
export function UsageTables() {
  const t = useTranslations('usagePage');
  const locale = useLocale();
  const { data, error } = useApi<Usage>('/api/admin/usage');
  if (error) return <p role="alert" className="p-6 text-center text-ink-500">{t((error as { status?: number }).status === 404 ? 'off' : 'failed')}</p>;
  if (!data) return <div className="mt-20 flex justify-center"><Spinner size={28} /></div>;

  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(locale, { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : DASH);
  const counts = (c: Counts) => [c.members, c.today, c.week, c.month, c.never];
  const heads = [t('members'), t('today'), t('week'), t('month'), t('never')];
  const { list } = data;

  return (
    <div className="ph-no-capture mx-auto max-w-6xl px-4 py-5">
      <h1 className="text-2xl font-extrabold text-ink-700">{t('title')}</h1>
      <p className="mt-1 text-sm text-ink-500">{t('what')}</p>
      <p className="mt-1 text-sm text-ink-500">{t('readAt', { at: when(data.at) })} · <Link href="/dashboard/onboarding-funnel" className="font-semibold underline">{t('funnel')}</Link></p>

      <Table title={t('totals')} head={heads} rows={[{ key: 'all', cells: counts(data.totals) }]} />
      <Table title={t('byPack')} head={[t('pack'), ...heads]} rows={data.byPack.map((r) => ({ key: r.key ?? '-', cells: [r.name || t('noPack'), ...counts(r)] }))} />
      <Table title={t('byRole')} head={[t('role'), ...heads]} rows={data.byRole.map((r) => ({ key: r.key ?? '-', cells: [t(`roles.${r.key}`), ...counts(r)] }))} />
      <Table title={t('byApp')} head={[t('version'), t('members')]} rows={data.byApp.map((r) => ({ key: r.key ?? '-', cells: [r.key ?? t('noPhone'), r.members] }))} />
      <Table title={t('byWeb', { days: data.web.days })} head={[t('version'), t('members')]} rows={data.byWeb.map((r) => ({ key: r.key ?? '-', cells: [r.key ?? t('noWeb'), r.members] }))} />
      {data.web.cut && <p className="mt-2 text-sm font-semibold text-ink-700">{t('webCut')}</p>}

      <Table
        title={t('people')}
        head={[t('name'), t('pack'), t('role'), t('app'), t('last'), t('web', { days: data.web.days }), t('push')]}
        rows={data.people.map((p) => ({ key: p.id, cells: [
          p.name || DASH, p.pack ?? DASH, t(`roles.${p.role}`), p.app ?? DASH, when(p.lastSeenAt), when(p.webOpenedAt), t(p.push ? 'on' : 'offWord'),
        ] }))}
      />
      <p className="mt-2 text-sm text-ink-700">{t('shown', { n: list.shown })}</p>
      {list.more > 0 && <p className="mt-1 text-sm font-semibold text-ink-700">{t('more', { n: list.more })}</p>}
      {list.notNamed > 0 && <p className="mt-1 text-sm text-ink-700">{t('notNamed', { n: list.notNamed })}</p>}
      {list.admins > 0 && <p className="mt-1 text-sm text-ink-700">{t('admins', { n: list.admins })}</p>}
    </div>
  );
}
