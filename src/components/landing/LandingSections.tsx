'use client';

import { useTranslations } from 'next-intl';

// /register reads `?onb=v2` (lib/install/v2), the joining journey; `path` preselects the track.
const CLUB_HREF = '/register?onb=v2&path=club';
const ACADEMY_HREF = '/register?onb=v2&path=academy';
const U21_HREF = '/u21';
const BUSINESS_HREF = '/support';

// 2027 marathon goal per pack.
const PACKS = [['1', '2:27–2:29'], ['2', '2:32–2:34'], ['3', '2:38–2:39'], ['4', '2:48–2:49']] as const;

const TRACKS = [
  { key: 'teams', price: 550, href: ACADEMY_HREF },
  { key: 'online', price: 700, href: ACADEMY_HREF },
  { key: 'u21', price: 350, href: U21_HREF },
  { key: 'business', price: null, href: BUSINESS_HREF },
] as const;

const PILLARS = ['teamValue', 'pro', 'innovation', 'inspiration'] as const;

// Brand names are written the same in both languages; only the field is translated.
const PARTNERS = [
  ['HOKA', 'partnerShoes'], ['Podium', 'partnerNutrition'],
  ['Physyou TLV', 'partnerPhysio'], ['LIFT', 'partnerGym'],
] as const;

const WRAP = 'mx-auto w-full max-w-5xl px-5 sm:px-8';
const SECTION = `${WRAP} scroll-mt-14 py-12 sm:py-16`;
const H2 = 'text-[34px] font-normal leading-[1.1] sm:text-5xl';
const H3 = 'text-lg font-bold leading-snug';
const BTN = 'flex min-h-[52px] w-full items-center justify-center rounded-pill px-7 text-base font-bold transition active:scale-[0.98]';
const CTA = `${BTN} bg-brand-600 text-white active:bg-brand-700 sm:max-w-xs`;
const PHOTO = 'w-full object-cover';

/** The deck's bullet: a four-point star cut out of a blue square. */
function Star() {
  return (
    <svg viewBox="0 0 24 24" className="h-7 w-7 shrink-0 bg-brand-600 text-page" aria-hidden="true">
      <path fill="currentColor" d="M12 4c1 4.6 2.4 7 8 8-5.6 1-7 3.4-8 8-1-4.6-2.4-7-8-8 5.6-1 7-3.4 8-8Z" />
    </svg>
  );
}

function Stars({ keys }: { keys: readonly string[] }) {
  const t = useTranslations('landing');
  return (
    <ul className="grid gap-4 sm:grid-cols-2">
      {keys.map((k) => (
        <li key={k} className="flex items-start gap-3">
          <Star />
          <span>{t(k)}</span>
        </li>
      ))}
    </ul>
  );
}

export function LandingSections() {
  const t = useTranslations('landing');
  return (
    <>
      <div className={`${WRAP} py-12 sm:py-16`}>
        <h2 className={H2}>{t('aboutTitle')}</h2>
        <p className="mt-3 max-w-2xl text-lg">{t('aboutFounded')}</p>
        <p className="mt-2 max-w-2xl text-lg font-bold">{t('aboutToday')}</p>
      </div>

      <section id="pro" className="scroll-mt-14">
        <img src="/images/landing/team-legs.jpg" alt="" loading="lazy" decoding="async" className={`${PHOTO} h-36 sm:h-64`} />
        <div className={`${WRAP} py-12 sm:py-16`}>
          <h2 className={H2}>{t('seniorTitle')}</h2>

          <h3 className={`${H3} mt-10`}>{t('packsTitle')}</h3>
          <p className="mt-1">{t('packsLead')}</p>
          <ul className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-6">
            {PACKS.map(([n, time]) => (
              <li key={n} className="flex aspect-square flex-col items-center justify-center rounded-full bg-brand-600 text-white">
                <span className="text-lg font-bold">{t('pack', { n })}</span>
                <bdi dir="ltr" className="text-xl tabular-nums">{time}</bdi>
              </li>
            ))}
          </ul>
          <p className="mt-5 border-t border-ink-900 pt-4">{t('packsGoal')}</p>

          <h3 className={`${H3} mb-5 mt-10`}>{t('meanTitle')}</h3>
          <Stars keys={['mean1', 'mean2', 'mean3', 'mean4', 'mean5', 'mean6']} />

          <details className="group mt-8 border-y border-ink-900">
            <summary className="flex min-h-[52px] cursor-pointer list-none items-center justify-between gap-3 font-bold [&::-webkit-details-marker]:hidden">
              {t('expectTitle')}
              <span className="text-2xl font-light text-brand-600 transition-transform group-open:rotate-45 motion-reduce:transition-none" aria-hidden="true">+</span>
            </summary>
            <div className="pb-5 pt-2">
              <Stars keys={['expect1', 'expect2', 'expect3', 'expect4', 'expect5']} />
            </div>
          </details>

          <p className="mt-8"><span className="font-bold">{t('headCoach')}: {t('coachName')}.</span> {t('seniorCoach')}</p>
          <a href={CLUB_HREF} className={`${CTA} mt-5`}>{t('detailsAndSignup')}</a>
        </div>
      </section>

      <section className="bg-card">
        <div className={`${WRAP} grid gap-8 py-12 sm:py-16 lg:grid-cols-2 lg:items-center`}>
          <figure>
            <span className="block h-12 text-8xl font-black leading-none text-brand-600" aria-hidden="true">”</span>
            <h2 className="text-2xl font-bold leading-snug">{t('quoteTitle')}</h2>
            <p className="mt-3">{t('quoteText')}</p>
            <dl className="mt-6 grid grid-cols-3 gap-3 border-y border-ink-900 py-4">
              {([['41', 'statFinishers'], ['37', 'statSub3'], ['2:46:47', 'statAvg']] as const).map(([value, label]) => (
                <div key={label} className="flex flex-col-reverse justify-end">
                  <dt className="text-13 text-ink-500">{t(label)}</dt>
                  <dd dir="ltr" className="text-start text-2xl font-bold tabular-nums text-brand-600 sm:text-3xl rtl:text-right">{value}</dd>
                </div>
              ))}
            </dl>
            <figcaption className="mt-3 text-13 text-ink-500">{t('quoteSource')}</figcaption>
          </figure>
          <img src="/images/landing/valencia.jpg" alt="" loading="lazy" decoding="async" className="mx-auto max-h-[420px] w-full object-cover" />
        </div>
      </section>

      <section id="academy" className={SECTION}>
        <h2 dir="ltr" className="text-[15vw] font-light uppercase leading-[0.95] text-brand-600 sm:text-8xl rtl:text-right">
          Madregot<br />Academy
        </h2>
        <ul className="mt-6 text-lg font-bold">
          {(['academyTag1', 'academyTag2', 'academyTag3'] as const).map((k) => <li key={k}>{t(k)}</li>)}
        </ul>
        <span className="mt-4 block h-1 w-14 bg-brand-600" aria-hidden="true" />
        <p className="mt-4 max-w-2xl">{t('academyLead')}</p>

        <ul className="mt-8 grid gap-5 sm:grid-cols-2">
          {PILLARS.map((k) => (
            <li key={k} className="flex items-start gap-3">
              <Star />
              <span><b className="block">{t(`${k}Title`)}</b>{t(`${k}Text`)}</span>
            </li>
          ))}
        </ul>

        <h3 id="tracks" className={`${H2} mb-6 mt-14 scroll-mt-16`}>{t('tracksTitle')}</h3>
        <div className="grid gap-4 lg:grid-cols-2">
          {TRACKS.map(({ key, price, href }) => (
            <article key={key} className="flex flex-col overflow-hidden rounded-card bg-brand-600/20">
              <header className="rounded-card bg-brand-600/30 p-5">
                <h4 className="text-2xl font-normal uppercase leading-tight"><bdi>{t(`${key}Name`)}</bdi></h4>
                <p className="font-bold">{t(`${key}Tag`)}</p>
              </header>
              <div className="flex flex-1 flex-col p-5">
                <p><b>{t('who')}</b> {t(`${key}Who`)}</p>
                <ul className="my-4 divide-y divide-ink-900/20 border-y border-ink-900/20">
                  {[1, 2, 3].map((i) => <li key={i} className="py-2">{t(`${key}${i}`)}</li>)}
                </ul>
                <div className="mt-auto">
                  {price && <p className="mb-3 text-xl font-bold">{t('perMonth', { price })}</p>}
                  <a href={href} className={`${BTN} bg-brand-600 text-white active:bg-brand-700`}>
                    {t(price ? 'detailsAndSignup' : 'contactUs')}
                  </a>
                </div>
              </div>
            </article>
          ))}
        </div>

        <img src="/images/landing/packs-city.jpg" alt="" loading="lazy" decoding="async" className={`${PHOTO} mt-10 h-72 sm:h-96`} />

        <h3 className={`${H3} mb-3 mt-10`}>{t('weekTitle')}</h3>
        <dl className="divide-y divide-ink-900 border-y border-ink-900">
          {([['dayTue', 'dayGroup'], ['dayFri', 'dayGroup'], ['daySat', 'daySatText']] as const).map(([day, text]) => (
            <div key={day} className="flex gap-4 py-3">
              <dt className="w-10 shrink-0 text-xl font-bold text-brand-600">{t(day)}</dt>
              <dd>{t(text)}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section id="app" className={SECTION}>
        <h2 className={H2}>{t('togetherTitle')}</h2>
        <ul className="mt-8 grid gap-8 sm:grid-cols-3">
          {(['app', 'perks', 'events'] as const).map((k) => (
            <li key={k}>
              <svg viewBox="0 0 24 24" className="mb-3 h-12 w-12 text-brand-600" aria-hidden="true">
                <path d="M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7" stroke="currentColor" strokeWidth="2.5" fill="none" />
              </svg>
              <h3 className={H3}>{t(`${k}Title`)}</h3>
              <p className="mt-1">{t(`${k}Text`)}</p>
            </li>
          ))}
        </ul>
      </section>

      <section id="partners" className={SECTION}>
        <h2 className={`${H3} mb-3`}>{t('partnersTitle')}</h2>
        <ul className="grid grid-cols-2 gap-px bg-ink-900/20 sm:grid-cols-4">
          {PARTNERS.map(([name, field]) => (
            <li key={name} className="bg-page py-4 text-center">
              <bdi className="block text-xl font-bold">{name}</bdi>
              <span className="text-13 text-ink-500">{t(field)}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
