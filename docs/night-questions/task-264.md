# Task 264 — demo seed: chat photos, mutes, weekly summaries, race-day states

1. **Chat photos need #285's private bucket on the dev project** (migration 347). Without it `--demo --chat` stops with a clear "is migration 347 applied?" error after the text chat is posted. **Default:** keep it that way (no silent skip).
2. **"Stopped sharing" and "chip time" race states** are not seeded: their columns come from #154/#288 and #316, which are not in this stack. **Default:** add them to `screenshots.ts` once those merge.
