/**
 * Every photo on the landing page, by the place it fills. `at` is the crop's object-position.
 * They are Nofar Shayman's, used with the photographer's permission; the page's footer credits them.
 */
export type Photo = { src: string; at?: string };

const at = (file: string, position?: string): Photo => ({ src: `/images/landing/${file}.jpg`, at: position });

export const PHOTOS = {
  hero: at('everyone'),
  heroStart: at('pack-front', '50% 62%'),
  heroEnd: at('pack-sun', '50% 78%'),
  excellence: at('pack-line', '50% 60%'),
  team: at('backs', '50% 30%'),
  professional: at('start-line', '50% 60%'),
  innovation: at('bw-stride', '40% 50%'),
  inspiration: at('solo', '68% 50%'),
  senior: at('pack-wide', '50% 45%'),
  academy: at('from-behind', '50% 40%'),
} satisfies Record<string, Photo>;

export type PhotoName = keyof typeof PHOTOS;
