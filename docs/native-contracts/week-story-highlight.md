# Week story highlight: `biggestInWeeks` as a number

Additive. No flag, no version bump. `text` is unchanged, so builds that parse it keep working.

Where it appears (every `highlight` the server sends for the weekly summary):

- `GET /api/week-story?mode=summary` → `summary.highlight`
- `GET /api/week-story/card` → `card.highlight` (full card shape: `docs/contracts/week-card.md`)

```jsonc
"highlight": {
  "kind": "bigWeek",                 // record | fullPlan | bigWeek | up | easy
  "text": "השבוע הכי גדול שלך ב־9 שבועות!",
  "biggestInWeeks": 9                // number, always present
}
```

- `biggestInWeeks`: N when this week beat each of the full weeks before it (N = those weeks + 1). Otherwise `0`.
- It is sent whatever the `kind`: a week that is both a record and the biggest in 9 weeks has `kind: "record"` and `biggestInWeeks: 9`.
- The `bigWeek` line itself needs N ≥ 8. Read the number instead of parsing it out of `text`.

Source: `highlightOf` in `src/lib/week-story/model.ts`. Pinned by `src/__tests__/weekStoryHighlightNumber.test.ts` and `weekCardContract.test.ts`.
