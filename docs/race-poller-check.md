# Race poller vs a real past race (task 336, 2026-11-30)

What the organizer-feed poller (`source: "feed"`, `fetchFeed` in `src/lib/race-live/server.ts` +
`normalizeFeedBody` / `pointFromLabel` / `parseClock` in `core.ts`) would meet on race day, checked
against the **2025 Valencia Marathon** results the organizer publishes. Read-only: a handful of plain
requests with an honest user agent (`club-race-tracker/1.0`), no UA spoofing, no prod writes, no DB.

## What the organizer really serves

| Request | Answer |
|---|---|
| `GET valenciaciudaddelrunning.com/maraton/clasificaciones-maraton-2025/` | WordPress page; embeds an iframe `resultados.valenciaciudaddelrunning.com/2025/maraton.php` |
| `GET resultados…/2025/maraton-clasificados.php` | HTML shell; the table is filled by DataTables from `POST ../include/dt-server-side.php` (`y=2025, t=m, …`) |
| `POST resultados…/include/dt-server-side.php` (y = 2023, 2024, 2025) | `200 application/json` but `{"recordsTotal":0,"data":[]}` for a plain server request: the JSON list is not usable from a server |
| `POST resultados…/2025/maraton-buscar.php` `txtdorsal=1` | `200 text/html`, one result row (fixture: `src/__tests__/fixtures/valencia-2025-buscar-row.html`, name replaced) |
| `cdn1.valenciaciudaddelrunning.com/…` (theme JS, result PDFs) | `403` from CloudFront to non-browser clients (as in docs/race-live.md) |

The per-runner split card is `POST resultados…/2025/maraton-ficha.php` with `hid=<data-id>&hyear=2025`
(`data-id` comes from the search row). **This check did not fetch it**, so the split labels below are
not confirmed against Valencia. The parser fixes cover the label forms Spanish timing pages use.

## Field mapping (real Valencia 2025 row → our model)

| Valencia column | Example | Ours | Notes |
|---|---|---|---|
| Dorsal | `1` | `FeedRunner.bib` via `normalizeBib` | leading zeros/whitespace ignored |
| Nombre | `SURNAME, NAME` | — | never read; we already know our runners |
| Tiempo oficial | `2:08:58` | — | **gun time**: never used as a finish |
| Tiempo real | `2:08:58` | `finish` split (`elapsedSec`) | **chip time**; JSON aliases now read: `tiempoReal`, `tiempo_real` (plus `chipTime`, `netTime`, `finishTime`, `tiempoNeto`) |
| Promedio real | `3,03` | — | min/km with a comma; we compute pace ourselves |
| Pos. oficial / Pos. Cat. / Categoría | `25` / `24` / `M-SENIOR` | — | not used |
| (card) splits | not fetched | `5k`…`40k`, `half`, `finish` via `pointFromLabel` | see the label list below |

## Gaps (why `source: "feed"` cannot point at Valencia as built)

1. **HTML, not JSON.** The poller GETs a `{bib}` URL template and parses JSON. Valencia's per-bib
   lookup is an HTML form; its JSON list endpoint returns nothing to a server. Now reported as
   `feed not JSON (text/html)` on the first bib (one request, then back-off) instead of
   `feed unreachable for every bib` after hitting every runner.
2. **POST, not GET.** Both the search and the split card are POST forms; the template supports GET only.
3. **Two hops for splits.** The card is keyed by the site's internal id (`data-id`), not the bib.
4. **The CDN refuses servers** (403), and nothing in the terms grants reuse of the timing data.
5. **During the race** this site shows a provisional ranking only; live splits are in the official
   app's LiveTracking, which has no published feed.

Conclusion unchanged: race day runs on **manual chip entry + Garmin LiveTrack + phone sharing**
(docs/race-live.md). Writing an HTML scraper for the organizer is not proposed: it is undocumented,
two POSTs per runner, and not cleared with the organizer.

## Parser bugs fixed (tests: `src/__tests__/raceLivePollerCheck.test.ts`)

1. **A different runner's splits on our runner.** `fetchFeed` took "the only row" as ours whenever a
   lookup returned one row. A search by number that returns another bib (asked `812`, got `8123`)
   put a stranger's times on our runner and pushed them to followers. Now: our bib's row or nothing.
2. **Bibs with leading zeros missed.** The row was matched by a raw compare of the feed's normalised
   bib against the stored bib (`8123` vs `"08123"`), so with more than one row our runner was dropped.
   Both sides are normalised now.
3. **Decimal distances lost the half and the finish.** `"21,097 km"` / `"42,195 km"` were read by
   their last two digits (`97 k`) → no point. Distances are now parsed with a decimal comma or dot and
   matched to the nearest timing point within 0.2 km.
4. **"Intermedio" / "intermedia" read as the half** (the keyword was not a whole word). Fixed; and
   `"Medio maratón"` is now the half.
5. **HTML answers** (gap 1) stop the round with a clear error. JSON served as `text/plain` still parses.
6. Doc comment pointed at `npm run race:probe`, which does not exist; it now points here.

## Not verified
- Valencia's split labels and the card's layout (card not fetched).
- Any live (race-day) response: the 2026 page shows "Ranking Provisional 2026" with an empty table.
- Tel Aviv / other organizers: not checked; different timing companies, different pages.
