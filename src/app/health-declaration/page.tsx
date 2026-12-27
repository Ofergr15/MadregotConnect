'use client';

// The club's health declaration (switch `health_declaration`). The words and the questions come from the server
// (src/content/health-declaration.json), so this page holds none of them. Off or not written yet: it says there is
// nothing to sign. Outside the signed-in shell on purpose: the link opens the declaration and nothing on top of it.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { LocaleSwitcher } from '@/components/LocaleSwitcher';

interface Shown { text: string; questions: Array<{ id: string; text: string }>; afterYes: string | null; confirm: string }
interface Own {
  status: 'signed' | 'needs_note' | 'not_signed';
  askedAgain: boolean;
  version: number;
  hash: string;
  declaration: Shown;
  signed: { version: number; name: string; at: string; text: string } | null;
}
type Phase = 'loading' | 'off' | 'signIn' | 'failed' | 'ready';

const dayOf = (iso: string, locale: string) =>
  new Date(iso).toLocaleDateString(locale === 'en' ? 'en-GB' : 'he-IL', { timeZone: 'Asia/Jerusalem' });

export default function HealthDeclarationPage() {
  const t = useTranslations('healthDeclaration');
  const locale = useLocale() === 'en' ? 'en' : 'he';
  const [phase, setPhase] = useState<Phase>('loading');
  const [own, setOwn] = useState<Own | null>(null);
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const [name, setName] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/health-declaration?locale=${locale}`, { headers: await bearerHeaders(false), cache: 'no-store' });
      if (res.status === 401) return setPhase('signIn');
      if (res.status === 403 || res.status === 404 || res.status === 503) return setPhase('off');
      if (!res.ok) return setPhase('failed');
      setOwn((await res.json()) as Own);
      setPhase('ready');
    } catch {
      setPhase('failed');
    }
  }, [locale]);

  useEffect(() => { void load(); }, [load]);

  const complete = !!own && agreed && name.trim().length >= 2 && own.declaration.questions.every((q) => typeof answers[q.id] === 'boolean');

  const submit = async () => {
    if (!own || !complete || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch('/api/health-declaration', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({ version: own.version, hash: own.hash, locale, name: name.trim(), agreed, answers }),
      });
      if (res.ok) {
        setOwn((await res.json()) as Own);
      } else if (res.status === 409) {
        setAnswers({});
        setAgreed(false);
        await load();
        setNotice(t('changed'));
      } else {
        setNotice(t('saveFailed'));
      }
    } catch {
      setNotice(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const done = !!own && own.status !== 'not_signed' && !!own.signed;

  return (
    <main className="mx-auto min-h-[100dvh] max-w-xl px-4 py-8 text-ink-900">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h1 className="text-[22px] font-extrabold">{t('title')}</h1>
        <LocaleSwitcher />
      </div>
      {phase === 'loading' && <p role="status">{t('loading')}</p>}
      {phase === 'off' && <p>{t('off')}</p>}
      {phase === 'failed' && (
        <div>
          <p role="alert">{t('failed')}</p>
          <button type="button" onClick={() => { setPhase('loading'); void load(); }} className="mt-3 min-h-11 underline">{t('retry')}</button>
        </div>
      )}
      {phase === 'signIn' && (
        <div>
          <p>{t('signIn')}</p>
          <Link href="/welcome" className="mt-4 flex min-h-12 items-center justify-center rounded-xl bg-ink-900 px-4 font-bold text-white">{t('signInButton')}</Link>
        </div>
      )}
      {phase === 'ready' && own && done && own.signed && (
        <section>
          <p role="status" className="font-bold">{t('signedAt', { date: dayOf(own.signed.at, locale) })}</p>
          <p className="mt-1">{t('signedBy', { name: own.signed.name })}</p>
          {own.status === 'needs_note' && own.declaration.afterYes && <p className="mt-4 whitespace-pre-line">{own.declaration.afterYes}</p>}
          <h2 className="mt-6 font-bold">{t('readSigned')}</h2>
          <p className="mt-2 whitespace-pre-line leading-relaxed">{own.signed.text}</p>
        </section>
      )}
      {phase === 'ready' && own && !done && (
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {own.askedAgain && <p className="mb-4 font-bold">{t('again')}</p>}
          <p className="mb-4 text-[14px] text-ink-700">{t('private')}</p>
          <p className="whitespace-pre-line leading-relaxed">{own.declaration.text}</p>
          {own.declaration.questions.map((q) => (
            <fieldset key={q.id} className="mt-5">
              <legend>{q.text}</legend>
              <div className="mt-2 flex gap-6">
                {[true, false].map((v) => (
                  <label key={String(v)} className="flex min-h-11 items-center gap-2">
                    <input type="radio" name={q.id} checked={answers[q.id] === v} onChange={() => setAnswers((a) => ({ ...a, [q.id]: v }))} />
                    {v ? t('yes') : t('no')}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <label className="mt-6 flex min-h-11 items-start gap-3">
            <input type="checkbox" className="mt-1" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <span className="whitespace-pre-line">{own.declaration.confirm}</span>
          </label>
          <label className="mt-4 block">
            {t('name')}
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="name" className="mt-1 block min-h-12 w-full rounded-xl border border-ink-300 bg-white px-3 text-[16px]" />
          </label>
          {notice && <p role="alert" className="mt-4">{notice}</p>}
          <button type="submit" disabled={!complete || saving} className="mt-6 min-h-12 w-full rounded-xl bg-ink-900 px-4 font-bold text-white disabled:opacity-40">
            {saving ? t('saving') : t('submit')}
          </button>
        </form>
      )}
    </main>
  );
}
