# Review instructions

Failure in this repo means writing runtime edits back into the Obsidian vault, allowing target paths inside the vault or overlapping the source, skipping pre-overwrite snapshots or rollback on failed atomic swap, deleting user-edited runtime copies during retire, enabling auto-distribution without explicit per-machine authorization, introducing network/telemetry calls, or leaking listeners/timers outside `this.register*`. Treat any of those as **Important**.

- Every claim about behavior must cite an exact file path and line number.
- When changing snapshot retention, retire counts, or restore behavior, verify both English and Simplified Chinese UI strings stay in sync and confirmation counts equal actual retired copies.
- Verify `check:runtime` remains strictly read-only and `0.9.x` legacy ledger/data compatibility is preserved.
- Skip `package-lock.json`, build artifacts, and anything `npm run verify` already enforces.
- Style and naming suggestions are a **Nit**. Report five of those at most.
