# Face recognition in run photos: options and a safe design

Date: 2026-12-15. Design proposal only: no code, configuration or data was changed, and no member data was read.
Prices were read on the providers' own pages on 2026-12-15 (see Sources).

> This file replaces the earlier public review in this PR. The review's full findings were shared privately with Ofer. This version states what any future version must do, not what the current code does.

## Summary for Ofer

1. **The current face recognition should be switched off and its stored data deleted first,** whatever is decided about the future. The review's turn-off plan stays step one (below).
2. **"Find my photos" can come back, but only as a different design:** a member opts in, their selfie is verified as their own, and photos are searched for opted-in members only. Every other face is checked once and discarded, never stored or named. A match is private for good: each member sees only their own photos, and nobody else, staff included, ever sees who was found in a photo.
3. **There are cheaper options with no biometrics at all:** albums from the sessions a member ran, and manual tagging made faster with face boxes drawn on the member's own device.
4. **Recommendation:** switch off and purge now, ship the two no-biometric options next, and build the opt-in face search only if members still ask for it and a lawyer has looked at it.
5. **Consent doesn't remove the need for a lawyer:** only members who opt in are stored, but matching has to read every face in a photo for a moment before discarding it, and consent still comes with duties. A short legal check of this design is enough (see Legal review).
6. **Cost is not the deciding factor.** The opt-in face search costs roughly $3 to $10 a month at club scale on AWS, plus about $15 to $60 for each scan of the photo archive. The real cost is build time (3 to 4 weeks) and the legal review.

## What comes first: the turn-off plan

These steps from the review still come before any option below, in this order:

1. Ofer checks privately whether face processing ever ran, and how much was stored.
2. Ofer removes the cloud credentials the current version uses and deactivates the key.
3. A small PR switches the current face feature off in code (`fix/face-off-switch`).
4. Ofer deletes what the current version stored, at the provider and in storage.
5. Small PRs remove the old face code and drop its tables (`chore/remove-face-code`, then a migration).

Nothing from the current version is reused: no face data, no keys, no cloud resources. Any option below starts empty.

## Requirements for any future version

These come from the review. Every option is measured against them.

| # | Requirement |
|---|---|
| R1 | Nobody's face is processed for recognition without their opt-in, and the opt-in is recorded (who, when, which notice). |
| R2 | Faces of people who haven't opted in (other members, guests, bystanders, children) are never stored, cropped, clustered or named. |
| R3 | A reference face is used only after it is verified as the member's own. |
| R4 | Youth members can't opt in and are never matched. If the youth list can't be read, every face step refuses. |
| R5 | Withdrawing, deleting the account or an admin purge removes the member's face data everywhere it is held, including at the provider, and the delete reports failure rather than success if any part fails. |
| R6 | No face images are stored; photos are shown only through short-lived signed links. |
| R7 | All processing and storage stay in the EU, set in code. |
| R8 | A match is private to the matched member, permanently. It never becomes a tag, and it is never shown to staff or to other members. No screen or API answers "who is in this photo" or "photos of person X" for anyone but the member themselves. |
| R9 | Off by default, behind a code switch and a feature flag; rate limits per member and a monthly spend cap. |
| R10 | The privacy policy and App Store labels say what is processed, by whom and where, before launch. |

## Options compared

| Option | What a member gets | Privacy risk | Build effort | Running cost a month | Needs from Ofer |
|---|---|---|---|---|---|
| **A. Keep it off, manual tags only** | Tags themselves or approves others' tags (exists today behind `photos_social`) | None new | None beyond the turn-off plan | $0 | Turn on `photos_social` if wanted |
| **B. Albums from sessions I ran** | Albums from the days they ran with the club, from the run's date and the album's session date | Very low: no faces, uses data members already see | 2 to 3 days | $0 | Agree the matching rule |
| **C. Face boxes on my device, no recognition** | Taps the box around their own face to tag themselves; detection runs on their phone or browser | Low: no identity, nothing leaves the device (lawyer to confirm detection alone isn't biometric processing) | 3 to 5 days (web and native) | $0 | Agree to the UI |
| **D. Opt-in face search on AWS Rekognition (EU)** | Private "Is this you?" suggestions on new and past photos, seen only by them | Medium: biometric data of opted-in members at a processor; other faces checked once and discarded | 15 to 20 days | about $3 to $10, plus $15 to $60 per archive scan | Decide to build, legal review, AWS account, data-use opt-out, budget |
| **E. Opt-in face search, self-hosted open source** | Same as D | Medium: no outside processor, but we run and secure the server and own the model's accuracy | 20 to 25 days, plus about 1 day a month to run | about €6 to €9 server, excl. VAT | As D, plus a server owner |
| **F. Opt-in face search, Azure Face** | Same as D | As D | Not costed | Not costed | Microsoft approval, which a club is unlikely to get |
| **G. Matching on the member's own phone** | Same as D, iPhone only | Lowest of the face options: the selfie and matches never leave the phone | 15+ days, native only | $0 | Native build time; the web gets nothing |

Notes on the options:

- **B** builds on work already in the repo: the Drive photos v2 work ties each photo folder to its day's session. A member who ran on that date gets the album in "My photos". It doesn't say who is in which photo, only which albums are worth opening.
- **C** keeps people in control: a box is only a hint, the member decides, and no face fingerprint exists anywhere. It speeds up the manual tags of option A.
- **E**: the `face_recognition` library is MIT licensed and its README claims 99.38% on the LFW benchmark, but also says it "is trained on adults and does not work very well on children" and that accuracy may vary between ethnic groups. The InsightFace pretrained models are "available for non-commercial research purposes only", so they're not an option for the club.
- **F**: Microsoft says Face identification and verification are Limited Access, "available only to customers managed by Microsoft", subject to its discretion and approved use cases. Its pricing page showed no figures on the day read.
- **G** is the most private face option, but the phone has to download every candidate photo, and a suitable on-device model and its licence still have to be found. It's listed for completeness; it isn't costed in detail.

## Recommendation

1. **Now:** the turn-off plan.
2. **Next:** options B and C. They cover most of "find my photos" with no biometric data and no running cost.
3. **Later, only if members still ask and a lawyer has reviewed it:** option D as a pilot with staff first. D is cheaper and simpler to run safely than E, and F isn't available to a club.

## Option D in detail: opt-in face search

### Opt in
- A member opens Settings and sees a plain notice in Hebrew and English: what is collected (one selfie, turned into a face fingerprint at the provider), why, where (EU), how long (until they withdraw or leave), who sees results (only them, always) and how to withdraw.
- They confirm. The server stores a consent record: member, notice version, time, web or app. No selfie is accepted without a current record. A new notice version asks again.

### Selfie, verified as the member's own
- Upload checks on the file's real type and size, one clear face, and a small daily number of tries.
- The selfie waits in private storage until verified. Ofer picks the check: **staff approval** (a named staff member compares it with the member's profile photo), optionally helped by an **automatic comparison** with the profile photo. The comparison alone isn't enough, because members can change their own profile photo.
- Only after approval is the face added to a collection that holds opted-in members only. The provider gets an opaque key, never a name, email or member id; the mapping stays in our database.
- The selfie file is then deleted. The collection keeps a face fingerprint, not an image.

### Matching a photo
1. A staff-triggered job, with daily caps, processes each club photo once.
2. The provider finds the face boxes. AWS describes this call as one that keeps nothing about the image.
3. Faces that are too small or unclear are skipped, with a cap on faces per photo.
4. Each face is cropped in memory and searched against the opted-in collection only. The probe face is never added to the collection.
5. **No match:** the face is dropped. No row, no image, no log line describing it.
6. **Match:** a private "my photos" entry for that member only, with the score kept for audit. It is not a `photo_tags` row.
7. The job records only that the photo was scanned, so it isn't scanned twice.

AWS's documentation doesn't state outright whether the probe face of a collection search is kept. That is a question for AWS and the lawyer before launch.

### My photos: private to each member
- A match appears only in that member's own "My photos" view. Nobody else, staff included, can see it, now or later.
- "Is this you?" Yes keeps the photo in their own list. No deletes the match and remembers the refusal, so the photo isn't suggested again.
- A match never turns into a tag, a name on the photo, a feed post or a notification to anyone else. Every read of matches is scoped to the signed-in member; there is no staff or admin view of other members' matches.
- Staff see only counts (photos scanned, matches confirmed and refused), never who was matched.
- The shared club gallery itself is unchanged and out of scope. Manual tags (options A and C) are a separate choice for Ofer and don't use face search.
- The match threshold starts high and is lowered only with pilot data.

### Past photos
When members are verified, a capped job scans the archive back to a window Ofer picks (for example 6 months). One scan searches against every opted-in member at once, so new members are batched into one weekly scan.

### Data handling
- **Minors:** R4 at every step on the server, not only in the screen. Children who aren't members are covered by R2: they can't be in the collection.
- **Withdraw and delete:** one erase step used by the withdraw button, account self-delete and admin purge. It deletes the face at the provider first, using the id stored in our database, then any waiting selfie, all of that member's matches (confirmed or not) and refusals, then marks consent withdrawn. A weekly check compares the provider's collection with our records and deletes anything without an active, opted-in member.
- **Storage:** no face images. Photos stay in the club's Drive and are shown through the existing signed, expiring links (`src/lib/photos/signed-urls.ts`). Face tables are server-only, with RLS on and no policies, like `photo_tags`.
- **Region and provider:** an EU region set in code, matching the database in Frankfurt. Before building, confirm the face calls are offered there. AWS says Rekognition "may store and use image and video inputs" unless the account opts out with an AWS Organizations policy; that opt-out must be on before the first call. A new, narrowly scoped key, used for nothing else.
- **Switches and limits:** a code switch that keeps every provider call off until a reviewed code change, plus a new feature flag (default off) for who sees the opt-in; per-member upload limits, a daily scan cap, a faces-per-photo cap and a monthly spend alarm.
- **Disclosure:** privacy policy in both languages names the provider and explains opt-in, discard and withdrawal; App Store labels add face data; a dated exposure entry in CLAUDE.md. Whether a notice is needed where photos are taken is for the lawyer.

### Phased rollout

Each phase is one PR, `npm run check` green, behind the flag. Sizes are rough working days.

| Phase | Branch | What | Size | Tests |
|---|---|---|---|---|
| 0 | `fix/face-off-switch`, `chore/remove-face-code` | The turn-off plan (above) | 3 to 4 | From the review's plan |
| 1 | `feat/face-optin-foundation` | Code switch, flag, consent records, face tables (server-only), EU region constant, provider wrapper with no call possible while off | 2 to 3 | Every wrapper call refuses while off; region can't be changed by configuration; tables unreadable with the public key |
| 2 | `feat/face-optin-enrol` | Notice and consent, selfie upload checks, staff approval queue, add to collection, delete the selfie; youth refused | 4 to 5 | No selfie without consent; youth refused, and refused when the youth read fails; wrong type, size or too many tries refused; selfie gone after approval; nothing added before approval |
| 3 | `feat/face-optin-matching` | Detect, search opted-in only, private matches, "Is this you?", refusals, caps, archive scan | 5 to 6 | A face with no match leaves no row and no stored image; a match is visible only to that member; another member and staff get nothing for someone else's matches; no endpoint returns another person's matches or who is in a photo; caps stop the job |
| 4 | `feat/face-optin-erase` | Erase step in withdraw, self-delete and admin purge; weekly reconciliation | 2 to 3 | Withdraw deletes at the provider, storage and rows; a provider failure makes the delete fail; reconciliation removes an orphan |
| 5 | `docs/face-optin-disclosure` | Privacy policy (en and he), App Store labels, exposure entry; staff-only pilot | 1 to 2, plus legal review | Message key parity; policy text present |

Native screens for phases 2 and 3 are extra and depend on the native app's plan.

## FinOps

### Assumptions
- Club scale: about 25 to 60 active members, half of them opting in.
- Photos: 500 a month (low) to 2,000 a month (high), with about 4 faces per photo on average.
- Archive window for past photos: 6 months, so 3,000 (low) to 12,000 (high) photos per full scan.
- Prices in USD unless marked; VAT and currency conversion not included.

### Provider prices (read 2026-12-15)
- **AWS Rekognition Image:** $0.0010 per image for both API groups for the first 1 million images a month; face vectors stored at $0.00001 each a month; a 12-month free tier of 1,000 images a month per group and 1,000 stored face vectors. The page's price table didn't load; these figures come from AWS's own worked examples on that page, which don't name a region. Confirm the EU price in the AWS pricing calculator.
- **Hetzner Cloud (for option E):** cost-optimized servers from €5.99 a month (2 vCPU, 4 GB) and €8.99 (4 vCPU, 8 GB), excl. VAT, with 20 TB of traffic included in EU locations. The page showed these as unavailable on the day read.
- **Azure Face (option F):** the pricing page showed no figures, only placeholders.

### Running cost of option D
Each photo costs one detection call plus one search per face, so about 5 calls.

| Item | Low | High |
|---|---|---|
| New photos a month | 500 photos × 5 = 2,500 calls ≈ $2.50 | 2,000 × 5 = 10,000 calls ≈ $10 |
| Enrolment (one-off, about 4 calls per member including tries) | 15 members ≈ $0.06 | 30 members ≈ $0.12 |
| Stored face vectors | 15 × $0.00001 ≈ $0.0002 | 30 × $0.00001 ≈ $0.0003 |
| One archive scan (6 months) | 3,000 × 5 = 15,000 calls ≈ $15 | 12,000 × 5 = 60,000 calls ≈ $60 |

The free tier, if the club's AWS account still has it, would cover most of the low case for a year. Batching new members into one weekly archive scan keeps scans to a few a month at most.

### Storage and egress
- **Option D stores no images.** Each photo is read from Drive by the server and sent to the provider as bytes. Storage cost is a few database rows per member and per match.
- The server time and data transfer per photo count against the app's hosting plan. They weren't priced here; measure them in the staff pilot.
- **Option E** adds a server, its backups and its traffic; the 20 TB of included EU traffic far exceeds club use.
- **Options A, B, C and G** add no storage or transfer beyond what the gallery already uses.

### One-off build cost
| Option | Working days |
|---|---|
| A | 0 beyond the turn-off plan |
| B | 2 to 3 |
| C | 3 to 5 |
| D | 15 to 20 |
| E | 20 to 25, plus about 1 a month to run |
| G | 15 or more, native only |

### Caps and alerts (option D)
- Hard caps in code: selfie tries per member per day, photos scanned per day, faces searched per photo, archive scans per week.
- A monthly budget alarm at a fixed amount Ofer picks (for example $20), and the job stops when its own monthly call count passes a set limit.
- A monthly line for staff, counts only and no names: photos scanned, calls made, matches confirmed and refused.
- The code switch is the emergency stop: turning it off stops all provider calls at once.

### Who pays
The provider account and its bill would belong to the club, with Ofer as owner. Whether the club's existing AWS account is used, and whether it still has a free tier, is an open question.

## Open questions for Ofer

1. Do you want face search at all, or are options B and C enough?
2. Will the club get a lawyer's review before any face option is built?
3. For option D: staff approval of selfies, the automatic profile comparison, or both? Which staff approve?
4. Should a member be able to download or share a photo from their own "My photos" list, or only view it?
5. How far back should past photos be scanned?
6. Which AWS account pays, and what monthly budget alarm?
7. Is the native app in scope for the first version?

## Legal review

A lawyer should look at any face option before it is built. Face data is treated as especially sensitive information under Israel's Privacy Protection Law, and Amendment 13 strengthened the rules and the regulator's enforcement powers. Getting it wrong can mean fines and duties to report. This is context for the decision, not legal advice.

### What consent covers, and what it doesn't

- **Only members who opt in are ever stored.** Nobody else's face fingerprint is kept, named or added to anything.
- **But matching reads every face in a photo for a moment.** To know whether a face belongs to an opted-in member, the system has to look at each face in the photo, compare it, and then discard it. There is no way to match without this step. Whether that brief look counts as processing the bystanders' data is question 2 below.
- **Consent is the basis for storing members' face fingerprints, but it doesn't remove the duties that come with it:** what the notice and the consent record must say, the level of security required, possibly registering the database, and how long data may be kept. That is why a lawyer is still needed.
- **This is a short check of this design, not a big project.** Most answers would shape the wording of the notice and the settings (retention, who approves selfies), not what gets built.

What waits on the review, and what doesn't:

- **Can go ahead now:** the turn-off plan and option B, which use no face data.
- **Can be built now, launched after one answer:** option C, once the lawyer answers question 7 below.
- **Waits for the review:** option D, and options E to G if one of them is chosen instead.

Ofer would find a lawyer who knows Israeli privacy law, ideally with experience of biometric data, and share this document and the questions below with them.

### Questions for a lawyer

These are questions only; this document gives no legal advice.

1. Is opt-in consent as described enough for processing biometric data under the Privacy Protection Law after Amendment 13, and what must the notice and the consent record contain?
2. Does checking and discarding the faces of people who haven't opted in still count as processing their biometric data? Does it require notice to them, for example where club photos are taken?
3. Does a collection of opted-in members' face data create registration, notification, security-officer or data-security-regulation obligations, and at what level?
4. What are the rules for minors: is excluding everyone under 18 (and the youth program) enough, and what if a minor appears as a bystander?
5. What contract terms are needed with AWS (or another provider), and is processing in an EU region acceptable for transfers from Israel?
6. What retention period is acceptable, and what must happen on withdrawal or account deletion?
7. Is detecting face boxes on the member's own device (option C) biometric processing at all?
8. Does anything need to be done about face data processed before an opt-in existed, beyond deleting it?

## Sources (read 2026-12-15)

- [Amazon Rekognition pricing](https://aws.amazon.com/rekognition/pricing/)
- [Amazon Rekognition FAQs](https://aws.amazon.com/rekognition/faqs/)
- [Amazon Rekognition: storage and non-storage operations](https://docs.aws.amazon.com/rekognition/latest/dg/how-it-works-storage-non-storage.html)
- [Azure Face pricing](https://azure.microsoft.com/en-us/pricing/details/cognitive-services/face-api/)
- [Microsoft: Limited Access to Face](https://learn.microsoft.com/legal/cognitive-services/computer-vision/limited-access-identity)
- [Hetzner Cloud cost-optimized plans](https://www.hetzner.com/cloud/cost-optimized)
- [face_recognition README](https://github.com/ageitgey/face_recognition)
- [InsightFace model zoo licence note](https://github.com/deepinsight/insightface/blob/e68b8b076fb11e9f75c87244d234385f0f318181/model_zoo/README.md)
