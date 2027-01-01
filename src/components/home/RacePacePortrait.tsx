'use client';

// The runner on the home card. Its own module so the game engine is downloaded only when the card shows:
// RacePaceCard loads it with next/dynamic, and nothing on the home screen may import the engine directly.

import { renderPortrait } from '@/lib/games/race-pace/engine';

export default function RacePacePortrait({ className }: { className?: string }) {
  return <canvas ref={(el) => { if (el) renderPortrait(el, 'runner'); }} aria-hidden="true" className={className} />;
}
