# Task 260 — CI time, slowest tests

1. **The race-day dry run stays at full size in CI** (25 runners × 20 s × 4 h, 3.3 s on GitHub — the slowest test). Cutting it to 1 h would save ~2.5 s of one shard but tests a quarter of the race. **Default:** keep full size until after Valencia (6.12).
2. **CI wall time after #304 is set by the build (2:05 on GitHub), not the tests** (1:36 unsharded, ~0:50 per shard). Under 4 min needs #304's workflow commit pushed (`gh auth refresh -h github.com -u Ofergr15 -s workflow`, then push `~/work/mc-r8-228`). **Default:** nothing changes in CI until that push.
