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

## Official live tracker: is there a public endpoint? (task r12, 2026-11-30)

**No.** Live splits for Maratón Valencia exist only inside the official app, and its backend is not a
published or browser-visible API. No poller was written; race day stays on manual staff entry
(+ Garmin LiveTrack / phone sharing, docs/race-live.md).

Method: about 15 plain requests over a few minutes, honest user agent
`MadregotConnect-race-research/1.0 (+https://www.madregot.app; read-only check)`, no header spoofing,
no retries after a refusal, the app not decompiled or intercepted. The Playwright browser on this
machine refused the organizer domain locally (`net::ERR_BLOCKED_BY_CLIENT`, a client-side policy,
not the site), so the public HTML was read with curl instead.

| Request | Answer | What it shows |
|---|---|---|
| `GET www.valenciaciudaddelrunning.com/maraton/` | `301` → `/maraton/maraton/`, `200` HTML | No tracker link, iframe or tracking script. Only outbound "live" link: the app page. Hosts referenced: cdn1, tickets, club, GTM, Cookiebot, social. |
| `GET …/maraton/descarga-app-maraton-valencia/` | `200` HTML | "**Tracking en vivo**: La APP ofrece la posibilidad de seguir el transcurso de la carrera del corredor que tú elijas". Store links only: `itunes.apple.com/es/app/…/id1048640130`, `play.google.com/…?id=nl.meetmijntijd.valenciamaraton` |
| `GET itunes.apple.com/lookup?id=1048640130&country=es` (public store metadata) | `200` JSON | Seller: Sociedad Deportiva Correcaminos de Valencia; **bundleId `nl.meetmijntijd.valenciamaraton`** (built by the Dutch vendor MeetMijnTijd); v8.0.13, released 2026-11-26 |
| `GET …/wp-json/wp/v2/search?search=tracking` and `=seguimiento` (the site's public WP search) | `200` JSON | No tracker page. Hits: TV/radio articles (2016 "Sigue el Maratón Valencia en directo" = streaming/TV/radio only) and "Dónde ver en directo el Maratón Valencia" |
| `GET …/donde-ver-directo-maraton-valencia/` (modified 2026-06-12) | `200` HTML | "**Tracking atletas en directo** … podrás seguir en directo el minuto a minuto de los atletas con el tracking en vivo de **nuestra app. iOS Android**". The official answer is app-only; no web tracker. |
| `GET resultados.valenciaciudaddelrunning.com/2025/maraton.php` | **`403` Forbidden** (Apache) | The results host now refuses this client. Not retried. |
| `GET resultados.valenciaciudaddelrunning.com/` | **`403` Forbidden** (Apache) | Same. Not retried. So the 2025 split card (`maraton-ficha.php`) is still not fetched and last year's data could not be re-read. |
| `GET meetmijntijd.nl/` (vendor) | TLS fails: cert `no-matching-host-in-cert.teams.cloudflare.com` | Blocked by this network's own Cloudflare Gateway (corporate egress), not by the vendor. Not worked around. |
| `GET sportunity.com/` | `200` HTML | **Sportunity is unrelated**: a Swiss company that books connected sport venues (padel, volleyball halls). It is not the Valencia app's backend. The app is MeetMijnTijd's. |

What this means:

1. **No web tracker exists on the organizer's site**, so there is no request "their own web page makes"
   for bib → live splits. The organizer itself sends people to the app.
2. **The app's backend (MeetMijnTijd) is undocumented and app-only.** Its endpoints can only be found
   by decompiling or intercepting the app, which this task rules out. Even if found, using them is not
   cleared with the organizer or the vendor.
3. **The results host now answers `403` to a server request** with an identifying user agent. #412 got
   `200` on `maraton-clasificados.php` / `maraton-buscar.php` with `club-race-tracker/1.0` earlier the
   same day; whether the block keys on the user agent, the IP or a new rule is unknown and was not
   probed. Either way it is not a source a server can rely on, and post-race results are not live splits.
4. **Sportunity (the name in the request) is not involved.** The bundle id names MeetMijnTijd.

**Behind a flag: nothing.** No poller code was added. The existing `source: "feed"` poller stays as is
(it already stops on an HTML answer, see gap 1). Manual staff entry remains the race-day path.

Open, if the club wants automated Valencia splits: ask the organizer (`info@valenciaciudaddelrunning.com`,
from the site's schema.org data) or MeetMijnTijd for a partner feed for ~25 bibs. Only with written
permission and a documented endpoint should a poller be written; the poller requirements (our bibs
only, ≤1 req/min/bib, backoff, identifying UA, cache, flag default OFF) are listed in the request that
started this section.

## Official results job (round 12, post-finish chip times)

`src/lib/race-live/official-results.ts` (pure) + `official-results-server.ts`, run from the 5-minute
cron tick (`cron_paused` stops it with the tick). **Flag `race_official_results`, club scope, default OFF.**

- **Window:** `race_live_config.race_start_at` + 2:45 → + 7:45 (08:15 gun → 11:00–16:00 Valencia). No
  start time set → the job idles. No new migration; round state (backoff, last asked per bib) is the
  `app_settings` row `race_official_results_state`.
- **Requests:** only the Valencia marathon event (name/location + `race_class = marathon`); only our
  runners with a bib, not opted out, without an official time yet. One form POST per bib
  (`…/{year}/maraton-buscar.php`, `txtdorsal=<bib>`, the page's own search), sequential, 400 ms apart,
  ≤ 15 s per round, UA `Madregot running club results check; contact via the club site`.
- **Match:** normalised bib equals ours, exactly one such row, our surname in the row's name, category
  sex consistent. Anything else (`no-row`, `ambiguous`, `name-mismatch`, `name-unknown`,
  `category-mismatch`, `not-final`) is skipped and logged, nothing written.
- **Write:** `race_splits` finish at the staff-entry rank (`manual`), so `reconcile()` in results.ts
  ranks it above Garmin/Strava; the finisher card follows. One staff push per runner (`notifyStaff`,
  kind `race_official_result`, routable in Control Room); members get nothing from this job.
- **Refusals:** 403 / 429 / captcha stop the round after that request, are recorded, appear on the
  staff status screen ("results site refused, use manual chip entry"), and the staff get one push per
  event. Never retried around; failed rounds back off 10 → 20 → 40 → 60 min.
- **Availability is uncertain:** the results host answered 403 to a server request on 2026-11-30 (above).
  Manual chip entry stays the race-day path; this job only saves typing when the site answers.
- Offline dry run: `npx tsx ./scripts/race-official-dry-run.mts --file <recorded.html> --runner "bib|name|gender"`.
