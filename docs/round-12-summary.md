# Round 12 summary (30.11.2026)

Second computer writes code; the main computer merges, builds iOS, shoots and uploads. Nothing here was merged by the second computer. Native code lives only in the private repo **native-private** (Ofergr15/MadregotConnect-native); this public repo has no `ios/` changes from this round.

## Server / web PRs (public repo, open, never merged here)

| PR | Task | What |
|---|---|---|
| #412 | 336 | Race poller checked against Valencia 2025 public results: bib matching (no stranger rows), decimal labels, HTML answers. `docs/race-poller-check.md` (also holds the live-tracker research: no public endpoint, tracking is app-only, vendor MeetMijnTijd). |
| #427 | Valencia results | Official results job in `cron/tick`, flag `race_official_results` (default OFF). Window = `race_live_config.race_start_at` + 2:45 … + 7:45 (11:00–16:00 Valencia). Chip time written as the manual finish (overrides Garmin/Strava); one staff push per finisher; on 403/429/captcha the round stops and staff are told to enter chip times manually. **Base is #412's branch — merge #412 first.** |
| #410 | 340 | `GET /api/feed/top` — feed top blocks in one call for native; contract test. |
| #411 #413 #414 | 341–349 | Academy stats / trends / journey: ordered, error-checked paging past 1000 rows. |
| #415 | 341–349 | Records: juniors get their own age band (owner question: band edges). |
| #416 #417 | 341–349 | Packs: days-since-run and attendance history paged past 1000 rows. |
| #418 #419 #420 | 341–349 | Malformed store cart / kudos / push-unsubscribe body / impossible program-week date → 400, not 500. |
| #240 #304 #426 | follow-ups | Records podium; parallel CI (`check` ≈1.5 min warm, was ≈10); nightly a11y workflow (schedule + manual only). |

| #421 | 338 | Strava webhook follow-up on #386's branch: constant-time verify_token, strict event check, cross-instance dedupe (migration file `386_strava_webhook_events.sql`, not applied), 60 s per-athlete sync cooldown. **Set `STRAVA_WEBHOOK_SUBSCRIPTION_ID` in prod Vercel before deploying**, or webhook syncs stop. #284 closed in favour of #386. |
| #422–#425 | 339 | Remaining Hebrew copy in `src/lib`: chat UI (10), academy/approval mails (21), notification pushes (34), the rest (28). |
| #409 | 337 | Main red fix (raceLiveSpectator fixture) — merged. |

**337 merge-readiness:** every open PR from the second computer has the newest main merged in; ~40 only conflicted on `docs/night-questions.md` (GitHub ignores `merge=union`, so they go DIRTY again whenever main touches it — merging main in is all they need). SAFE list and CI state: `docs/status/second-computer-2026-11-30.md` (branch `status/second-computer-2026-11-30`). **For the owner to close:** #257 (duplicate of #351), #311 (only one doc file left).

### Race day (6.12)
- Before: set `race_start_at` on the Valencia event; turn `race_official_results` ON on the morning.
- The results site already answered 403 to a server request on 30.11. Availability on the day is uncertain — **manual chip entry stays the main path**; LiveTrack + phone sharing for positions.
- A real live feed needs a partner feed from the organizer (info@valenciaciudaddelrunning.com) or MeetMijnTijd.

## Native branches (native-private) — build order for the main computer (task 380)

None of these were compiled on the second computer (no iOS runtime). Every changed `.swift` file passed `xcrun swiftc -parse` and a brace count. Build each, send back compile errors per branch.

### A. Base `b29-cand`, in this order
1. `r12-325-tinted-fills` — no tinted fills app-wide + lint test
2. `r12-327-pack-chip` — "דבוקה" + one PackChip (contains 325)
3. `r12-326-section-header` — one section header (every list header 13→15 pt)
4. `r12-328-tabbar-inset` — bottom inset under the tab bar
5. `r12-321-weekkm` — one week-km source keyed by activityWeekStart
6. `r12-322-unread` — bell and inbox share one unread count
7. `r12-323-late` — no late banner on rest days
8. `r12-324-rtl` — long shoe names, bidi, chevrons
9. `r12-329-inbox` (overlaps Inbox edits in 325/326/328)
10. `r12-331-run-detail` (overlaps RunDetail V2 in 325/328)
11. `r12-332-profile`
12. `r12-333-club-records`
13. `r12-334-settings`
14. `r12-351-mgmt-v3-polish`
15. `r12-352-access-groups-states`
16. `r12-353-academy-polish`
17. `r12-354-v27-leftovers`
18. `r12-355-chat-mine` — own bubble light green in every chat
19. `r12-356-gallery-viewer` — swipe/zoom/close, paging, no storage URLs
20. `r12-358-image-cache` — one image cache (server variants when #255 lands)
21. `r12-359-offline-cache` — saved week/profile offline with "לא מעודכן"
22. `r12-363-stale-pending-flags`
23. `r12-364-app-store-docs` (docs) and `r12-364b-privacy-manifest`
24. `r12-365-crash-safety`
25. `r12-357-perf` — off-main Keychain, cached formatters, PerfTrace markers
26. `r12-360-a11y` — Dynamic Type XL/AX3, VoiceOver selected state
27. `r12-361-strings` — Hebrew/English parity (last: touches the catalog widely)
28. `r12-335-race-official-first` — official chip data primary, phone secondary (data layer only)
29. Bug branches, independent: `r12-bug-activity-quality-x`, `r12-bug-group-chat-old-dates`, `r12-bug-invite-past-slot`, `r12-bug-profile-hero-average`, `r12-bug-record-improvement-bidi`, `r12-bug-run-similar-days-ago`, `r12-bug-shoe-racing-badge`, `r12-bug-teammate-runs-date`, `r12-bug-week-compare-label`, `r12-bug-week-day-pace`

### B. Base `polish/feed-v27`
1. `r12-330-week` — W1–W5, calm rest day
2. `polish/feed-today` — feed "היום" block (`-todayRest`, `-todayPending`)
3. `polish/valencia-mock` — Valencia live card A/B (`-valB`; `-feedDemo -startTab valencia -valLive before|during|after`)

### Not yet
- 362 (push → screen routing) waits for #399 on main.

### Perf numbers (357)
Not measured yet — needs a DEBUG build of `b29-cand` vs `r12-357-perf`, 5 cold launches each, median of the last 4 (`PERF tab=app feedReady=`, `greetingDone=`, `tab=feed firstContent=`). Fill in here.

### Left for the main computer (files the second computer must not touch)
- Feed offline fallback (3 steps, described in the 359 branch), `FeedView.swift:150/:408` → `.tabBarBottomInset()`.
- Tinted fills: `FeedView:875`, `FeedHighlightBanner:250`, `StaffSessionPhotosCard:74`, `StrengthViews:94`, ~8 in Valencia views.
- XL clipping: `FeedView:570`, `FeedCommentPreview:63`, `StaffSessionPhotosCard:64/68`.
- Force-unwraps: `CommentsModel:113`, `RaceLive:237/252`, `StrengthViews:376`, `RunOverviewTab:155`.
- Image cache not yet on route maps, `ClubPhotoImage`, `ZoomableImage`; the feed's own photo viewer.

## Open owner questions
- Sign in with Apple vs. turning Strava sign-in off (App Store rule).
- Build `/privacy` and `/support` pages for the listing?
- #415: junior age-band edges.
- Academy chat: own messages on the leading side (matches the PWA) — keep?
- Native chats have no reactions — add them?
- Valencia: ask the organizer / MeetMijnTijd for a partner feed?
- #421: is a 60 s webhook sync cooldown right?
