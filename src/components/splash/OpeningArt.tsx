import { ROUTE } from './route';

/**
 * The club's opening, as in the app's opening film: the new logo, the map, and the run drawing itself in yellow along it.
 * Shared by the app-open splash and the update's loading screen. `level` (0..1) draws the line up to there; without it the line
 * draws itself once on a timer (.opening-line in globals.css).
 */
export const OPENING_LOGO = '/images/madregot-club-logo.png';
export const OPENING_MAP = '/images/opening-map.webp';
export const PAPER = '#F6F5F1';

export function OpeningArt({ level }: { level?: number }) {
  return (
    // The map is a place: west stays on the left in Hebrew too.
    <div dir="ltr" className="flex flex-col items-center">
      {/* eslint-disable-next-line @next/next/no-img-element -- the first frame: no optimizer round trip, and both are preloaded */}
      <img src={OPENING_LOGO} alt="" width={240} height={63} className="h-auto w-[240px]" />
      <div className="relative -mt-1 aspect-[393/283] w-[min(100vw,393px)] short:-mt-6">
        {/* eslint-disable-next-line @next/next/no-img-element -- as above */}
        <img src={OPENING_MAP} alt="" className="absolute inset-0 h-full w-full" />
        <svg viewBox="0 0 393 283" className="absolute inset-0 h-full w-full" fill="none" aria-hidden="true">
          <path
            d={ROUTE} pathLength={1} stroke="#E3A008" strokeWidth={4.2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1 2"
            className={level === undefined ? 'opening-line' : undefined} style={level === undefined ? undefined : { strokeDashoffset: 1 - level }}
          />
          <circle cx="74.5" cy="209.6" r="5" fill="#F6F5F1" stroke="#1D1E26" strokeWidth="2.4" />
        </svg>
      </div>
    </div>
  );
}
