'use client';

import { Award, Lightbulb, ShieldCheck, Star, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FlipCard } from './FlipCard';

// /register reads `?onb=v2` (lib/install/v2), the joining journey; `path` preselects the track.
const CLUB_HREF = '/register?onb=v2&path=club';
const ACADEMY_HREF = '/register?onb=v2&path=academy';
const U21_HREF = '/u21';
const BUSINESS_HREF = '/support';

const VALUES = [
  { key: 'excellence', Icon: Award },
  { key: 'team', Icon: Users },
  { key: 'professional', Icon: ShieldCheck },
  { key: 'innovation', Icon: Lightbulb },
  { key: 'inspiration', Icon: Star },
] as const;

const PACKS = [['1', '2:30'], ['2', '2:35'], ['3', '2:40'], ['4', '2:50']] as const;

// Brand names are written the same in both languages; only the field is translated.
const PARTNERS = [
  ['HOKA', 'partnerShoes'], ['SAYSKY', 'partnerApparel'], ['Podium', 'partnerNutrition'],
  ['PhysyoutLV', 'partnerPhysio'], ['LIFT', 'partnerGym'],
] as const;

const SECTION = 'mx-auto w-full max-w-6xl px-4 py-4 sm:px-6 sm:py-7';
const CARD = 'rounded-card bg-card p-6 sm:p-9';
const H2 = 'mb-3 text-3xl font-black leading-tight text-ink-900 sm:text-4xl';
const BTN = 'flex min-h-[52px] w-full items-center justify-center rounded-pill px-7 text-base font-bold transition active:scale-[0.98]';
const CTA = `${BTN} bg-brand-600 text-white active:bg-brand-700 sm:max-w-xs`;

function Coach({ text }: { text: string }) {
  const t = useTranslations('landing');
  return (
    <div className="my-3 rounded-card border-2 border-brand-600 p-4">
      <span className="block text-xs font-bold text-ink-500">{t('headCoach')}</span>
      <span className="block text-xl font-black text-brand-600">{t('coachName')}</span>
      <p className="text-base text-ink-700">{text}</p>
    </div>
  );
}

function Rows({ children }: { children: React.ReactNode }) {
  return <ul className="my-4 divide-y divide-page text-base">{children}</ul>;
}

export function LandingSections() {
  const t = useTranslations('landing');
  const more = t('details');
  return (
    <>
      <section className={SECTION}>
        <div className={CARD}>
          <h2 className={H2}>{t('aboutTitle')}</h2>
          <p className="text-lg text-ink-700">{t('aboutFounded')}</p>
          <p className="text-lg text-ink-700">{t('aboutToday')}</p>
        </div>
      </section>

      <section className={SECTION}>
        <div className={CARD}>
          <h2 className={H2}>{t('visionTitle')}</h2>
          <p className="text-lg text-ink-700">{t('visionLead')}</p>
          <p className="text-lg text-ink-700">{t('visionText')}</p>
        </div>
      </section>

      <section className={SECTION}>
        <h2 className={H2}>{t('valuesTitle')}</h2>
        <div className="grid gap-3 lg:grid-cols-6">
          {VALUES.map(({ key, Icon }, i) => (
            <div key={key} className={`flex items-start gap-4 rounded-card bg-card p-6 lg:col-span-2 lg:flex-col ${i === 3 ? 'lg:col-start-2' : ''}`}>
              <Icon className="h-10 w-10 shrink-0 stroke-[1.75] text-brand-600" aria-hidden="true" />
              <div>
                <h3 className="text-lg font-black">{t(`${key}Title`)}</h3>
                <p className="text-base text-ink-700">{t(`${key}Text`)}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section id="activity" className={`${SECTION} scroll-mt-4`}>
        <h2 className={H2}>{t('activityTitle')}</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <FlipCard
            href="#senior" cta={more} title={t('seniorName')} subtitle={t('seniorTag')} image="/images/team-race.jpg"
            items={[t('seniorCard1'), t('seniorCard2'), t('seniorCard3')]} className="aspect-[3/4]"
          />
          <FlipCard
            href="#academy" cta={more} title={t('academyName')} subtitle={t('academyTag')} image="/images/team-group.jpg"
            items={[t('teamsName'), t('onlineName'), t('u21Name')]} className="aspect-[3/4]"
          />
          <FlipCard
            href="#business" cta={more} title={t('businessName')} subtitle={t('businessTag')} image="/images/hero-running.jpg"
            items={[t('businessCard1'), t('businessCard2'), t('businessCard3')]} className="col-span-2 aspect-[16/10] lg:col-span-1 lg:aspect-[3/4]"
          />
        </div>
      </section>

      <section id="senior" className={`${SECTION} scroll-mt-4`}>
        <div className={CARD}>
          <h2 className={H2}>{t('seniorName')}</h2>
          <p className="text-lg text-ink-700">{t('seniorLead')}</p>
          <Rows>
            {PACKS.map(([n, time]) => (
              <li key={n} className="py-2.5"><b>{t('pack', { n })}</b> <bdi dir="ltr">{time}</bdi></li>
            ))}
            <li className="py-2.5">{t('seniorPlan')}</li>
            <li className="py-2.5">{t('seniorSupport')}</li>
          </Rows>
          <Coach text={t('seniorCoach')} />
          <div className="mb-4 grid gap-2 sm:grid-cols-2">
            {(['proofSub3', 'proofValencia'] as const).map((k) => (
              <div key={k} className="rounded-tile bg-page p-4">
                <span className="block text-3xl font-black text-brand-600">{t(`${k}Title`)}</span>
                <p>{t(`${k}Text`)}</p>
              </div>
            ))}
          </div>
          <a href={CLUB_HREF} className={CTA}>{t('detailsAndSignup')}</a>
        </div>
      </section>

      <section id="academy" className={`${SECTION} scroll-mt-4`}>
        <div className={CARD}>
          <h2 className={H2}>{t('academyName')}</h2>
          <p className="text-lg text-ink-700">{t('academyLead')}</p>
          <div className="my-4 grid gap-3 lg:grid-cols-3">
            {([['teams', ACADEMY_HREF], ['online', ACADEMY_HREF], ['u21', U21_HREF]] as const).map(([k, href]) => (
              <div key={k} className="flex flex-col rounded-card bg-page p-5">
                <h3 className="text-lg font-black text-brand-600"><bdi>{t(`${k}Name`)}</bdi></h3>
                <p className="mb-3 mt-1 text-base">{t(`${k}Text`)}</p>
                <a href={href} className={`${BTN} mt-auto bg-brand-600 text-white active:bg-brand-700`}>{t('detailsAndSignup')}</a>
              </div>
            ))}
          </div>
          <Coach text={t('academyCoach')} />
          <p className="mb-3 text-lg font-black">{t('academySupport')}</p>
          <h3 className="mb-2 font-bold">{t('partnersTitle')}</h3>
          <ul className="flex flex-wrap gap-2">
            {PARTNERS.map(([name, field]) => (
              <li key={name} className="rounded-pill bg-page px-4 py-1.5 text-13"><bdi><b>{name}</b></bdi> {t(field)}</li>
            ))}
          </ul>
        </div>
      </section>

      <section id="business" className={`${SECTION} scroll-mt-4`}>
        <div className="rounded-card bg-brand-600 p-6 text-white sm:p-9">
          <h2 className="mb-3 text-3xl font-black leading-tight sm:text-4xl"><bdi>{t('businessName')}</bdi></h2>
          <p className="text-lg">{t('businessLead')}</p>
          <ul className="my-4 divide-y divide-white/20 text-base">
            {(['businessRow1', 'businessRow2', 'businessRow3'] as const).map((k) => <li key={k} className="py-2.5">{t(k)}</li>)}
          </ul>
          <a href={BUSINESS_HREF} className={`${BTN} bg-card text-ink-900 sm:max-w-xs`}>{t('contactUs')}</a>
        </div>
      </section>
    </>
  );
}
