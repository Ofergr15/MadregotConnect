'use client';

import { ChevronLeft } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { LocaleSwitcher } from '@/components/LocaleSwitcher';
import { LandingPhoto } from './LandingPhoto';
import { LandingSections } from './LandingSections';
import { LINKS } from './links';
import { PHOTOS } from './photos';
import './landing.css';

const LOGO = '/images/landing/logo.png';
/** The tracks, each straight to its own sign-up. */
const TRACKS = [
  { name: 'seniorName', text: 'seniorCard1', href: LINKS.club },
  { name: 'teamsName', text: 'teamsCard', href: LINKS.teams },
  { name: 'onlineName', text: 'onlineText', href: LINKS.online },
  { name: 'u21Name', text: 'u21Text', href: LINKS.u21 },
] as const;

/** On `/` the sign-in opens over the page (onSignIn); on /new-home it goes to `/?signin=1`. */
export function NewHome({ onSignIn }: { onSignIn?: () => void }) {
  const t = useTranslations('landing');
  const signIn = (e: React.MouseEvent) => {
    if (!onSignIn) return;
    e.preventDefault();
    onSignIn();
  };
  return (
    <div className="lp">
      <header>
        <a className="home" href="#top"><img className="logo" src={LOGO} alt={t('madregot')} /></a>
        <nav>
          <LocaleSwitcher />
          <a href={LINKS.signIn} onClick={signIn}>{t('signIn')}</a>
        </nav>
      </header>
      <main id="top">
        <section className="hero">
          <div className="band-ph">
            <LandingPhoto name="heroStart" />
            <img src={PHOTOS.hero.src} alt={t('heroAlt')} width={1280} height={853} fetchPriority="high" />
            <LandingPhoto name="heroEnd" />
          </div>
          <div className="say">
            <h1>Train like <br className="narrow" />professionals.<br />Live real life.</h1>
            <div className="go">
              <p className="who">{t('aboutToday')}</p>
              <a className="btn" href={LINKS.join}>{t('join')}</a>
            </div>
          </div>
        </section>
        <section>
          <h2>{t('activityTitle')}</h2>
          <ul className="tracks">
            {TRACKS.map(({ name, text, href }) => (
              <li key={name}>
                <a href={href}>
                  <span><b><bdi>{t(name)}</bdi></b><small>{t(text)}</small></span>
                  <ChevronLeft aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        </section>
        <LandingSections />
        <section className="end">
          <h2>{t('readyToRun')}</h2>
          <a className="btn" href={LINKS.join}>{t('join')}</a>
          <a className="link" href={LINKS.signIn} onClick={signIn}>{t('alreadyMember')}</a>
        </section>
      </main>
      <footer>
        <img src={LOGO} alt="" />
        <span>{t('photosBy')} <a href="https://www.nofar-shayman.com/" target="_blank" rel="noopener noreferrer"><bdi>Nofar Shayman</bdi></a></span>
      </footer>
    </div>
  );
}
