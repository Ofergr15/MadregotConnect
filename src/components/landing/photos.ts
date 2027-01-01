/**
 * Every photo on the landing page, by the place it fills. `at` is the crop's object-position.
 * They are Nofar Shayman's, used with the photographer's permission; the page's footer credits them.
 */
export type Photo = { src: string; at?: string };

const at = (file: string, position?: string): Photo => ({ src: `/images/landing/${file}.jpg`, at: position });

export const PHOTOS = {
  hero: at('everyone', '18% 50%'),
  excellence: at('pack-line', '50% 60%'),
  team: at('backs', '50% 30%'),
  professional: at('start-line', '50% 60%'),
  innovation: at('bw-stride', '40% 50%'),
  inspiration: at('solo', '68% 50%'),
  tracks: at('pack-front', '50% 72%'),
  about: at('sprint', '50% 60%'),
  vision: at('pack-wide', '50% 70%'),
  packs: at('pack-sun', '50% 82%'),
  coach: at('from-behind', '50% 62%'),
} satisfies Record<string, Photo>;

export type PhotoName = keyof typeof PHOTOS;
