<div align="center">

# Skill Switchboard

_Maintain SKILL.md agent skills in Obsidian. Distribute managed copies to local AI agents._

**English** | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md)

<a href="https://community.obsidian.md/plugins/skill-switchboard"><img src="img/open-in-obsidian-button.svg" alt="Open Skill Switchboard in Obsidian" width="150"></a>

<p>
  <img src="https://img.shields.io/github/v/release/ouatis/obsidian-skill-switchboard?style=flat-square&label=version&color=ad3e32" alt="Latest release">
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=$.skill-switchboard.downloads&style=flat-square&logo=obsidian&logoColor=white&label=downloads&color=d0a85c&cacheSeconds=3600" alt="Gallery downloads">
  <img src="https://img.shields.io/github/license/ouatis/obsidian-skill-switchboard?style=flat-square&label=license&color=2f6754" alt="MIT License">
  <a href="https://community.obsidian.md/plugins/skill-switchboard"><img src="https://img.shields.io/badge/Obsidian-1.8.7%2B-d0a85c?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 1.8.7 or newer"></a>
</p>

</div>

![Skill Switchboard: one source sheet wired to three target sheets, one connection pending. Concept illustration, not a plugin screenshot.](img/cover.svg)

Skill Switchboard is an Obsidian desktop plugin for maintaining one canonical skill source in your synced vault and distributing complete local packages to this computer's agents. Your existing vault sync moves the source between computers; Switchboard handles local files only — no cloud service, no network requests, and no telemetry. All reads and writes stay inside configured folders (your skill source, agent target folders, `<plugin>/snapshots/`, and machine-local state under `~/.skill-switchboard/`).

Open it from the ribbon icon or the **Open switchboard** command. It opens in the main area; move it to a sidebar and it stays there. The page is a wiring board: your source in the middle, each agent around it, coloured by the last check. Click an agent, or its name in the list under the board, to see its path, what **Repair all** would change, and the check output; click again or press Esc to close it. Settings live under **Settings → Community plugins → Skill Switchboard**. The interface follows your Obsidian theme and language: Simplified Chinese when Obsidian is in Chinese, English otherwise.

## Install

Available in the Obsidian community plugin store: enable community plugins, then **Settings → Community plugins → Browse** and search for **Skill Switchboard** (Obsidian 1.8.7 or newer on desktop).
Or skip the search and [open it in Obsidian](obsidian://show-plugin?id=skill-switchboard).

Manual install: download `main.js`, `manifest.json`, and `styles.css` from the [releases page](https://github.com/ouatis/obsidian-skill-switchboard/releases), place them in `<vault>/.obsidian/plugins/skill-switchboard/`, and enable the plugin.

## Quick start

1. Keep standard `<skill>/SKILL.md` directories (containing `name`, `description`, and any `references/`, `scripts/`, or `assets/`) inside a vault folder such as `skills/` — no manifest required. Already have skills in local agent directories? Run **Import skills from local agents** (or **Import local skills** in settings, or on the switchboard while the source is empty) to copy selected packages into the source once without overwriting existing files.
2. Select that folder under **Distribution source** on each computer.
3. Add local targets under **Runtime targets** (or click **Detect existing targets**). Built-in support covers Claude Code, Codex, Cursor, Gemini CLI, Hermes, WorkBuddy, OpenCode, Antigravity, current DSH directory packages, and **Custom (standard `SKILL.md`)** for any off-vault folder (such as `~/.agents/skills` or project folders like `~/code/my-app/.claude/skills`). Use **Filter skills** on any target to include or exclude specific skills per destination without writing a manifest.
4. Checks are read-only and run on their own: when the switchboard opens, after the source or settings change, and every five minutes (**Refresh and check** runs one now). When a check finds a difference, **Repair all** appears. It lists every change for one confirmation, and an agent's details preview each copy it would overwrite, down to `SKILL.md` line diffs.

## How distribution stays safe

- **One-way complete copies**: Installs the full `SKILL.md` body and required local files (preserving existing `agents/openai.yaml` for Codex). Local agent edits never write back to Obsidian, and unlisted skills stay untouched. Copying files does not install runtimes or dependencies, change permissions, or prove an active session loaded a skill.
- **Snapshots before overwrite or removal**: Every displaced or retired tree is copied to `<plugin>/snapshots/` first (keeping the 5 newest per skill); **Restore the latest skill snapshot** restores the latest copy after confirmation.
- **Retiring removed skills**: When a skill leaves the source (or is excluded by a target filter), **Repair all** removes unchanged copies tracked in the install ledger, snapshotting each one first; its confirmation says how many. Copies edited locally or written by hand are reported and kept.
- **Optional automatic distribution**: Off by default; authorized once per computer. Waits for a two-second quiet window and a second matching source snapshot before updating, never retires copies automatically, and revokes consent whenever the source, manifest, enabled targets, resolved paths, or skill filters change.
- **Atomic swaps and strict boundaries**: Each package is staged and verified beside its destination before swapping, restoring the displaced copy if a swap fails. Targets must stay outside the vault and cannot overlap the source; symlinks and missing resources block only the affected skill without hiding partial failures.

## Advanced: manifests, external packages & local state

- **Optional `skills-manifest.json`**: Still supported for legacy Markdown cards (`shared_file`, relative local reference closures, and `package_path` bundles) and per-runtime adapter metadata. Obsidian `[[wikilinks]]` remain vault context and are not copied into packages; an explicitly configured missing manifest fails rather than falling back.
- **External `package_id` toolkits**: Mapped per computer in `~/.skill-switchboard/packages.json` with optional schema-v1 SHA-256 inventory verification; never copied into agent folders or synced by Obsidian Sync.
- **Machine-local wiring & status**: Sources, targets, per-target skill filters, and automation consent are stored locally per vault checkout in `~/.skill-switchboard/vaults/<vault-id>/settings.json` (only UI preferences sync). Local check/repair diagnostics are stored beside it in `~/.skill-switchboard/vaults/<vault-id>/status.json` (outside the synced vault).

Created by [@ouatis](https://github.com/ouatis).

## License

[MIT](LICENSE). Ribbon icon from [Phosphor Icons](https://phosphoricons.com) (MIT); third-party notices live in [NOTICE.md](NOTICE.md).

## Desk Series

Part of SigiL's **Desk Series** — quiet instruments built under [Desk over panel](https://ouatis.com/2026/11/desk-over-panel/). Each tool does one job and works independently.

[Scriptorium](https://github.com/ouatis/obsidian-scriptorium) (Obsidian reading & writing theme) · [SIGIL](https://github.com/ouatis/hugo-theme-sigil) (Minimal Hugo theme) · [Desk Lamp](https://github.com/ouatis/obsidian-desklamp) (Obsidian focus-mode plugin) · [Faircopy](https://github.com/ouatis/obsidian-qinggao) (Obsidian CJK Markdown formatting plugin) · [Collate](https://github.com/ouatis/obsidian-bigao) (Obsidian side-by-side diff & merge plugin) · [All projects](https://ouatis.com/en/projects/) · [hi@ouatis.com](mailto:hi@ouatis.com)
