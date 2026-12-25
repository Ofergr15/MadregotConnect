import { Pixelify_Sans } from 'next/font/google';

/** The game's menus: a modern pixel face for Latin text. Hebrew falls back to the app's own font. */
export const pixelFont = Pixelify_Sans({ subsets: ['latin'], weight: ['400', '600', '700'], display: 'swap' });
