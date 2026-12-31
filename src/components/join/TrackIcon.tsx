import type { Track } from '@/lib/join/signup-flow';

/** One thin line drawing for each track: a podium, people together, a computer, a dog tag. */
export function TrackIcon({ track }: { track: Track }) {
  return (
    <svg aria-hidden="true" width="30" height="30" viewBox="0 0 30 30" fill="none" stroke="#1D1E26" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="block shrink-0">
      {track === 'club' && <path d="M11 25V8h8v17M11 14H3.500v11h23v-8H19" />}
      {track === 'teams' && <><circle cx="15" cy="9.500" r="4" /><path d="M7.500 25v-1.500a7.500 7.500 0 0 1 15 0V25" /><path d="M7.300 14.300a3 3 0 1 1 .7-5.900M22.700 14.300a3 3 0 1 0-.7-5.900M2.500 23v-.8a5 5 0 0 1 3-4.600M27.500 23v-.8a5 5 0 0 0-3-4.600" /></>}
      {track === 'online' && <><rect x="5.500" y="6.500" width="19" height="13.500" rx="2" /><path d="M2.500 24h25" /></>}
      {track === 'u21' && <><rect x="9" y="10" width="12" height="17" rx="5" /><path d="M15 14V9.500a5 5 0 0 1 5-5h1M13 19h4M13 22.500h4" /></>}
    </svg>
  );
}
