'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useAppDownload } from '@/lib/install/app-download';
import { LocaleSwitcher } from '@/components/LocaleSwitcher';
import { LandingSections, Milestones, Values } from './LandingSections';
import { LINKS } from './links';
import { PHOTOS } from './photos';
import { Story } from './Story';
import './landing.css';

const LOGO = '/images/landing/logo.png';
/** The tracks, each straight to its own sign-up. */
const TRACKS = [
  { name: 'seniorName', text: 'seniorCard1', time: '2:27–2:49', href: LINKS.club },
  { name: 'teamsName', text: 'teamsCard', time: '3:00–4:00', href: LINKS.teams },
  { name: 'onlineName', text: 'onlineText', time: '', href: LINKS.online },
  { name: 'u21Name', text: 'u21Text', time: '', href: LINKS.u21 },
] as const;
const PACKS = [['1', '2:27–2:29'], ['2', '2:32–2:34'], ['3', '2:38–2:39'], ['4', '2:48–2:49']] as const;

/** On `/` the sign-in opens over the page (onSignIn); on /new-home it goes to `/?signin=1`. */
export function NewHome({ onSignIn }: { onSignIn?: () => void }) {
  const t = useTranslations('landing');
  const signIn = (e: React.MouseEvent) => {
    if (!onSignIn) return;
    e.preventDefault();
    onSignIn();
  };
  // Once the first screen's button is scrolled away, joining stays in reach: a button in the
  // header on a computer, a bar at the bottom on a phone.
  const button = useRef<HTMLAnchorElement>(null);
  const [past, setPast] = useState(false);
  useEffect(() => {
    if (!button.current || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(([e]) => setPast(!e.isIntersecting && e.boundingClientRect.top < 200), { rootMargin: '-72px 0px 0px' });
    watch.observe(button.current);
    return () => watch.disconnect();
  }, []);
  // The iPhone app, once its download link is open. Android stays with the website.
  const [android, setAndroid] = useState(true);
  useEffect(() => setAndroid(/android/i.test(navigator.userAgent)), []);
  const app = useAppDownload(!android);
  return (
    <div className={past ? 'lp past' : 'lp'}>
      <header>
        <a className="home" href="#top"><img className="logo" src={LOGO} alt={t('madregot')} /></a>
        <nav>
          <LocaleSwitcher />
          <a href={LINKS.signIn} onClick={signIn}>{t('signIn')}</a>
          <a className="join" href={LINKS.join}>{t('join')}</a>
        </nav>
      </header>
      <main id="top">
        <Story photos={['hero', 'about', 'vision']}>
          <section className="hero">
            <img className="team" src={PHOTOS.hero.src} alt={t('heroAlt')} width={1280} height={853} fetchPriority="high" />
            <div className="say">
              <h1><span>Train like </span><span>professionals.</span><br /><span>Live real life.</span></h1>
              <div className="go">
                <p className="who">{t('heroLine')}</p>
                <a className="btn" ref={button} href={LINKS.join}>{t('join')}</a>
                {app && <p className="app"><a className="link" href={app}>{t('getApp')}</a> <span>{t('getAppWho')}</span></p>}
              </div>
            </div>
          </section>
          <section className="wide">
            <h2>{t('aboutTitle')}</h2>
            <Milestones />
          </section>
          <section className="wide">
            <h2>{t('visionTitle')}</h2>
            <p className="big">{t('visionLead')}</p>
            <p className="lead">{t('visionText')}</p>
          </section>
        </Story>
        <Values />
        <Story photos={['tracks', 'packs', 'coach']}>
          <section className="activity">
            <h2>{t('activityTitle')}</h2>
            <ul className="tracks">
              {TRACKS.map(({ name, text, time, href }) => (
                <li key={name}>
                  <a href={href}>
                    <b><bdi>{t(name)}</bdi></b>
                    <small>{t(text)}</small>
                    {time && <bdi className="time" dir="ltr">{time}</bdi>}
                    <ChevronLeft aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          </section>
          <section className="wide">
            <h2>{t('seniorName')}</h2>
            <ul className="packs">
              {PACKS.map(([n, time]) => <li key={n}><span>{t('pack', { n })}</span><bdi dir="ltr">{time}</bdi></li>)}
            </ul>
            <p className="lead">{t('seniorPlan')}</p>
          </section>
          <section className="wide">
            <h2>{t('academyName')}</h2>
            <p className="big">{t('headCoach')}: {t('coachName')}</p>
            <p className="lead">{t('academyCoach')}</p>
            <p className="lead">{t('academyLead')}</p>
          </section>
        </Story>
        <LandingSections />
      </main>
      <div className="bar"><a className="btn" href={LINKS.join}>{t('join')}</a></div>
      <footer>
        <img src={LOGO} alt="" />
        <span>{t('photosBy')} <a href="https://www.nofar-shayman.com/" target="_blank" rel="noopener noreferrer"><bdi>Nofar Shayman</bdi></a></span>
      </footer>
    </div>
  );
}
