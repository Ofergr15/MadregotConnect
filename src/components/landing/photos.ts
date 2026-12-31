/**
 * Every photo on the landing page, by the place it fills. `at` is the crop's object-position.
 * They are Nofar Shayman's, used with the photographer's permission; the page's footer credits them.
 */
export type Photo = { src: string; at?: string };

const at = (file: string, position?: string): Photo => ({ src: `/images/landing/${file}.jpg`, at: position });

export const PHOTOS = {
  hero: at('sprint'),
  heroPhone: at('pack-front'),
  about: at('team-sea'),
  vision: at('bw-five', '50% 30%'),
  excellence: at('pack-line', '50% 60%'),
  team: at('backs', '50% 30%'),
  professional: at('start-line', '50% 60%'),
  innovation: at('bw-stride', '40% 50%'),
  inspiration: at('solo', '68% 50%'),
  seniorCard: at('pack-close', '50% 32%'),
  academyCard: at('pack-from-above', '50% 62%'),
  businessCard: at('yarkon', '42% 50%'),
  senior: at('pack-wide', '50% 70%'),
  academy: at('from-behind', '50% 80%'),
  business: at('lighthouse'),
  end1: at('start-sun'),
  end2: at('pack-sun', '50% 80%'),
  end3: at('pack-from-above'),
} satisfies Record<string, Photo>;

export type PhotoName = keyof typeof PHOTOS;
