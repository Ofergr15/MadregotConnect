'use client';

import { useState } from 'react';
import { Mail } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { SEND_ALL_CONFIRM, type CampaignTotals, type RecipientState } from '@/lib/email/tracking';

// ═════════════════════════════════════════════════════════════════════════════
// ניהול ← מרכז המיילים (b25, flag `email_center`, admin only).
// Preview every club mail, send a test to yourself, compose the "עדכונים" newsletter,
// and see per send who received / opened / clicked — with resend to who hasn't opened.
// Nothing reaches the club without a test first and a typed confirmation.
// ═════════════════════════════════════════════════════════════════════════════

const API = '/api/admin/email-center';
const CONFIRM = SEND_ALL_CONFIRM;

interface Campaign {
  id: string; created_at: string; kind: string; subject: string; status: string;
  sent_at: string | null; recipient_count: number; parent_id: string | null; totals: CampaignTotals;
}
interface ListResp { ready: boolean; campaigns?: Campaign[]; transactional?: Array<{ template: string; totals: CampaignTotals }> }
interface DetailResp {
  ready: boolean; campaign: Campaign; totals: CampaignTotals; unopened: string[];
  recipients: Array<{ logId: string; email: string; name: string | null; state: RecipientState; sentAt: string; openedAt: string | null; clickedAt: string | null; opens: number; clicks: number }>;
}
interface Item { title: string; body: string; href: string; linkLabel: string }

/** Chip tone per recipient state; the label is `emailCenter.state.<state>` in messages/*.json. */
const STATE_TONE: Record<RecipientState, string> = {
  clicked: 'bg-[#DCFCE7] text-[#15803d]',
  opened: 'bg-[#DCFCE7] text-[#15803d]',
  delivered: 'bg-[#E0E7FF] text-[#3730a3]',
  sent: 'bg-[#f1f1f3] text-ink-500',
  bounced: 'bg-[#FEE2E2] text-[#b91c1c]',
  complained: 'bg-[#FEE2E2] text-[#b91c1c]',
  failed: 'bg-[#FEE2E2] text-[#b91c1c]',
  skipped: 'bg-[#f1f1f3] text-ink-500',
};
const when = (iso: string | null) => iso ? new Date(iso).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }) : '—';

async function post(body: unknown) {
  const res = await fetch(API, { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

function Totals({ t }: { t: CampaignTotals }) {
  const tr = useTranslations('emailCenter.totals');
  const cell = (label: string, v: number | string, tone = 'text-ink-900') => (
    <div className="rounded-xl bg-[#FBF6F3] px-3 py-2 text-center"><div className={cn('text-lg font-extrabold', tone)}>{v}</div><div className="text-[11px] text-ink-500">{label}</div></div>
  );
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
      {cell(tr('recipients'), t.recipients)}
      {cell(tr('delivered'), t.delivered)}
      {cell(tr('opened'), t.openRate == null ? t.opened : `${t.opened} · ${t.openRate}%`, 'text-[#15803d]')}
      {cell(tr('clicked'), t.clicked)}
      {cell(tr('bounced'), t.bounced, t.bounced ? 'text-[#b91c1c]' : undefined)}
      {cell(tr('failed'), t.failed + t.complained, t.failed + t.complained ? 'text-[#b91c1c]' : undefined)}
    </div>
  );
}

export default function EmailCenterPage() {
  const t = useTranslations('emailCenter');
  const [tab, setTab] = useState<'preview' | 'compose' | 'sends'>('preview');
  return (
    <div dir="rtl" className="mx-auto max-w-3xl px-4 py-6">
      <div className="mb-4 flex items-center gap-2"><Mail className="h-5 w-5 text-[#23208F]" /><h1 className="text-xl font-extrabold text-ink-900">{t('title')}</h1></div>
      <div className="mb-5 flex gap-2">
        {(['preview', 'compose', 'sends'] as const).map((k) => (
          <button key={k} onClick={() => setTab(k)} className={cn('rounded-full px-4 py-1.5 text-sm font-bold', tab === k ? 'bg-[#23208F] text-white' : 'bg-[#f1f1f3] text-ink-700')}>{t(`tabs.${k}`)}</button>
        ))}
      </div>
      {tab === 'preview' && <PreviewTab />}
      {tab === 'compose' && <ComposeTab onSent={() => setTab('sends')} />}
      {tab === 'sends' && <SendsTab />}
    </div>
  );
}

function Frame({ html }: { html?: string }) {
  const t = useTranslations('emailCenter');
  return <iframe title={t('tabs.preview')} srcDoc={html || ''} sandbox="" className="h-[640px] w-full rounded-2xl border border-[#EDE3DC] bg-white" />;
}

function PreviewTab() {
  const t = useTranslations('emailCenter');
  const [kind, setKind] = useState('welcome');
  const { data, error } = useApi<{ subject: string; html: string }>(`${API}?preview=${kind}`);
  const [msg, setMsg] = useState<string | null>(null);
  const test = async () => {
    setMsg(t('sending'));
    const { json } = await post({ action: 'test', kind });
    setMsg(json.ok ? t('preview.testSent', { to: json.to }) : t('notSent', { reason: String(json.reason || json.error || json.status) }));
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={kind} onChange={e => setKind(e.target.value)} className="rounded-xl border px-3 py-2 text-sm">
          <option value="welcome">{t('preview.kind.welcome')}</option>
          <option value="newsletter">{t('preview.kind.newsletter')}</option>
          <option value="declined">{t('preview.kind.declined')}</option>
        </select>
        <button onClick={test} className="rounded-full bg-[#F0643C] px-4 py-2 text-sm font-bold text-white">{t('sendTest')}</button>
        {msg && <span className="text-sm text-ink-500">{msg}</span>}
      </div>
      {error ? <p className="text-sm text-[#b91c1c]">{t('preview.loadFailed', { error: String(error.message || error) })}</p> : <>
        <div className="text-sm text-ink-500">{t('preview.subject')} <b className="text-ink-900">{data?.subject}</b></div>
        <Frame html={data?.html} />
      </>}
      <p className="text-xs text-ink-500">{t('preview.othersNote')}</p>
    </div>
  );
}

function ComposeTab({ onSent }: { onSent: () => void }) {
  const t = useTranslations('emailCenter');
  const [title, setTitle] = useState('');
  const [intro, setIntro] = useState('');
  const [items, setItems] = useState<Item[]>([{ title: '', body: '', href: '', linkLabel: '' }]);
  const [html, setHtml] = useState<string>();
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [tested, setTested] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = { title, intro, items };
  const dirty = () => { setCampaignId(null); setTested(false); };

  const preview = async () => {
    const { json } = await post({ action: 'preview', input });
    if (json.html) setHtml(json.html); else setMsg(json.error);
  };
  const saveAndTest = async () => {
    setBusy(true); setMsg(t('compose.saving'));
    let id = campaignId;
    if (!id) {
      const c = await post({ action: 'create', input });
      if (!c.json.id) { setBusy(false); return setMsg(c.json.error || t('compose.saveFailed')); }
      id = c.json.id as string; setCampaignId(id);
    }
    const { json } = await post({ action: 'test', kind: 'newsletter', campaignId: id });
    setBusy(false);
    setTested(!!json.ok);
    setMsg(json.ok ? t('compose.testSent', { to: json.to }) : t('notSent', { reason: String(json.reason || json.error) }));
  };
  const sendAll = async () => {
    if (!campaignId) return;
    setBusy(true); setMsg(t('compose.sendingAll'));
    const { json } = await post({ action: 'send', campaignId, confirm });
    setBusy(false);
    if (json.ok) { setMsg(t('compose.sentCount', { sent: json.sent, recipients: json.recipients })); onSent(); } else setMsg(json.error);
  };
  const setItem = (i: number, k: keyof Item, v: string) => { dirty(); setItems(items.map((it, n) => (n === i ? { ...it, [k]: v } : it))); };

  return (
    <div className="space-y-3">
      <input value={title} onChange={e => { dirty(); setTitle(e.target.value); }} placeholder={t('compose.titlePlaceholder')} className="w-full rounded-xl border px-3 py-2 font-bold" />
      <textarea value={intro} onChange={e => { dirty(); setIntro(e.target.value); }} placeholder={t('compose.introPlaceholder')} rows={2} className="w-full rounded-xl border px-3 py-2 text-sm" />
      {items.map((it, i) => (
        <div key={i} className="space-y-2 rounded-2xl border border-[#EDE3DC] bg-[#FBF6F3] p-3">
          <input value={it.title} onChange={e => setItem(i, 'title', e.target.value)} placeholder={t('compose.itemTitlePlaceholder', { n: i + 1 })} className="w-full rounded-lg border px-3 py-1.5 text-sm font-bold" />
          <textarea value={it.body} onChange={e => setItem(i, 'body', e.target.value)} placeholder={t('compose.bodyPlaceholder')} rows={2} className="w-full rounded-lg border px-3 py-1.5 text-sm" />
          <div className="flex gap-2">
            <input value={it.href} onChange={e => setItem(i, 'href', e.target.value)} placeholder={t('compose.hrefPlaceholder')} dir="ltr" className="flex-1 rounded-lg border px-3 py-1.5 text-sm" />
            <input value={it.linkLabel} onChange={e => setItem(i, 'linkLabel', e.target.value)} placeholder={t('compose.linkLabelPlaceholder')} className="w-32 rounded-lg border px-3 py-1.5 text-sm" />
          </div>
        </div>
      ))}
      {items.length < 8 && <button onClick={() => { dirty(); setItems([...items, { title: '', body: '', href: '', linkLabel: '' }]); }} className="text-sm font-bold text-[#23208F]">{t('compose.addItem')}</button>}
      <div className="flex flex-wrap gap-2">
        <button onClick={preview} disabled={!title} className="rounded-full bg-[#f1f1f3] px-4 py-2 text-sm font-bold disabled:opacity-50">{t('tabs.preview')}</button>
        <button onClick={saveAndTest} disabled={!title || busy} className="rounded-full bg-[#F0643C] px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{t('sendTest')}</button>
      </div>
      {html && <Frame html={html} />}
      {tested && (
        <div className="space-y-2 rounded-2xl border-2 border-[#F0643C] p-4">
          <p className="text-sm font-bold text-ink-900">{t('compose.sendAllTitle')}</p>
          <p className="text-xs text-ink-500">{t('compose.confirmPrompt')} <b>{CONFIRM}</b></p>
          <input value={confirm} onChange={e => setConfirm(e.target.value)} className="w-full rounded-lg border px-3 py-1.5 text-sm" />
          <button onClick={sendAll} disabled={confirm !== CONFIRM || busy} className="rounded-full bg-[#23208F] px-4 py-2 text-sm font-bold text-white disabled:opacity-40">{t('compose.sendAll')}</button>
        </div>
      )}
      {msg && <p className="text-sm text-ink-700">{msg}</p>}
    </div>
  );
}

function SendsTab() {
  const t = useTranslations('emailCenter');
  const { data, error } = useApi<ListResp>(API);
  const [open, setOpen] = useState<string | null>(null);
  if (error) return <p className="text-sm text-[#b91c1c]">{t('sends.loadError', { error: String((error as Error).message || error) })}</p>;
  if (!data) return <p className="text-sm text-ink-500">{t('loading')}</p>;
  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-500">{t('mppNote')}</p>
      <h2 className="font-extrabold text-ink-900">{t('sends.campaignsTitle')}</h2>
      {!(data.campaigns || []).length && <p className="text-sm text-ink-500">{t('sends.none')}</p>}
      {(data.campaigns || []).map(c => (
        <div key={c.id} className="rounded-2xl border border-[#EDE3DC] p-3">
          <button onClick={() => setOpen(open === c.id ? null : c.id)} className="mb-2 w-full text-right">
            <div className="font-bold text-ink-900">{c.subject}</div>
            <div className="text-xs text-ink-500">{c.kind === 'resend_unopened' ? `${t('sends.resendKind')} · ` : ''}{c.status === 'sent' ? t('sentAt', { when: when(c.sent_at) }) : c.status}</div>
          </button>
          <Totals t={c.totals} />
          {open === c.id && <CampaignDetail id={c.id} />}
        </div>
      ))}
      <h2 className="pt-2 font-extrabold text-ink-900">{t('sends.transactionalTitle')}</h2>
      {(data.transactional || []).map(t => (
        <div key={t.template} className="rounded-2xl border border-[#EDE3DC] p-3">
          <div className="mb-2 text-sm font-bold text-ink-900" dir="ltr">{t.template}</div>
          <Totals t={t.totals} />
        </div>
      ))}
    </div>
  );
}

function CampaignDetail({ id }: { id: string }) {
  const t = useTranslations('emailCenter');
  const { data, mutate } = useApi<DetailResp>(`${API}?campaign=${id}`);
  const [onlyUnopened, setOnlyUnopened] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  if (!data) return <p className="mt-2 text-sm text-ink-500">{t('loading')}</p>;
  const unopened = new Set(data.unopened);
  const rows = onlyUnopened ? data.recipients.filter(r => unopened.has(r.logId)) : data.recipients;
  const resend = async () => {
    setMsg(t('detail.resending'));
    const { json } = await post({ action: 'resend_unopened', campaignId: id, confirm });
    setMsg(json.ok ? t('detail.resentCount', { sent: json.sent, recipients: json.recipients }) : json.error);
    mutate();
  };
  return (
    <div className="mt-3 space-y-2">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyUnopened} onChange={e => setOnlyUnopened(e.target.checked)} /> {t('detail.onlyUnopened', { n: data.unopened.length })}</label>
      <div className="max-h-96 divide-y overflow-auto rounded-xl border">
        {rows.map(r => (
          <div key={r.logId} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
            <div className="min-w-0"><div className="truncate font-bold text-ink-900">{r.name || r.email}</div><div className="truncate text-xs text-ink-500" dir="ltr">{r.email}</div></div>
            <div className="shrink-0 text-left">
              <span className={cn('rounded-full px-2 py-0.5 text-xs font-bold', STATE_TONE[r.state])}>{t(`state.${r.state}`)}</span>
              <div className="text-[11px] text-ink-500">{r.openedAt ? t('openedAt', { when: when(r.openedAt) }) : t('sentAt', { when: when(r.sentAt) })}</div>
            </div>
          </div>
        ))}
      </div>
      {data.unopened.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <input value={confirm} onChange={e => setConfirm(e.target.value)} placeholder={t('detail.typeConfirm', { phrase: CONFIRM })} className="rounded-lg border px-3 py-1.5 text-sm" />
          <button onClick={resend} disabled={confirm !== CONFIRM} className="rounded-full bg-[#23208F] px-4 py-2 text-sm font-bold text-white disabled:opacity-40">{t('detail.resendButton', { n: data.unopened.length })}</button>
        </div>
      )}
      {msg && <p className="text-sm text-ink-700">{msg}</p>}
    </div>
  );
}
