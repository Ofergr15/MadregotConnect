# Feed items: `author.isStaff` (X3, 13.12)

**מה המשתמש רואה:** באפליקציית הנוער, ריצה או פוסט של מאמן מסומנים "מאמן", כמו הודעות המועדון.

**No new route, no flag.** It is an additive field on the feed item's `author` object, on every read that projects a
feed item through `src/lib/feed/project.ts` (`projectFeedItem`):
`GET /api/feed` (incl. `?athlete=`), `GET /api/feed/items/{id}`, `GET /api/feed/pinned`,
`GET /api/feed/celebrations`, `GET /api/feed/posts` (the POST answer).

## Shape

```json
"author": {
  "athleteId": "uuid | null",
  "name": "קובי",
  "avatarUrl": "https://… | null",
  "groupName": "דבוקה 1 | null",
  "isStaff": true
}
```

- `isStaff: true` means the author holds a staff role (`admin`, `coach`, `academy_coach` or `academy_manager`), as
  their primary role or an extra one (`athletes.role` / `athletes.extra_roles`).
- An **authorless announcement** (`type: "announcement"`, `athleteId: null`, name "Madregot") is `isStaff: true`:
  only staff can write one.
- Every other item is `false`, including any authorless non-announcement.
- It is always a boolean, never missing, so the app can decode it as a non-optional `Bool`. An older server build has
  no key, so decode it as `false` when absent if the app must run against one.
- Only the boolean ships. The role names themselves never reach the client.

## Native neighbour

The youth shell (`Features/Youth`, flag `youth_u21`, off) shows the "מאמן" label. Under the youth closed world
(`lib/youth/world.ts`), a youth's feed carries only their own items, staff items and authorless announcements, so the
label tells a coach's run apart from the youth's own.
