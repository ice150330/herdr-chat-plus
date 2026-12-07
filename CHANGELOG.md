# Changelog

## Unreleased — Herdr Chat Plus 0.1.0 development snapshot

Based on the customized Herdr Chat branch through `b206ed5`.

- Chat/TUI presentation of the same terminal, with per-terminal mode memory and remote owner resolution.
- Conservative Codex session identification, fork history, and incremental loading of older transcript data.
- Claude/Codex live handoff and visible prompts/errors, attachments, image preview, compact activity and command output.
- Local follow-up queue, Instant, recoverable failed direct sends, and explicit retry after resuming the same session.
- Colored recorded diffs, turn-wide diff sidebar with pushing file headers, hover diff preview, and read-only file/Markdown views.
- Rate-limit badges refresh after binding and completed turns, keep timestamped account snapshots, and never let historical log values suppress account polling.
- Compact model/effort selector and 5h/7d remaining-quota rings with matching normal colors and clockwise depletion.
- Machine settings support multiple saved SSH routes per machine, with explicit switching and current-route indicators.
- Catppuccin themes, separate New Chat / New Space actions, and Agents status indicators.
- Image file links use binary loading and a fitted sidebar image preview, with the existing zoom window available on click.
- Consistent rounded Markdown tables across chat and the file sidebar; attachment removal stops image-preview clicks and removes by file identity.
- Repository cleanup: exclude generated API snapshots, centralize the mod/shared-file manifest, add checks and CI, and archive earlier screenshots.
- Atom One Dark & One Light opaque themes (`chat-one-dark.json` / `chat-one-light.json`) with solid terminal/chat surfaces (`terminal_opacity: 1`).
- Left ChatGPT-style prompt outline rail with single floating preview bubble, spring/magnetic hover feedback, and jump-to-prompt scroll anchoring.
- Top-right stacked HUD cards: workspace/branch/model/context overview, 5h/7d account quota progress, live task progress (`TodoWrite` / `TaskCreate` / `update_plan` / `update_steps`), Diff sidebar overlap auto-collapse, and a conditional Sub-Agents card shown only when sub-agents exist.
- ChatGPT-style master turn `Thought` collapse toggle above the final reply: expanding reveals strict chronological interleaving where staged updates (`assistant`) are shown by default while individual `thinking` blocks and `tools` stay collapsed on demand.
- Fixed interactive decision/selection prompts (`ask_question`, `request_user_input`, multi-select checkboxes, multi-question TUI forms): paced key sequences, post-action screen refresh, `working`-state picker capture, and live TUI routing from `questionCard` clicks.
- Fixed multi-session jumping races (`chat-tabs` `pendingView` guard, `chat-pane` / `NEW_SPACE` / `openFilePreview` active-tab guards, and Agy direct-PID log lookup + binding lock) and Agy staged-output deduplication in `CodexHandoff` / `streamShown`.
- Long-session & rendering performance improvements: viewport culling with 600/1100px hysteresis and above-viewport scroll lock, $O(N)$ `copyAtChange`, cached `promptItems` / `extractSubagents`, idle/hidden-tab `hc read` throttling, incremental `fs.open` tailing, `ensure_ascii=False` 2 MiB `HISTORY_PY` windows, oversized JSONL line protection in `TAIL_PY`, and automatic reload retry with a manual Reload button.

No stable version tag has been published. Manual release validation remains listed in `docs/release-checklist.md`.
