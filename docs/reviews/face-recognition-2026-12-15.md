# Review: face recognition in run photos (AWS Rekognition)

Date: 2026-12-15. Review only: no code was changed, nothing was run against production, Supabase or AWS, and no member data was read.
Read at `main` 0cdb61a59. The face code is identical on `production` (e88909939, 2026-12-13).

> **This is the public version.** It names each finding with its severity and the smallest fix, but leaves out how a gap could be used, which settings switch the pipeline on and the names of cloud resources. The full report, with reproduction steps and the read-only checks, was shared privately with Ofer.

## Summary for Ofer

1. **What it is:** faces in processed club photos are detected, cropped, stored and indexed at AWS Rekognition. A member's selfie, or a coach's label, then ties a face to a member and tags matching photos, past and future.
2. **Is it on?** The UI has been hidden since 2026-09-02, but the API routes are still live and no feature flag gates them. Whether it can run in production depends on deployment settings this review can't see `[?]`.
3. **Is it safe today?** No, if it ever ran: there is no consent step, no exclusion for minors or bystanders, account deletion leaves biometric data behind, and enrolment can be misused (details shared privately).
4. **It isn't disclosed:** the privacy policy and the App Store labels don't mention faces, biometrics or AWS.
5. **Recommendation: turn off and purge.** Confirm the production state, remove the AWS credentials, close the face routes in code, then delete the stored faces and crops. Rebuild later only as an opt-in feature if the club wants it; manual photo tags (`photos_social`) already cover "photos of me" without biometrics.

## How it works

| Step | Where | What happens |
|---|---|---|
| Import | `src/app/api/photos/import/route.ts` | Staff only. Lists a Google Drive folder and writes one `run_photos` row per file. |
| Process | `src/app/api/photos/process/route.ts` | Staff only, one photo per call, nothing automatic (no cron, no queue). Stores a thumbnail, detects every face, stores a crop of each, indexes **every** face at Rekognition, then auto-tags a match to an enrolled member and clusters the rest. |
| Enroll selfie | `src/app/api/photos/enroll-selfie/route.ts` | Any verified member. Stores the selfie, indexes it as that member, then backfills matching photos. |
| Backfill | `src/lib/photos/backfill.ts` | Tags every untagged matching face to the enrolled member. |
| Label | `src/app/api/photos/label/route.ts` | Staff only. Tags a whole cluster to a member or to a free-text name; can promote a crop to a member's reference face. |
| Clusters | `src/app/api/photos/clusters/route.ts` | Staff only. Merge or re-cluster. |
| Read | `src/app/api/photos/route.ts` | Photos by date for members, own photos for a member, clusters for staff. |

The Rekognition client is `src/lib/rekognition/client.ts`.

## Answers to the eight questions

### 1. Is it live?
- **No flag gates it.** `src/lib/features/flags.ts` has no face flag. Comments say face tagging "stays off" (`flags.ts:229-231`, `214_photo_tags_likes.sql:7`), but no code enforces it. CONFIRMED.
- **The UI is hidden, the API isn't.** Commit 58fb151af (2026-09-02) parked the face UI (`dashboard/photos/page.disabled.tsx`) and kept the `/api/photos/*` routes live on purpose. CONFIRMED.
- **Triggering:** manual only (staff for processing and labelling, any member for enrolment). No cron touches the face tables. CONFIRMED.
- **Native app:** the iOS path list (`src/__tests__/fixtures/native-api-paths.ts`) includes the staff face routes; `docs/app-store/privacy-labels.md` says the face screens are DEBUG-only. Not verifiable from here `[?]`.
- **So:** whether it runs in production today depends on deployment settings. SUSPECTED until Ofer checks.

### 2. Consent
- Faces are indexed before, and without, any consent, for everyone in a processed photo. Nothing records consent. CONFIRMED.
- The enrolment hint doesn't mention biometrics, AWS, retention or withdrawal (`messages/en.json:3206`). CONFIRMED.
- People who never enrolled, including non-members, are indexed and clustered, and staff can name or tag them without asking. CONFIRMED.

### 3. Minors
- No youth handling anywhere in the face pipeline (no `is_youth` or `lib/youth` check in the routes or the backfill). CONFIRMED.
- On the read side, a youth's face loses its name for adult viewers but the face image itself is still returned. CONFIRMED. Whether that is acceptable is a product call (open question 4).
- Bystander children (at races, runners' kids) have no age signal and are indexed like anyone else.

### 4. Who can label whom
| Route | Who |
|---|---|
| process, import, label, clusters | staff (admin, coach, academy_coach) via `src/lib/auth/verify.ts` |
| enroll-selfie | any approved member |
| selfie-url, `GET /api/photos?athleteId=` | self; staff for anyone |
| `GET /api/photos?date=` | any member, including face images and names of tagged members |

- Staff can tag a cluster to any athlete id with no check that it exists, is active or is a youth. CONFIRMED.
- These routes use their own gate (`verify.ts`), separate from `self-or-staff.ts`. Low; finding 11.

### 5. Deletion and retention
- Account self-delete and admin purge delete the face **rows** only. Nothing deletes the faces at AWS, the selfie or the stored crops. CONFIRMED.
- Once the rows are gone, the pointer to the AWS faces is gone too. CONFIRMED.
- There is no photo-delete path and no retention limit anywhere. CONFIRMED.

### 6. Data location
- Rekognition's region is set by deployment config with a US default `[?]`. The rest of the stack moved to the EU, and stored face images were copied in that move (`supabase/ops/eu-move/RUNBOOK.md`).
- Source photos come from the club's Google Drive.
- **What a lawyer would need to see** (no legal advice here): the purpose and whether a less intrusive way serves it; consent text and where it is recorded, including non-members and bystanders; handling of minors and guardian consent; retention and deletion, including at AWS; who has access; processors and their regions (AWS Rekognition, Supabase EU, Google Drive) and AWS's data-use terms; how many people's faces were ever processed and since when; the privacy notice; and whether the database triggers obligations under the Privacy Protection Law and Amendment 13.

### 7. Security
- No face route trusts a caller-supplied identity; all use the verified JWT. CONFIRMED.
- Findings 4, 5 and 9 below; details shared privately.

### 8. Bottom line
**Turn off and purge.**

## Findings

| # | Sev | Status | Finding |
|---|---|---|---|
| 1 | High | CONFIRMED | "Off" is not enforced in code |
| 2 | High | CONFIRMED | No consent: every face indexed, including non-members, bystanders and minors |
| 3 | High | CONFIRMED | Account deletion leaves biometric data behind; no retention limit |
| 4 | High | CONFIRMED (traced, not run) | Enrolment can be misused to reach another person's photos |
| 5 | High | SUSPECTED | Stored face images may be more exposed than intended |
| 6 | Medium | CONFIRMED | No youth handling in the pipeline |
| 7 | Medium | CONFIRMED (default) | Rekognition defaults to a US region |
| 8 | Medium | CONFIRMED | Not disclosed in the privacy policy or App Store labels |
| 9 | Low | CONFIRMED | Enrolment has no size, type or rate limits |
| 10 | Low | CONFIRMED | Loose clustering can name the wrong person to the club |
| 11 | Low | CONFIRMED | Separate auth gate and no behaviour tests for the face routes |
| 12 | Low | SUSPECTED | Replacing a selfie may leave the old one behind |

**Smallest fixes**, in short:
1. A hard off switch in code that closes every face route (the plan below).
2. No indexing without opt-in. Not a small patch; a different design.
3. On account delete: delete the faces at AWS and the stored images, and fail the delete if any step fails.
4. Make enrolment staff-approved, or verify the selfie against the member. Closed by fix 1.
5. Make the storage private (an unapplied migration, 223, already proposes part of this), or empty it.
6. Never index or serve a youth's face.
7. Pin an EU region in code if ever rebuilt.
8. Keep `privacy-labels.md` F6 open until the purge; update the policy first if kept.
9. Size and type checks and a per-member cap.
10. Label face by face, confirmed by the person.
11. Move to the shared gates and add route tests.
12. A storage-mock test.

## Recommendation: turn off and purge

Nobody has had a way in through the UI since 2026-09-02, the club already has manual tags, and making this lawful and safe needs a different design. Purging costs nothing members use today.

## Implementation plan

Four manual operations by Ofer (**O**), four small PRs (**P**), one concern each, branch `ori/<topic>`, `npm run check` green before review. Nothing is deleted until the code can no longer write new faces.

| # | Who | What | Reversible? |
|---|---|---|---|
| O1 | Ofer | Read-only checks of production state (shared privately). | n/a |
| O2 | Ofer | Remove the AWS credentials from Vercel and deactivate the key. | Yes |
| P1 | PR | Hard off switch in code. | Yes |
| O3 | Ofer | Purge the faces at AWS, the stored images and the face rows, after P1 is live. | **No** |
| P2 | PR | Remove the face code. | Yes |
| P3 | PR + Ofer | Migration that drops the face tables, pasted after P2 is live. | **No** |
| O4 | Ofer | Native: confirm the face screens stay off, drop the calls in the next build. | Yes |
| P4 | PR | Records: CLAUDE.md exposure line, `privacy-labels.md` F6, `migrations-audit.md`. | Yes |

### P1 — `ori/face-off-switch` (exposure: narrowing)
1. New `src/lib/rekognition/enabled.ts`: a constant `FACE_RECOGNITION_ENABLED = false` and `faceRecognitionClosed()`, which answers 404. A constant, not a feature flag, so turning it back on needs a code review.
2. Call it first in the `process`, `enroll-selfie`, `label` (POST and DELETE), `clusters`, `selfie-url` and `import` handlers.
3. In `client.ts`, every call except `deleteFace` throws while off, so no future caller reaches AWS. Removing data is never blocked.
4. `GET /api/photos`: the date view returns `detected_faces: []` (same shape for the iOS app, no face data); the own-photos and cluster views answer 404.
5. A dated "Recorded exposure change (narrowing)" line in CLAUDE.md.

### P2 — `ori/remove-face-code` (after O3)
Delete `src/lib/rekognition/`, `src/lib/photos/backfill.ts`, `crop.ts`, the six face routes and the parked page; drop the face tables from `self-delete.ts` and `purge-athlete.ts`; remove the page's message keys from **both** `en.json` and `he.json`; remove the AWS block from `.env.local.example`; remove the Rekognition package (a dependency change, so Ofer's yes first); regenerate the route docs.

### P3 — `ori/drop-face-tables`
An idempotent migration: `DROP TABLE IF EXISTS` for `athlete_faces`, `detected_faces` and `run_photos`, and the 044 storage policy. Keep the `photos` tab permissions (the gallery uses them).

### If Ofer picks "gate" instead
P1 becomes a default-off flag, and fixes 2 to 8 land before it is ever turned on.

## Tests

Synthetic ids and a 1×1 JPEG only; Rekognition is mocked. Every step: `nvm use && npm ci`, `npx vitest run <file>` before the fix (to see it fail) and after, then `npm run check`.

### P1: `src/__tests__/faceRecognitionOff.test.ts`
| Test | Asserts | Fails before P1? |
|---|---|---|
| each of the 7 handlers, called as staff | 404; AWS never called; no DB write, upload or Drive download | Yes |
| `detectFaces`, `indexFace`, `searchByFaceId` | throw; AWS not called | Yes |
| `deleteFace` | still reaches AWS | No (guard) |
| `GET /api/photos?date=` | `detected_faces: []`, no face fields in the body | Yes |
| `GET /api/photos?athleteId=` and the cluster view | 404 | Yes |
| `GET /api/photos?importedDates=1` | unchanged | No (guard) |

Re-run `youthClosedWorld`, `reviewerCallerScope`, `photoVerifyViewAs` and `pendingNativeRoutes`, and fix them only if they assert face data.

### P2: `src/__tests__/noFaceRecognition.test.ts`
No Rekognition package, no import of it under `src/`, no face storage names in `src/`, and the six route files gone. All fail before P2. Update `accountDeleteRoute.test.ts` for the shorter lists.

### P3
`npm run check`, and paste the migration twice into a **development** Supabase project to show it's idempotent.

## How the credentials work

- **AWS:** a stored access key, read only on the server in `src/lib/rekognition/client.ts`. No `NEXT_PUBLIC_` prefix, so it never reaches the browser, and AWS errors aren't returned to callers. Vercel recommends short-lived OIDC credentials over stored keys ([Vercel guide](https://vercel.com/kb/guide/how-can-i-use-aws-sdk-environment-variables-on-vercel)).
- **Supabase:** server routes use the service-role key, which bypasses RLS and is server-only; the anon key is public by design.
- **Google Drive:** a server-only service account; the gallery still uses it.
- **AI providers** (not part of the face pipeline): server-only keys; the run-chat coach uses OpenAI when its key is set, otherwise Anthropic (`src/lib/run-chat/ai-complete.ts:25-29`). The browser never holds a provider key.

## Open questions for Ofer

1. Was face processing ever run against real club photos? (yes / no / don't know)
2. Is the pipeline configured in Vercel production today? (yes / no)
3. Turn off and purge, or gate and fix? (purge / gate)
4. If kept: should an adult member ever see a youth's unnamed face image? (yes / no)
5. Does the shipped iOS build call the face routes outside DEBUG? (yes / no / don't know)

## What I did not check

- Any production state (Vercel, Supabase, AWS, logs, Sentry).
- The native iOS code (private repo).
- Runtime behaviour: nothing was executed.
- AWS pricing and data-use terms.
- Google Drive sharing of the source photos.
- Unmerged photo branches were diffed against `main` on every face file: none touches the face code. Their other changes were not reviewed.
- Legal analysis: none given.
