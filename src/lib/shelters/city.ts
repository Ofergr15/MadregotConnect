// The public shelters of Tel Aviv-Yafo, out of the city's open GIS layer (592, "מקלטים"). Reuse is allowed with credit
// and without any warranty (opendatasource.tel-aviv.gov.il, FAQ).
//
// This list sends people somewhere during an attack, so it errs on the side of leaving a place out: a car park with
// closing hours, a door somebody has to unlock and a gate for subscribers are dropped, not ranked lower. The layer's own
// `is_open` is "כן" on every row, those included, so it is necessary and not sufficient. Staff names and phones that sit
// in the layer's free text never leave this file.

export type ShelterOpens = 'auto' | 'always' | 'unknown';

export interface Shelter {
  id: string;
  name: string;
  kind: string;
  address: string;
  lat: number;
  lng: number;
  /** auto = opens by itself in an emergency · always = open 24 hours · unknown = the city does not say. */
  opens: ShelterOpens;
  /** The city's words on how to get in. */
  hint: string;
}

export interface ShelterList {
  /** When the city was asked. */
  at: string;
  source: 'city' | 'saved';
  shelters: Shelter[];
  /** For asking Google Places outside the city, from the phone. Limited by Google to our site's address. */
  googleKey?: string;
}

export const LAYER_URL =
  'https://gisn.tel-aviv.gov.il/arcgis/rest/services/IView2/MapServer/592/query?where=1%3D1'
  + '&outFields=UniqueId,t_sug,shem,Full_Address,hearot,pail,is_open,opening_times&returnGeometry=true&outSR=4326&geometryPrecision=6&f=json';

/** The layer was seen with no rows at all for minutes (2.1.2027, 01:45). Fewer than this is a broken answer. */
export const MIN_SHELTERS = 150;

type Attributes = Record<string, string | number | null | undefined>;
interface Feature { attributes?: Attributes; geometry?: { x?: number; y?: number } | null }

const text = (v: unknown) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();

/** Inside a school, a kindergarten, a welfare or a community building. The city added some 200 of these on the night of 2.1.2027 with no word on
 *  when they open, and a gate or a door can be locked. They come in by themselves once the city writes an opening. */
const INSIDE = /בית ספר|גני ילדים|מיגון רווחה|מיגון קהילה/;

/** null = it may be shut when somebody arrives. */
export function opensOf(opening: string, kind: string, note: string): ShelterOpens | null {
  if (/אינה להולכי רגל|השער סגור|בדר"כ סגור|ו?שבת המקום סגור|למנויים בלבד/.test(note)) return null;
  if (!opening && INSIDE.test(kind)) return null;
  // A מיגונית is a concrete box with no door.
  if (!opening) return kind === 'מיגונית' ? 'always' : 'unknown';
  if (/ידני|סגור|מנויים|לתושבים|אין כניסה/.test(opening)) return null;
  if (/אוטומטית|אזעק/.test(opening)) return 'auto';
  if (/^(פתוח )?(כל השבוע )?24( |\/|$)/.test(opening)) return 'always';
  return null;
}

const six = (n: number) => Math.round(n * 1e6) / 1e6;
const PHONE = /0\d{1,2}[-\s]?\d{3}[-\s]?\d{4}/;

export function parseLayer(body: unknown): Shelter[] {
  const features = (body as { features?: Feature[] } | null)?.features;
  if (!Array.isArray(features)) return [];
  const out: Shelter[] = [];
  for (const f of features) {
    const a = f?.attributes ?? {};
    const lat = Number(f?.geometry?.y), lng = Number(f?.geometry?.x);
    // Out of the city's box = another projection, or a point nobody placed.
    if (!(lat > 32.0 && lat < 32.16 && lng > 34.72 && lng < 34.87)) continue;
    if (text(a.pail) !== 'כשיר לשימוש' || text(a.is_open) !== 'כן') continue;
    const kind = text(a.t_sug), note = text(a.hearot), address = text(a.Full_Address), name = text(a.shem);
    const opens = opensOf(text(a.opening_times), kind, note);
    if (!opens) continue;
    const plain = kind && kind !== 'אחר' ? kind : 'מרחב מוגן';
    out.push({
      id: text(a.UniqueId) || `${lat},${lng}`,
      name: !name ? plain : /^\d+[א-ת]?$/.test(name) ? `מקלט ${name}` : name,
      kind: plain,
      address,
      lat: six(lat), lng: six(lng), opens,
      // Only the numbered shelters' notes say how to get in; the rest hold the inspectors' own remarks and contacts.
      hint: opens !== 'auto' || note === name || PHONE.test(note) ? '' : note.slice(0, 300),
    });
  }
  return out;
}
