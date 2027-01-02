// The copy of the city's shelters that ships with the site, for when the live layer does not answer.
// npx tsx scripts/build-shelters-snapshot.mts [a saved answer of the layer]
import { readFileSync, writeFileSync } from 'node:fs';
import { LAYER_URL, MIN_SHELTERS, parseLayer } from '../src/lib/shelters/city';

const body = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : await (await fetch(LAYER_URL)).json();
const shelters = parseLayer(body);
if (shelters.length < MIN_SHELTERS) throw new Error(`only ${shelters.length} shelters: nothing written`);
const at = process.argv[3] ?? new Date().toISOString();
writeFileSync(new URL('../src/lib/shelters/snapshot.json', import.meta.url), JSON.stringify({ at, shelters }) + '\n');
console.log(shelters.length, 'of', body.features.length);
