# Feed like: set the state, `{ itemId, liked }` (13.12)

**מה המשתמש רואה:** לב שנלחץ פעמיים בגלל רשת איטית או ניסיון חוזר נשאר במצב שנבחר, ולא מתהפך.

**Same route, no flag, backwards compatible.** `POST /api/feed/like` takes an optional `liked` boolean.
Full route contract: `docs/contracts/feed.md` › `POST /api/feed/like`.

## Request

```json
{ "itemId": "uuid", "liked": true }
```

| `liked` | behaviour |
|---|---|
| `true` | ensure liked. Already liked → no write, no second notification to the author. |
| `false` | ensure not liked. Not liked → no write. |
| absent | the old **toggle** (what a build that sends only `{ itemId }` gets today). |
| anything else (`null`, `"true"`, `1`) | **400** `{ "error": "Invalid body", "details": [...] }`, nothing written. |

## Response (unchanged)

200 `{ "liked": boolean, "likeCount": number, "likePreview": Liker[] }`. Replace the card's state with `liked`.

## For the app

- Send the state the tap moved to (`liked: !card.likedByMe`), so a retry or replayed request is safe.
- An older server ignores the key and toggles: keep using the returned `liked` as the truth either way.

Pinned by `src/__tests__/feedLikeRouteContract.test.ts`.
