import { headingTo, metres, SIREN_REACH_M, STREET_FACTOR, type Near, type Spot } from './nearest';

/**
 * Shelters where we have no list (everywhere but Tel Aviv-Yafo), from Google Places.
 *
 * The PHONE asks Google, and only once somebody opened the button outside the city: our server never learns where they are. Nothing of the
 * answer is kept: Google forbids storing it, so it lives in the page's memory and is gone with it.
 */
export interface GooglePlace extends Spot { id: string; name: string; address: string }

const URL = 'https://places.googleapis.com/v1/places:searchText';
const FIELDS = 'places.id,places.displayName,places.formattedAddress,places.location,places.businessStatus';
/** Half the side of the square that is searched. Google orders by its own idea of relevance and gives 20 at most, so the small one goes first. */
const REACH_M = [500, 2000];
/** Farther than this from where it was asked, the answer may miss the nearest one. */
export const ASK_AGAIN_M = 150;
const WAIT_MS = 6000;

const SHELTER = /מקלט|מיגונית|מרחב מוגן|shelter|mi[gk]lat|migunit/i;
/** A home for animals or for people in need is also called so. */
const OTHER = /חיות|כלב|חתול|בעלי חיים|נשים|נוער|animal|dog|cat\b|pet\b|women|homeless/i;

export function readPlaces(answer: unknown): GooglePlace[] {
  const places = (answer as { places?: unknown })?.places;
  if (!Array.isArray(places)) return [];
  return places.flatMap((p) => {
    const name = p?.displayName?.text, lat = p?.location?.latitude, lng = p?.location?.longitude;
    if (typeof name !== 'string' || typeof lat !== 'number' || typeof lng !== 'number') return [];
    if (!SHELTER.test(name) || OTHER.test(name) || (p.businessStatus && p.businessStatus !== 'OPERATIONAL')) return [];
    return [{ id: String(p.id ?? `${lat},${lng}`), name, address: typeof p.formattedAddress === 'string' ? p.formattedAddress : '', lat, lng }];
  });
}

/** What Google knows around `at`. Empty = it knows none within 2 km. Throws when it does not answer. */
export async function askGoogle(key: string, at: Spot, language: string): Promise<GooglePlace[]> {
  const until = AbortSignal.timeout(WAIT_MS);
  for (const reach of REACH_M) {
    const dLat = reach / 110_900, dLng = reach / 94_000;
    const res = await fetch(URL, {
      method: 'POST', signal: until,
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELDS },
      body: JSON.stringify({
        textQuery: 'מקלט ציבורי', languageCode: language, regionCode: 'IL', pageSize: 20,
        locationRestriction: { rectangle: {
          low: { latitude: at.lat - dLat, longitude: at.lng - dLng }, high: { latitude: at.lat + dLat, longitude: at.lng + dLng },
        } },
      }),
    });
    if (!res.ok) throw new Error(`places ${res.status}`);
    const found = readPlaces(await res.json());
    if (found.length) return found;
  }
  return [];
}

/** The nearest first, by our own measure. Google does not say whether one is open. */
export function nearestPlaces(at: Spot, places: GooglePlace[], count = 3): Near[] {
  return places
    .map((p) => ({ p, way: metres(at, p) * STREET_FACTOR }))
    .sort((a, b) => a.way - b.way)
    .slice(0, count)
    .map(({ p, way }) => ({
      shelter: { ...p, kind: '', opens: 'unknown', hint: '' },
      walkM: Math.max(10, Math.round(way / 10) * 10),
      heading: headingTo(at, p),
      inTime: way <= SIREN_REACH_M,
    }));
}
