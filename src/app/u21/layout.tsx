import type { Metadata } from 'next';

/** No promise of a plan here: what the page offers depends on the switches (page.tsx). */
export const metadata: Metadata = { title: 'U21 · Madregot' };

export default function U21Layout({ children }: { children: React.ReactNode }) {
  return children;
}
