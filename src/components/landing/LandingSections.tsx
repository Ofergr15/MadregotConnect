'use client';

import { useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { FlipCard } from './FlipCard';
import { LandingPhoto } from './LandingPhoto';
import { LINKS } from './links';

const VALUES = ['excellence', 'team', 'professional', 'innovation', 'inspiration'] as const;
const PACKS = [['1', '2:27–2:29'], ['2', '2:32–2:34'], ['3', '2:38–2:39'], ['4', '2:48–2:49']] as const;
const TRACKS = [
  { id: 'senior', items: ['seniorCard1', 'seniorCard2', 'seniorCard3'] },
  { id: 'academy', items: ['seniorCard3', 'teamsName', 'onlineName', 'u21Name'] },
  { id: 'business', items: ['businessCard1', 'businessCard2', 'businessCard3'] },
] as const;
const WAYS = ['teams', 'online', 'u21'] as const;
// Brand names are written the same in both languages; only the field is translated.
const PARTNERS = [
  ['HOKA', 'partnerShoes'], ['Podium', 'partnerNutrition'],
  ['Physyou TLV', 'partnerPhysio'], ['LIFT', 'partnerGym'],
] as const;

function Coach({ text }: { text: string }) {
  const t = useTranslations('landing');
  return (
    <div className="coach"><span>{t('headCoach')}</span><b>{t('coachName')}</b><p>{text}</p></div>
  );
}

export function LandingSections() {
  const t = useTranslations('landing');
  const [turned, setTurned] = useState<string | null>(null);
  const turn = (id: string) => ({
    open: turned === id,
    onOpenChange: (open: boolean) => setTurned((now) => (open ? id : now === id ? null : now)),
  });
  return (
    <>
      <section className="about">
        <div className="tx">
          <h2>{t('aboutTitle')}</h2>
          <p className="lead">{t('aboutFounded')}</p>
          <p className="lead">{t('aboutToday')}</p>
        </div>
        <div className="ph"><LandingPhoto name="about" /></div>
      </section>

      <section className="vision">
        <div className="ph"><LandingPhoto name="vision" /></div>
        <div className="tx">
          <h2>{t('visionTitle')}</h2>
          <div><p className="big">{t('visionLead')}</p><p className="lead">{t('visionText')}</p></div>
        </div>
      </section>

      <section>
        <div className="head"><h2>{t('valuesTitle')}</h2><span>{t('valuesHint')}</span></div>
        <div className="wall">
          {VALUES.map((v) => (
            <FlipCard key={v} photo={v} title={t(`${v}Title`)} {...turn(v)}>
              <p>{t(`${v}Text`)}</p>
              <img className="stamp" src="/images/landing/logo.png" alt="" loading="lazy" />
            </FlipCard>
          ))}
        </div>
      </section>

      <section id="activity">
        <div className="head"><h2>{t('activityTitle')}</h2></div>
        <div className="trio">
          {TRACKS.map(({ id, items }) => (
            <FlipCard key={id} photo={`${id}Card`} title={t(`${id}Name`)} subtitle={t(`${id}Tag`)} {...turn(id)}>
              <ul>{items.map((k) => <li key={k}>{t(k)}</li>)}</ul>
              <a className="btn" href={`#${id}`}>{t('details')}</a>
            </FlipCard>
          ))}
        </div>
      </section>

      <section id="senior" className="split">
        <div className="ph"><LandingPhoto name="senior" /></div>
        <div className="tx">
          <h2>{t('seniorName')}</h2>
          <p className="lead">{t('seniorLead')}</p>
          <ul className="packs">
            {PACKS.map(([n, time]) => <li key={n}><span>{t('pack', { n })}</span><bdi dir="ltr">{time}</bdi></li>)}
          </ul>
          <div className="proof">
            {(['proofSub3', 'proofValencia'] as const).map((k) => <div key={k}><b>{t(`${k}Title`)}</b><p>{t(`${k}Text`)}</p></div>)}
          </div>
          <Coach text={t('seniorCoach')} />
          <ul className="rows"><li>{t('seniorPlan')}</li><li>{t('seniorSupport')}</li></ul>
          <a className="btn" href={LINKS.club}>{t('detailsAndSignup')}</a>
        </div>
      </section>

      <section id="academy" className="split rev">
        <div className="ph"><LandingPhoto name="academy" /></div>
        <div className="tx">
          <h2>{t('academyName')}</h2>
          <Coach text={t('academyCoach')} />
          <p className="lead">{t('academyLead')}</p>
          <div>
            {WAYS.map((k) => (
              <a key={k} className="way" href={LINKS[k]}>
                <h3><bdi>{t(`${k}Name`)}</bdi></h3>
                <p>{t(`${k}Text`)}</p>
                <span className="link">{t('detailsAndSignup')}</span>
                <ChevronLeft aria-hidden="true" />
              </a>
            ))}
          </div>
          <div><h3>{t('academySupport')}</h3><p className="under">{t('partnersTitle')}</p></div>
          <ul className="partners">
            {PARTNERS.map(([name, field]) => <li key={name}><b><bdi>{name}</bdi></b><small>{t(field)}</small></li>)}
          </ul>
        </div>
      </section>

      <section id="business" className="split">
        <div className="ph"><LandingPhoto name="business" /></div>
        <div className="tx">
          <h2><bdi>{t('businessName')}</bdi></h2>
          <p className="lead">{t('businessLead')}</p>
          <ul className="rows">{(['businessRow1', 'businessRow2', 'businessRow3'] as const).map((k) => <li key={k}>{t(k)}</li>)}</ul>
          <a className="btn" href={LINKS.business}>{t('contactUs')}</a>
        </div>
      </section>
    </>
  );
}
