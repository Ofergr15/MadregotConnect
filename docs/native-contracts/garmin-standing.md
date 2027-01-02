# Garmin: connected, none, missing

What counts as a full connection (the owner, 31.12.2026): **Garmin, unless the person said that they have none.** One rule for the
app's profile circle (`native_profile_setup`) and for the management area: `garminStanding()` in `src/lib/onboarding/native-setup.ts`.

| value | when |
|---|---|
| `connected` | a Garmin account is connected; wins over the answer |
| `none` | not connected, and they answered "אין לי Garmin": not missing, Strava is offered |
| `missing` | anything else, also with Strava connected |

- Write: `POST /api/onboarding/setup { "step": "garmin", "value": "none" }` (also `"strava"`). The caller's own row only. Any other
  value is 400 `bad-step`, and 503 `not-ready` while migration 189 is not applied. Stored in `athletes.setup_progress`; no migration.
- Read, own: `GET /api/auth/me?setup=1` has `setup.without: ("garmin" | "strava")[]`, left out when nothing was said. The checklist's
  steps and counts do not change.
- Read, staff: `GET /api/admin/entry-queue` has `garmin` on each member (the route's own staff gate), and
  `connection: { state: "full" | "partial", missing: ("app" | "garmin" | "notifications" | "photo")[] }` (`connectionOf`).

## Full or partial

Connecting is one process (the owner, 31.12.2026). Full = the app was opened, Garmin is not `missing`, a device takes notifications, and
there is a photo. Strava is offered and never makes anybody partial. `connection` is left out when the devices could not be read.
The app's words: "חיבור מלא", "חיבור חלקי".

Tests: `garminStanding.test.ts`, `entryQueueGarmin.test.ts`.
