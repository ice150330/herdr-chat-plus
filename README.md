# Herdr Chat Plus

A native [Herdr](https://herdr.dev) layout for existing Claude Code, Codex, and Antigravity (Agy) terminals. **Chat / TUI** switches how you see the same running terminal. Chat does not create another shared terminal pane; TUI keeps Herdr's normal splits.

Based on [naruse/herdr-chat](https://github.com/naruse/herdr-chat). The original MIT license and author attribution are retained. Herdr Chat Plus is an independent layout project, not an official Herdr distribution.

![Herdr Chat Plus in dark theme](screenshots/chat-dark.png)

![Herdr Chat Plus in light theme](screenshots/chat-light.png)

## Features

- **Chat and TUI, one agent.** Switch views of the same Claude Code, Codex, or Antigravity (Agy) terminal, including agents on remote machines.
- **Files and changes beside the conversation.** Preview Markdown, source files and recorded diffs in a sidebar; hover a changed file for a quick diff preview.
- **Follow-ups without interrupting.** Queue messages while the agent works, send a selected message instantly, and retry failed deliveries.
- **A comfortable native chat UI.** Rich Markdown, attachments, image preview with zoom and copy, and fully opaque Atom One Dark / One Light themes (plus Catppuccin).
- **ChatGPT-style prompt rail & turn thought folding.** Left prompt outline rail with a smooth floating preview bubble and quick jump; each turn collapses intermediate thinking, tool calls, and staged updates into one master `Thought` toggle above the final reply, expanding in strict chronological order with staged updates visible by default and individual thinking blocks collapsed on demand.
- **Floating project, quota, task & sub-agent HUD.** Top-right collapsible HUD card displaying workspace/branch/model/context usage, 5h/7d account quotas, live task progress (`TodoWrite`, `update_plan`, `update_steps`), and a conditional Sub-Agents card below when sub-agents are active.
- **Reliable interactive prompts & long-session stability.** Paced key dispatch and screen re-read for single/multi-select and multi-question TUI dialogs; race-free multi-session tab switching and Agy session lock; UTF-8 safe history windows, oversized JSONL line protection, viewport culling, and automatic reload recovery for long conversations.

### Multiple routes to one machine

In **Settings → Machines**, save multiple SSH addresses or aliases for the same machine. Add a route, switch with **Use**, or remove an unused route; the current route is highlighted. This lets you choose the appropriate connection for your network without adding the same machine again.

![Machine settings with multiple SSH routes and the current route highlighted](screenshots/machine-routes.png)

## Install and update

Requirements: Herdr App, Python 3.9+, and Claude Code, Codex, or Antigravity (Agy) on the machine running the agent. Development checks currently use **Herdr App 0.1.20 on macOS**. This is a development snapshot, not a validated cross-platform release.

Project repository: [ice150330/herdr-chat-plus](https://github.com/ice150330/herdr-chat-plus) (forked from [AIPIXZ/herdr-chat-plus](https://github.com/AIPIXZ/herdr-chat-plus)).

```sh
git clone https://github.com/ice150330/herdr-chat-plus.git
cd herdr-chat-plus
python3 scripts/install.py --install
```

For a checkout already on this machine:

```sh
python3 scripts/deploy-mods.py --check  # detect stale/overwritten installed code
python3 scripts/deploy-mods.py --apply  # backed-up mod-only update; preserve the current layout
python3 scripts/install.py --diagnose  # read-only file/routing checks
python3 scripts/install.py --update   # back up and replace the layout/mod files
```

Use only this Herdr Chat Plus checkout for updates. The old `herdr-chat/customized` tree shares mod names and can overwrite fixes if copied over this installation.

Read `~/.config/herdr-app/AGENTS.md` before installing. `--install` refuses existing Chat names. `--update` backs up replaced files, preserves a conflicting New Chat shortcut, and selects the Chat layout. `--home PATH` or `HERDR_APP_HOME` chooses another app home. Without a mode, the installer only prints a dry run.

The seven mods and the runtime layout still use their established names: `chat`, `chat-file`, `chat-preview`, `chat-pane`, `chat-tabs`, `spaces-chat`, and `agents-chat`. This is intentional for existing customized installations. **The package shares the `chat` namespace with the original layout; they cannot be installed side by side under those names.** No session migration or core-document reset is part of the installer. Another Mac must separately configure its connection to the terminal's machine.

## Development

Node.js 22+ and Python 3.9+ are needed for local checks. There are no npm dependencies.

```sh
python3 scripts/check.py           # structure, syntax, shared copies, JS/Python tests
python3 scripts/check.py --native  # also check all seven mods in the installed Herdr runtime
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for module ownership and shared-code rules, [RECIPE.md](RECIPE.md) for the layout contract, and the [release checklist](docs/release-checklist.md) for remaining manual validation. The version and mod manifest live in [package.json](package.json); `private: true` prevents accidental npm publication; the GitHub repository is public.

## Limits

- Transcript adapters currently support Claude Code, Codex, and Antigravity (Agy). Other agents, including Grok, need an adapter.
- Existing Codex terminals may require `/status` to establish identity. Chat does not choose the newest log as a substitute for identity.
- Queue state is local to this Chat client. Automatic delivery requires Herdr running; other clients have separate queues.
- File previews are read-only and refresh on request. Diff is the historical patch recorded in the transcript; File is current disk content. Source previews stop at 400,000 characters; binary image previews are limited to 5 MiB and can be opened in the zoom window. Line references are displayed in the path but do not yet move the code editor cursor.
- Native terminal drawing, scrollback and multi-client TUI behavior belong to Herdr App/Core; this layout cannot replace their renderer.

## Attribution

Original Herdr Chat by naruse, under [MIT](LICENSE). Catppuccin palettes retain their [MIT notice](docs/CATPPUCCIN-LICENSE). Earlier screenshots and documentation are preserved in the [historical README archive](docs/upstream-original.md), rather than presented as the current UI. Changes in this development version are listed in [CHANGELOG.md](CHANGELOG.md).
