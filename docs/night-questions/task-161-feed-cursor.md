# Task 161 — Feed stable cursor

- **Should a run that syncs late (its start time is already behind the reader's scroll) surface somehow, e.g. a "new run below" pill?** Default shipped: no — the feed stays chronological by run start time, and keyset paging picks such a run up only if it lands below the current scroll position. Nothing is repeated or skipped either way.
