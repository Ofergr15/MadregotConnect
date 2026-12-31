import { PHOTOS, type PhotoName } from './photos';

/** Decorative: the words beside each photo already say what the section is about. */
export function LandingPhoto({ name }: { name: PhotoName }) {
  const { src, at } = PHOTOS[name];
  return <img src={src} alt="" loading="lazy" decoding="async" style={{ objectPosition: at }} />;
}
