# Changelog

All notable changes to Brokspace for VS Code. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.21.1] - 2026-12-21

### Fixed

- **The Obsidian on another machine form no longer says the shard is unreleased** ([#261](https://github.com/brokspace/vscode/issues/261)). Its warning that the shard "is not released yet and has been tested against a fake server only" is replaced by a note that the shard is on the Shard Hub as `brokspace/brok-obsidian` and that the Obsidian plugin 0.2.0 needs brok 0.38.0 or newer.
- **The Editor CI jobs no longer fail on and off.** The `whats_new` phase of `test/editor/drive.py` closed the changelog preview with Control+w from inside its webview, which left the keyboard focus in the removed frame, so the next command palette never opened ("the run finished" timed out on `.quick-input-widget`). It now closes the tab with its button and gives the focus back to the workbench. The `brok_yml` integrations check also waits for the form to reload after Undo before writing brok.yml elsewhere, so that reload no longer takes the outside change as its own and hides the banner. Quick Open (Control+p) now first takes the focus back from a webview, since the keys typed after a click inside one could miss it and the next phase timed out waiting for an editor.

## [0.21.0] - 2026-12-19

### Added

- **Review findings in the editor and a step-by-step pull request review** ([#248](https://github.com/brokspace/vscode/issues/248)): `/pr` (or `/pr 123`, or **Brokspace: Review the Pull Request of This Branch**) finds the pull request of the checked-out branch with `gh pr view --json` (GitHub's API for a public repository when `gh` is missing), runs `brok review --report --base=origin/<base>` (deterministic: no model, no network) and draws the review in the Assistant: a summary with counts and progress, the finding in focus with **Go to Code**, **Compare with Diff**, **Ask for a Fix**, **Dismiss**/**Restore**, **Comment on PR** and Previous/Next, and all findings by file to jump to. Findings are highlighted on their lines (by severity, with an overview ruler mark), and their hover explains them and offers the same actions. **Compare with Diff** opens the file against the merge base of the review. **Comment on PR** asks first, then posts an inline comment on the head commit (`gh api .../pulls/N/comments`), or a pull request comment for a finding without a line; it is offered only when `gh` is signed in. **Brokspace: Show Review Findings in the Editor** reviews your uncommitted changes the same way, with **Next/Previous Review Finding** and **Clear Review Findings**. A pull request on another branch than the checked-out one is refused with the `gh pr checkout` command. English and Brazilian Portuguese. The `pr_review` phase of `test/editor/drive.py` checks it in a real editor with a stand-in `gh`.

### Changed

- **Windsurf is now called Devin Desktop** ([#247](https://github.com/brokspace/vscode/issues/247)) in the README, the agent guide and the PR template. Install links for the editor still use its `windsurf://` scheme, so links made for Windsurf keep working.

### Fixed

- **What's New showed "CHANGELOG.md cannot be found"** ([#246](https://github.com/brokspace/vscode/issues/246)): `vsce package` stores the changelog as `changelog.md`, and the command asked for `CHANGELOG.md`, which a case-sensitive file system (Linux) does not have. The changelog is now found whatever its case, and the release notes on GitHub open when it is missing. The `whats_new` phase of `test/editor/drive.py` checks it in a real editor.

## [0.20.0] - 2026-12-18

### Added

- **Vote on a shard after installing it** ([brokspace/brok#600](https://github.com/brokspace/brok/issues/600)): when brok's `installed` event says `canVote: true` (it reported the install to the Hub and kept a voting receipt), the "installed" notification offers **Vote Up** and **Vote Down**, which run `brok shard vote namespace/name@X.Y.Z up|down --json`; the result shows the version's counts and offers **Take Vote Back** (`none`). Nothing is sent without a click, the receipt never passes through the extension, and an older brok (no `canVote`) shows no vote buttons.

## [0.19.0] - 2026-12-18

### Added

- **Context panel: what a Context Pack holds and why, before it is sent** ([#238](https://github.com/brokspace/vscode/issues/238)): the pack attached to the Assistant lists each item with its reason chips (`why`), and marks `pocket shard/name@version`, `stale` and `dropped`; the installed Pocket Contexts that apply to the workspace show what the pack took of each. Pin an item to the top or drop it (buttons with accessible names, Enter or Space); the prompt then carries the kept items in the order shown, quoted as data, and brok's own text is sent unchanged while nothing is pinned or dropped. **Copy the pack** puts that text on the clipboard. The new setting `brokspace.pack.compareEngines` (off by default; the graph engine stays opt-in) builds the graph engine's pack beside the lexical one that is sent, marking what only it found. A brok without `brok pack --engine` gets its only pack and a note saying so; one whose pack has no item text shows the items without pin and drop and says why. Only `brok pack --json [--engine]` is used; no network. The `context_panel` phase of `test/editor/drive.py` checks it in a real editor.
- **Context panel: every installed pocket, active or not, and its sources** ([#238](https://github.com/brokspace/vscode/issues/238)): with a brok that has `brok shard list --json`, the panel lists all installed Pocket Contexts, marks each `active` or `inactive` with brok's reasons (`applies_to`, `pack.pockets.disabled`), and **Sources** opens its `POCKET.md` or an item file. An older brok shows the pockets the pack used, with a note.
- **Install links for Pocket Contexts** ([brokspace/brok#646](https://github.com/brokspace/brok/pull/646), ADR 0041): links with `type=context` are accepted (test vectors added), and the consent screen lists the `pockets` that brok's consent event sends. Each line gives the pocket's items, estimated tokens, budget, what it applies to, and that it stays in this workspace with no process. A brok that sends no pockets shows nothing new.

## [0.18.0] - 2026-12-15

### Added

- **Quarantined versions are explained, not a generic failure** ([#233](https://github.com/brokspace/vscode/issues/233)): when brok refuses a Hub install because the package or the version is quarantined (the `moderated` error of `--consent-stdio`, [ADR 0042](https://github.com/brokspace/brok/blob/main/docs/adr/0042-quarantined-packages-need-an-explicit-acknowledgement.md)), the editor shows a short dialog: the version is under moderator review, nothing was installed, Brokspace cannot install it and the risk cannot be accepted in the editor, and the exact command for a terminal, `brok shard install namespace/name@X.Y.Z --allow-quarantined`, with **Copy command** and **Open the Docs** buttons. The extension never passes `--allow-quarantined` (a unit test fails if it does; brok treats it with `--consent-stdio` as a usage error), and shows the command only for the package that was asked for, with the name and version checked as a coordinate. A blocked version, a suspended or delisted package and any other `moderated` refusal stay a plain error with no command. English and Brazilian Portuguese. The stand-in Hub of `test/editor` has quarantined, quarantined-package and blocked packages, and the `one_click` phase of `drive.py` checks the dialog, the copied text, Escape and that nothing is installed.

### Changed

- **CI drives installing from a Hub link against brok 0.29.0** ([#232](https://github.com/brokspace/vscode/issues/232)): the editor job pinned brok v0.24.0, which has no `--consent-stdio`, so the `one_click` phase of `test/editor/drive.py` only skipped there. The job now downloads brok v0.29.0 (the pin carries the SHA-256 of the release's `brok-linux-x86_64.sha256`) and runs a second pass, `BROKSPACE_ONLY=one_click`, on the oldest and the current VS Code. With `BROKSPACE_REQUIRE_CONSENT_STDIO=1` (set in CI) a brok without the flag fails the phase instead of skipping it. The phase passes against brok 0.29.0 with no change to the checks.

## [0.17.0] - 2026-12-14

### Added

- **README: installing a shard** ([#223](https://github.com/brokspace/vscode/issues/223)): what the consent screen shows, which buttons install and which never do, what a digest and a verdict do not prove, what happens with a link in Restricted Mode, and which editors were tested.
- **Installing from a link, driven in a real editor** ([#222](https://github.com/brokspace/vscode/issues/222)): `test/editor/drive.py` has a `one_click` phase (`BROKSPACE_ONLY=one_click`, not part of the default run, with a stand-in Hub in `test/editor/fakehub.py`) that opens `vscode://brokspace.brokspace/install?...` links with `code --open-url` and checks the consent screen: the allowed, warn, deny, widened-permissions and hostile-text packages, Enter and Escape installing nothing, a second link dropped while one waits, malformed links, and the Install from the Hub command. It needs a brok that has `--consent-stdio` and says so when it has none (the brok that CI downloads is older, so there it only skips). The first run in a real editor found two defects, fixed in the consent screen (a default button that installed on Enter, and a dialog that did not fit VS Code 1.94).
- **Every shard install shows the consent screen** ([#221](https://github.com/brokspace/vscode/issues/221)): **Brokspace: Install Shard**, the install button of the Shard Hub tab, the Integrations forms and the **Install brok-agent** step of the next-step list no longer ask a generic "a shard runs on your machine" question and then approve everything with `brok shard install --yes`. They go through the same flow and the same screen as a link (a Hub package, a git URL or a folder), with what brok verified, and nothing is installed without a click on it. A unit test fails if an argument list of `shard install` in the extension has `--yes`. This needs a brok with `--consent-stdio` (0.29.0); an older brok is told to run `brok upgrade`, and the extension does not fall back to `--yes`. The other `--yes` calls (`init`, `setup agents`, `link add`, `skill import`, `bug`) are not shard installs and are unchanged.
- **The consent screen for Hub installs** ([#220](https://github.com/brokspace/vscode/issues/220)): a link, **Install from the Hub...** and every other shard install now run `brok shard install ... --consent-stdio` as a subprocess (an argument list, never a shell; the workspace folder is its working directory) and show a native dialog built from what brok verified, not from the link: the package and version, the workspace folder, the publisher (verified, trusted, official, first in this workspace), the verdict with its reasons (a `warn` says "not verified", never "safe"), the evidence, the permissions with what an update added marked, the sandbox in brok's words (and that macOS and Windows show permissions without enforcing them), the digests, whether the link was pinned, and the Hub address and where it came from when it is not the default. **Do Not Install** is the default button (Enter, Escape and Cancel install nothing; found in a real editor, where Enter chose the first button), the dialog is a short version that fits VS Code 1.94 (the full text is in the Brokspace output, and a package that asks for more than a dialog can show is refused), and nothing installs without a click: a `warn` needs its own **Install unverified** button, more permissions than you approved need a second, separate confirmation, `deny` and a moderated package have no install button, and there is no "don't ask again". Text from the publisher or the Hub is labelled, cut, and shown with control and bidirectional characters replaced. The extension never passes `--yes`, `--force`, `--allow-unverified`, `--allow-build`, `--accept-permission-changes`, `--hub` or `--tag` on this path, and a brok that answers about another package than the one asked for, or breaks the protocol (bad JSON, extra or out-of-order events, silence), gets nothing approved. Installing a version that is already installed is refused. The protocol, the consent model and the screen are covered by unit tests, including a scripted brok.
- **Install links and "Install from the Hub..."**: the extension handles `vscode://brokspace.brokspace/install?...` links (activating on `onUri`, so a link that arrives first is not lost) and has a command, **Brokspace: Install from the Hub...**, for `namespace/name[@version]`. Both end in the same typed request, which goes through the strict parser and then a pre-flight with no side effects: the workspace must be trusted (VS Code disables the extension in Restricted Mode, so a link does nothing there; the check is kept in case that changes), a folder must be open (one is asked for in a multi-root window), brok must be found, set up and new enough for `brok shard install --consent-stdio` (0.29.0; detected from its `--help`, the extension never falls back to `--yes`, and an older brok is told to run `brok upgrade`), and an `integration` link says integrations are not installed from links yet. One request is pending at a time: links that arrive meanwhile are dropped with a message, nothing is remembered. A link only ever opens a screen ([#219](https://github.com/brokspace/vscode/issues/219)).
- The strict parser for the Hub's install link (`src/core/install-link.ts`), the first step of one-click install from the Hub ([ADR 0041](https://github.com/brokspace/brok/blob/staging/docs/adr/0041-one-click-install-deep-link-and-editor-consent.md)). It reads `vscode://brokspace.brokspace/install?...` (and the canonical `brokspace://install?...`) and refuses everything unusual: unknown or repeated keys, `latest`, ranges and build metadata, an upper case digest, a link over 512 bytes, a fragment, a user name, a port, another host or path, a double percent encoding and `+`. Nothing uses it yet, so nothing changes in the editor; the test vectors are one JSON file (`test/fixture/install-links.json`) other parsers can reuse ([#218](https://github.com/brokspace/vscode/issues/218)).

## [0.16.0] - 2026-12-11

### Changed

- The pull request template asks for `Closes #<issue-number>` and for an approved issue (`ready-for-agent`, `ready-for-human`, `help wanted` or `good first issue`) within [SCOPE.md](https://github.com/brokspace/brok/blob/main/SCOPE.md); see [Pull requests start with an issue](https://github.com/brokspace/.github/blob/main/CONTRIBUTING.md#pull-requests-start-with-an-issue).
- CI: the `Issue first` check (`issue / check`, not required) and its report. A pull request from a fork without a linked, approved issue fails the check, gets the `needs-issue` label and one comment; bots, release automation and maintainers are not checked ([brokspace/.github#41](https://github.com/brokspace/.github/issues/41)).
- Code owners: `.github/CODEOWNERS` now lists the `@brokspace/maintainers` team next to `@paulowdev`, with explicit rules for the sensitive paths. Advisory only: no ruleset requires code owner review ([brokspace/vscode#214](https://github.com/brokspace/vscode/issues/214)).

### Added

- **Search store: a vector server**. **Settings > Search and index > Advanced: search store** offers **Vector server (Qdrant)** when your brok has `brok store` (brokspace/brok#368): the address of a server you run and the name of the environment variable that holds its key. The form connects it with `brok store connect` and sets `index.store` with `brok config set`; the extension never writes `brok.yml` itself, and the address is kept in brok's user settings, not in the file. The preview shows the commands and sends nothing, an address with `http://` on another machine, with a user name or password, or a key typed for the variable's name is refused (and never repeated), and no key is shown, stored in VS Code settings or logged. The section shows the server, the variable's name, how many vectors it acknowledged and whether it is reachable, and **Test connection** runs the check of `brok doctor`. Switching to or from a server needs no rebuild, so none is offered. A brok without `brok store` does not offer it and works as before; people who never open the section see nothing new. English and Brazilian Portuguese ([#141](https://github.com/brokspace/vscode/issues/141)).
- **Integrations**: a view below Quick Skills (**Brokspace: Show Integrations**, also in an editor tab) with smart forms for **Obsidian** (a vault on this machine, or a remote vault mirrored by the `brok-obsidian` shard) and **Index sync** (S3, Cloudflare R2, MinIO or another S3-compatible endpoint). A form shows only the fields that apply, checks them as you type (and brok checks them again), and shows a diff of `brok.yml` and the brok commands before it writes. It writes through `brok config` and `brok setup sync`, keeps the comments and order of your file, refuses to overwrite a `brok.yml` changed outside the form, restores it when brok refuses a step, and offers **Undo**. Keys are never stored: credentials fields hold the name of an environment variable and say whether it is set in the editor, never its value, and a key pasted by mistake is refused. When a change needs approval, the extension shows what `brok trust` asks, word for word, and opens a terminal for the answer; it never approves. Index sync adds **Check status** and **Dry run push / pull**, with a real push or pull offered only after a dry run and after a confirmation, with progress and a cancel. A brok that lacks a field or `brok sync` is told so and the rest keeps working. English and Brazilian Portuguese ([#204](https://github.com/brokspace/vscode/issues/204)).
- **Search store**: **Settings > Search and index > Advanced: search store**, folded until you open it, shows which store holds each part of the index (`index.store`), its size, whether the approximate vector index is in use, and the stores your brok was built with, from `brok status --json`. It warns when a large index is searched exactly and when part of it was made with LanceDB. The store, `index.ann` and `index.ann_threshold` are changed with the same safe form as Integrations (a preview of `brok.yml`, comments kept, undo, brok validates), and a change that needs a rebuild says so and offers **Rebuild Index…** behind a confirmation, never starting it silently. **Check the index** lists the index checks of `brok doctor`. A brok without `index.ann` is told so and the store can still be changed.

- **Token Usage**: a view in the side bar (below Brok Agents) and a status bar item show, as answers happen, the tokens your models used today and in this session, a per-day chart of the last 7 or 30 days, and a breakdown per model with the latest answers. The chat shows the tokens of each answer next to the model's name. Numbers come from `brok usage` (counts only, kept on your machine; also the answers you start from a terminal), refreshed within seconds of an answer ending. A model that reports no tokens (agent CLIs) shows "tokens not reported", never zero. There are no built-in prices: add yours in `brokspace.usage.prices` and a cost appears, marked as an estimate, only for models with a price. Optional daily limits (`brokspace.usage.dailyTokenLimit`, `dailyCostLimit`, off by default) warn once a day and block nothing; `brokspace.usage.statusBar` turns the item off. Works with a brok that has `brok usage` (brokspace/brok#521); an older brok is told to update and nothing else changes. English and Brazilian Portuguese ([#203](https://github.com/brokspace/vscode/issues/203)).

## [0.15.0] - 2026-12-09

### Added

- **`#shard`** in the message box runs a Quick Skill of an installed shard, like `/skill`, with autocomplete: `#name` for the shard, `#name/skill` when it has several, then the task. Before you send, **Run with** picks the model for that run only, among your configured models (agent CLIs, hosted APIs and local servers); it says where the question goes, and that the model only answers: it edits no files and runs no commands. Your default model and `brok.yml` are not changed, and brok's approvals apply as for any question (`brok trust`). Running a shard with an agent CLI needs brok 0.23.0 or newer, which keeps the CLI out of the repository with its tools off. Only installed, enabled shards with Quick Skills are listed, not brok's own `brok-agent`. Other messages that start with `#` (a heading, `#12`, a name no shard has) are sent as written, and `\#name` sends a shard's name as text.

### Changed

- The README shows release, license and compatibility badges under the tagline, and ends with a short note inviting a star on GitHub.
- The README is rewritten for someone new (install, first question, what needs a model, one example per feature), with new pictures taken in a real editor.
- Plainer wording in the extension: "model" instead of "LLM" in messages and buttons, "coding agents" everywhere, shorter descriptions of the settings, and clearer welcome texts.
- The editor tests in CI drive brok 0.24.0, so the checks of levels and of Engineering Knowledge run there.
- A **level selector** next to **+** in the message box. It always names the level in effect (**Default**, **Guided**, **Copilot** or **Autonomous**, with its focus), and its menu says how each level works and what a level never changes. Picking one stores it for this workspace (`brok level`) and replaces a `/level` of the conversation; **Default** says when your own default still applies and offers to remove it. It follows `/level` and `brok level set` in a terminal, opens on the level in effect, works by keyboard, says a change to a screen reader, and in a narrow side bar the model moves to a line of its own instead of disappearing. It replaces the level menu that sat next to the model and showed only an icon with no level set.

### Fixed

- The "Navigation" picture under "A look at it" in the README of 0.14.0 showed as a broken image on the Marketplace page, because the file had been removed from the repository. It is back.
- After a search, the Assistant showed the end of the list of results, so the best result and the question were off-screen and you had to scroll up to find them. A finished search now shows from its question and first result, in a narrow side bar as in a wide one; scroll down for the rest. Answers still follow the end of the conversation. The focus stays in the message box, and the number of results is announced as before.

### Security

- A notification showed `[label](command:...)` in brok's output or a repository's text as a link, and a click ran the command. The error of a failed Start, Stop or Restart repeats the names in the repository's `brok.yml`, so a crafted name could become a button that runs a task of the repository or types into an open terminal. Every notification now goes through one place that takes links out of the text (GHSA-4q7j-r99c-p43q).
- The earlier turns of a conversation were handed to brok in a world readable file in the system temp folder, which other users of a shared machine could read while the answer was made. They now go to a private folder (0700) in a file only you can read (GHSA-gq74-p593-h456).

## [0.14.0] - 2026-12-09

### Added

- **Engineering Knowledge** in the editor ([#142](https://github.com/brokspace/vscode/issues/142)). It needs a brok newer than 0.23.0, which is not released yet; with an older one, Settings > Memory says so once and the rest stays as before. Settings > Memory shows each memory's status (stale, needs review, superseded and so on) and whether it is a suggestion, and **Details** lists its evidence as found, changed, moved, missing or not checked; a file or lines inside the workspace open from there. **Decisions** lists and searches decisions, from memories and ADR files, with what each replaces and relates to. **Review** lists what may be out of date and the suggestions an agent wrote: **Confirm** first opens the whole memory as plain text and records nothing unless you pick Confirm and the memory is still what you read; **Dismiss** asks first and silences only the reasons it showed, on this machine. **Context Pack** (`@pack`, the **+** menu, or **Brokspace: Build Context for a Task**) attaches the code, decisions and risks that bear on a task to your question, with what is in it, the state of the index and brok's notes. New commands **Brokspace: Show Engineering Decisions** and **Brokspace: Review Memories**. Everything comes from `brok memory ... --json` and `brok pack --json`; turn it off with `brokspace.engineeringKnowledge.enabled`.

### Changed

- Settings > Coding agents > **Shards** picks a shard's model from every model you have, not only the entries of AI Models ([#172](https://github.com/brokspace/vscode/issues/172)). The dropdown is grouped by provider: what each server lists (the models installed in Ollama or LM Studio, the ones a hosted API reports), the names brok suggests for each agent CLI and its own default, and the agent CLIs brok detects that are not added yet. Each model says where it runs (local, CLI, cloud or remote). Picking one with no entry adds a copy of its provider with that model to `llm.providers`, under a new name: no existing entry is changed or renamed and the default model stays. Anything that sends the shard's questions off this machine (an agent CLI, a server elsewhere, an Ollama cloud model, or going back to such a default) asks first and says where they go, also for a model that was already configured. The lists load one provider at a time without holding back the page; a provider that does not answer, lists nothing or waits for `brok trust` says so and offers only what is configured; a long list has a filter; embedding and reranking models are left out. As before, there is a dropdown only where it has an effect: it needs a brok that accepts `llm.roles` `shard:<name>` (not released yet), a brok-agent newer than 0.10.0 and a shard that asks a model.

### Fixed

- A word with no spaces, such as a long path or the name in an error, wraps in the conversation instead of being cut off in a narrow side bar ([#167](https://github.com/brokspace/vscode/issues/167)).

## [0.13.0] - 2026-12-08

### Added

- Settings > Coding agents > **Shards** offers agent CLIs as the model of a shard ([#172](https://github.com/brokspace/vscode/issues/172)). The picker lists the models of AI Models, marked **CLI** or **local**, with Ollama (else the first local model) first, and the agent CLIs brok detects that are not added yet; picking one of those asks first, says that the shard's questions and the retrieved code go to that CLI's provider, adds it with `brok setup llm --cli` and keeps your default model. A shard keeps the default model until you pick one: when the default is not on this machine the local model is offered, never applied on its own. A CLI that waits for `brok trust` or is not logged in says so. A picker only shows where it has an effect: it needs a brok that accepts `llm.roles` `shard:<name>` and a brok-agent newer than 0.10.0 (neither is released yet; with brok 0.21 and older the page says what is missing instead of offering a choice brok refuses), and a shard that publishes `agent:ask` or `agent:run`. A model left in `brok.yml` where it has no effect is shown with **Remove**. Everything comes from brok's output; no CLI's files are read.

- Help while editing **`brok.yml`** ([#152](https://github.com/brokspace/vscode/issues/152)). brok's schema for the file now ships with the extension and is registered for `brok.yml` (`yamlValidation`), so a YAML extension such as Red Hat's checks it and completes its keys offline; a file with a `# yaml-language-server: $schema=` first line, as newer brok writes, uses that address instead. With or without one, Brokspace completes what a schema cannot list: the file's providers for `llm.default` and `llm.roles`, only providers on this machine for `llm.fallback`, agent CLIs for `command`, role names, installed shards and, for a local model server or an agent CLI of this workspace, the models brok lists (typing never contacts a hosted API; Settings > AI Models lists those). Without a YAML extension the fixed values of the schema (`kind`, `device`, `store`, true or false) are completed too. A provider name that does not exist, a fallback that is not on this machine or is listed twice, and an unknown role are underlined, in English and Brazilian Portuguese.

- Settings > AI Models now has CLI-based and API-based models ([#150](https://github.com/brokspace/vscode/issues/150)). **CLI-based models** lists the agent CLIs brok detects (Claude Code, Codex, Gemini CLI, Qwen Code), or one you point to, with their version and a model to start with; it says that a CLI sends your questions and the retrieved code to its own provider, and it refuses to replace an API model that already has the CLI's name. **Add** or **Add as default** makes one a provider through `brok setup llm --cli` (only a CLI you picked yourself is pinned to its path, one found on PATH stays on PATH), and **Log in…** opens the CLI's own login in one terminal per CLI, built from the provider's configuration and a fixed list, from the configured path: neither brok nor the extension reads its credentials. A CLI that runs on its own default model counts as a model everywhere (the status bar, the model menu, the Overview tile and the Assistant, which asks it instead of answering from the index). **API-based models** keep the base URL and API key variable; the model is a list of what the server reports (or brok suggests) that stays complete once a model is set, with **Custom…** to type any other name, and a plain field with an older brok. **Check Connection** checks every configured model at once and shows each one's status and latency, announced once to a screen reader; an agent CLI is only found, never started, so it says its login is not verified; a change to a model clears the earlier result. The **Default model** picker can be filtered and recommends Ollama, or else the first local server; **Fallback** lists only models on this machine (loopback addresses, as brok decides) and **Roles** sets `llm.roles`, and both keep showing a value brok holds that the list would not offer. A model that brok refuses to remove says why. Everything comes from brok's JSON output (`brok llm models|check --json`, `brok setup llm --detect --json`).

- A **Shard Hub** tab after History lists the shards installed in this workspace ([#162](https://github.com/brokspace/vscode/issues/162)). Each shard shows its version, description and state (Enabled, Disabled, Quick Skills only, or Program missing), with **Details** (authors, license, source, program, Quick Skills and what it is allowed to do, with network, programs and writes marked), **Disable** or **Enable** (`shards.<name>.enabled` in `brok.yml`, with an offer to restart Brokspace) and **Remove** (asks first; the shard that ships with brok cannot be removed). **Install from a folder** takes a path or **Browse…**, shows the shard's name, version and permissions from its `shard.json` before anything is installed or run, then asks to confirm. The online catalog is a placeholder marked **Coming soon**: this tab sends nothing to the network. New command **Brokspace: Show the Shard Hub**; an editor with no side bar focuses the Shards view instead. The list is named "Installed in this workspace" because brok keeps shards per workspace. The tab reads the list from `brok status --json` (brok has no `brok shard list --json`). A `shard.json` with the wrong types (an object where text belongs, say) is shown as far as it can be read and never blanks the side bar, a file over 256 KB is not read, editing the path removes the old preview at once so **Install** only installs what the field shows, **Disable** asks first for the shard that ships with brok, and Details are read again each time the tab opens. Each button names its shard for a screen reader ("Remove my-shard"), marked permissions say "Warning:", and installing, removing and switching a shard on or off are announced.

- Settings > Coding agents now shows live status instead of one-shot buttons ([#163](https://github.com/brokspace/vscode/issues/163)). **MCP Server** shows whether coding agents can start `brok mcp` here and lists the MCP servers the workspace declares (remote ones are never contacted). **Connect Coding Agents** lists Claude Code, Cursor, VS Code / Copilot, Codex and the shared `.agents` folder with their state, and connects or disconnects each one; for Codex it shows the entry to add or remove by hand. **Export Quick Skills to Coding Agents** shows each agent's folder (change, reset, or add a custom agent in `skills.export`), a progress bar and where the Quick Skills went, and asks before writing to a folder outside the workspace. **Shards** picks a model per shard from AI Models (`llm.roles` `shard:<name>`) and says when brok does not support it yet. Everything comes from brok's JSON output (brok with `setup agents --status`); no other tool's files are read. With no folder open these actions ask for one instead of writing in the editor's own directory, **Disconnect** names the MCP entry and Quick Skills it removes and asks first, an export that hangs or outlives the window is stopped, and a brok without `setup agents --status` is named instead of showing its usage text.

- **Brok Agents** ([#151](https://github.com/brokspace/vscode/issues/151)): a section of the sidebar and a page in an editor tab to run, follow and manage agents in the background. Start an agent with a name, a question and one Quick Skill or an ordered list of them (each Quick Skill is a step); it runs in brok-agent, and the page shows it as it goes: filters by state on the left (running, queued, paused, done, failed, stopped), the list of agents with their state, step and time, and for the one you pick its steps as a timeline with durations, the facts (model, tokens, passages read), the result, and a log. **Pause**, **Resume** and **Stop** work from the page and from the sidebar list. At most N agents work at once and the others wait in the queue, shown as waiting with their place; N is **Settings > Brok Agents > Agents at once** (`agents.max_concurrent` of brok-agent, 2 unless you set it, with a button to use this machine's thread count). The same Settings section sets which messages you get (`brokspace.notifications.steps`: none, failures only, or every step) and the model new agents ask (`brokspace.agents.provider`). With brok 0.22 or newer the page also lists the answers of the Assistant and the command line, which brok announces on the bus (they cannot be paused or stopped). It says plainly when brok is stopped (with a **Start Brokspace** button), brok-agent is missing, or it is older than 0.10.0, which is the first with named runs. The page lays out the list and the detail in the spirit of agentsview (MIT), with no code or text taken from it.

- The **Assistant understands and tracks Brok Agents** ([#164](https://github.com/brokspace/vscode/issues/164)). While agents run, a compact **strip** under the Assistant's header counts them ("2 running · 1 queued · 1 paused") and shows, for up to three, the name, the step or Quick Skill each is at (or its place in the queue) and **Pause**/**Resume** and **Stop** buttons named after the agent; **Open Brok Agents** and **Ask about these agents** sit beside the count, and a name opens that run in the Brok Agents page. It takes no room while nothing runs. **`/agent [+skill ...] <task>`** starts a named agent from the conversation (leading `+name` words are Quick Skills to follow in order, completed from the popup; typing the command is the approval, recorded as a step) and **`/agents [name]`** shows the runs: each is a live card with its state, progress bar, steps with durations, error, and, when done, its result as Markdown with **Copy result** and **Open in Brok Agents**. **Stop** asks first, in the extension. A screen reader hears a run start, pause, resume, finish, fail or stop once per burst (never every step) from a status region of its own. To ask about the agents, **`@agents`** (or the strip's button) attaches their state, steps, errors and the start of each result as a chip, with secrets hidden and a size limit, like any other context: nothing about the agents is sent to a model unless you attach it, and the commands and the strip never call a model. The strip and the cards read the table Brok Agents already keeps (named runs of brok-agent; the Assistant's own answers are already in the conversation). Empty, stopped, too old and not-yet-connected states are said in words (with **Start Brokspace** when brok is stopped), and everything works from a 170 px side bar to an editor tab.

### Changed

- Settings > AI Models handles `llm.fallback` as an ordered list, which newer brok accepts ([#182](https://github.com/brokspace/vscode/issues/182), brokspace/brok#454). A list written in `brok.yml` is shown in order; a model can be asked earlier, removed or added, and every save writes the whole list, never one name in its place. With one fallback or none, and with an older brok, the picker is as before. The chat, the setting and the README no longer say the fallback is only for quota errors: with a newer brok-agent it also takes over when a model cannot be reached or does not respond in time.
- The **Shards** section of the sidebar is now **Brok Agents** ([#151](https://github.com/brokspace/vscode/issues/151)). Shards are managed in the Shard Hub tab and from Settings, where **Install a Shard…** replaces the old **Manage** button.
- The side bar's tab names turn to icons below 500 px wide (was 380) now that there are five ([#162](https://github.com/brokspace/vscode/issues/162)).
- Searching and asking are one flow in the Assistant, and History is one tab ([#161](https://github.com/brokspace/vscode/issues/161)). The message box has **Auto**, **Ask** and **Search** above it: on Auto the Assistant decides (a question mark, a question word or a sentence of five words or more is answered by your LLM from the index; a few words or an identifier such as `check_session` are searched, and so is everything when no LLM is set up), **Ask** always answers, **Search** always lists what the index finds without the LLM, and the arrow keys, Home and End move between them (the model menu's **Search the index only** switches the box to Search until you pick another route). Search results (up to 20, as the quick pick showed) show their sources with the matching line and, for a linked workspace, its name (a search runs on Enter, not as you type); a turn the Assistant routed offers **Ask instead** or **Search instead**, and Stop ends a search. A slash command (`/search`, `/review`, `/skill`, `/remember`, `/level`) is never rerouted. **Brokspace: Search the Workspace** and **Ask Brokspace** no longer open a quick pick or an input box of their own: they open the Assistant on Search or Ask with the box focused (a one-line selection in the editor is typed in for a search), and both still take the text as a command argument. The old quick pick of search results is gone, with its **Open to the side** button; a result opens at its lines from the Assistant. History lists questions, searches and memories (`/remember`) by session, each session with its counts and first entries, filterable by kind (All, Questions, Searches, Memories) and searchable. History saved by earlier versions is read as it is: nothing is migrated or rewritten, so every entry stays. A search keeps the first line of each result in the saved history (while saving is on), so History can show it. The selected route and kind are outlined in high-contrast themes, and a command that opens the box never replaces words you already typed. In a narrow side bar, History's search box no longer collapses beside **Clear history**, and long titles wrap.

### Fixed

- Settings > AI Models could replace an API model with an agent CLI of the same name when `brok.yml` had changed after the page was drawn (edited by hand, or `brok setup llm` in a terminal): the page still offered **Add**. Opening a Settings section now reads `brok.yml` again, and **Add** checks the file as it is at that moment and refuses.
- Tests: the real-editor check no longer fails at startup with `no workbench` (it never saw a window that opened after it connected), tries the start again with a clean profile and prints diagnostics if a window still does not show, and its Brok Agents phases no longer depend on the runs earlier phases left behind ([#181](https://github.com/brokspace/vscode/issues/181)).
- Settings > Coding agents and AI Models lost part of their layout outside a very narrow side bar: a stylesheet block was left open, so the rules after it (lists of servers and exports, rows, status labels) only applied below 300px. They now apply at every width, and a unit test checks that every webview stylesheet closes its blocks.

## [0.12.0] - 2026-12-06

### Changed

- Skills are now called Quick Skills everywhere in the extension: the view, commands, chat, settings, notifications and the README, in English and Brazilian Portuguese ("Skills rápidas") ([#157](https://github.com/brokspace/vscode/issues/157)). Command ids and the `/skill` chat command are unchanged.
- The Chat view is now the **Assistant**, with its own sparkles-and-speech-bubble icon that follows the theme. The **Tools** menu and the standalone **+** in its header give way to three icons with tooltips and keyboard access: **Getting started**, **Session history** and **New session** ([#158](https://github.com/brokspace/vscode/issues/158)). What the menu held stays in the Command Palette (**Brokspace: Search the Workspace**, **Doctor**, **Focus on Quick Skills View** and the other views, **Open the Assistant in the Editor**) and in Settings (Memory, Linked workspaces, Coding agents). New: **Brokspace: Show Session History**, which opens History even before the side bar was ever shown, and in an editor with no side bar lists the saved conversations in a quick pick. The Getting started checklist now wraps in a very narrow side bar instead of scrolling sideways.
- The side bar is simpler ([#159](https://github.com/brokspace/vscode/issues/159)). The **Overview** and **Memory** views are gone: the workspace at a glance, with Search the workspace, Review my changes and Refresh, is in **Settings > Overview**, and memories are managed in **Settings > Memory** (sessions are stored automatically; **Brokspace: Remember…** and `brok remember` still add one by hand). **Diagnostics** is now its own tab next to Settings, and the **Report a bug** form moved into it. **Link a Workspace**, from the Linked Workspaces button or icon, opens the form in Settings > Linked workspaces in the side bar, scrolled into view with the focus in its first field. **Brokspace: Settings**, **Diagnostics** and **Report a Bug** open the side bar too, and an editor tab only in an editor without one. Every command and keybinding keeps working. The **Ask Brokspace** item and the Running/Stopped toggle of the old Overview are not in Settings > Overview: ask in the Assistant, and start or stop brok with **Brokspace: Start** and **Stop**. Custom keybindings to the generated **Focus on Overview View** or **Focus on Memory View** (`brokspace.overview.focus`, `brokspace.memory.focus`) no longer do anything; bind **Brokspace: Settings** instead.
- The Assistant uses the full width it is given ([#160](https://github.com/brokspace/vscode/issues/160)). The chat no longer stops at a fixed width in a wide side bar or an editor tab: the conversation, the message box and its pills fill the room, with margins that grow with it, and the question takes the whole line in a narrow side bar. Code blocks and tables that do not fit scroll inside themselves, and long words and paths wrap, so the view never scrolls sideways.

## [0.11.0] - 2026-12-06

### Added

- `shard.json` files are checked against the shard manifest schema from brok-sdk, bundled with the extension so it works offline: wrong fields are underlined and listed in Problems, with completions and hover text from the schema ([#152](https://github.com/brokspace/vscode/issues/152)). `brok.yml` follows once brok publishes its schema.
- A Brokspace icon at the top right of every open file, and **Brokspace: Open Brokspace**, open the chat in the Secondary Side Bar (in the Activity Bar before VS Code 1.106), even when that bar is hidden ([#118](https://github.com/brokspace/vscode/issues/118)). The status bar item opens the chat the same way. An editor that has neither shows the chat in an editor tab instead of failing.
- **Brokspace: Import Skill…**, in the Command Palette and on the Skills view, imports your own Agent Skills from a folder, a `.zip`, a single `SKILL.md` or a git URL into this workspace's `.brokspace/skills/`, through `brok skill import` (brok 0.20 or newer). It lists what it found, asks before replacing a workspace skill or overriding a built-in one, and offers **Reveal** when done. Archives with paths leaving the folder, links, encryption or more than 20 MB are refused, and nothing in a skill is run.

- Levels in the chat ([#153](https://github.com/brokspace/vscode/issues/153)), for brok 0.22 and newer (`brok level`, brokspace/brok#428). A menu next to the model shows the level in effect (Default, Level 1 Guided, Level 2 Copilot or Level 3 Autonomous, each with a short description, and an optional focus) and stores another for this workspace; **Brokspace: Choose Level…** also sets your default for every workspace. `/level <level> [focus]` changes it for the current conversation only, passed to `brok ask` and `brok skill run` as `--level`/`--focus`, and `/level default` goes back; `/mode` is an alias. With brok 0.21, which shipped the older collaboration modes, the same menu drives `brok mode`, labelled as the older brok with a hint that upgrading brings levels. A build of brok that still reports 0.21 is asked once whether it has levels. With an older brok the menu is hidden and `/level` names the brok to install.

### Fixed

- In **Settings → Linked workspaces**, the name of a workspace being linked follows the folder or git URL as you type it, instead of stopping at its first character. A name you type yourself is kept ([#146](https://github.com/brokspace/vscode/issues/146)).
- History no longer scrolls sideways in a very narrow side bar when saving conversations is off ([#134](https://github.com/brokspace/vscode/issues/134)).

### Changed

- CI drives the packaged extension in VS Code 1.94.0 and the current stable ([#134](https://github.com/brokspace/vscode/issues/134)).

### Documentation

- The README says what to do when brok is waiting for `brok trust` (brok 0.20.1 and newer), which the extension does not show yet.

## [0.10.0] - 2026-12-04

### Added

- **Integrations (MCP)** in the chat's Tools menu and a row in **Settings → Coding agents** say how brok's MCP server reaches this editor (offered, declared by the workspace, turned off, unsupported or waiting for setup), with a button to the setting ([#120](https://github.com/brokspace/vscode/issues/120)).

### Changed

- In VS Code 1.106 or newer, Brokspace is in the Secondary Side Bar (on the right by default) instead of the Activity Bar; VS Code 1.94 to 1.105 keeps the Activity Bar icon ([#119](https://github.com/brokspace/vscode/issues/119)). If you had moved its views, you may need to move them again.
- The oldest supported editor is now VS Code 1.94 (was 1.90). Editors built on something older stay on 0.9.0.

### Fixed

- In editors older than VS Code 1.106, **Skills**, **Shards** and **Overview** in the chat's Tools menu, and the matching buttons in Settings, open their view again.
- A narrow side bar no longer scrolls sideways because of the model name under an answer, the tiles of Settings or, in older editors, a long title in History ([#121](https://github.com/brokspace/vscode/issues/121)).
- **New Chat** (`Ctrl+Alt+N`) works while typing in the chat of the side bar: recent VS Code versions did not apply the shortcut there ([#121](https://github.com/brokspace/vscode/issues/121)).

## [0.9.0] - 2026-12-03

### Changed

- Setting up a folder, indexing, downloading the search model and downloading brok now run in the background (the status bar spins instead of a notification covering the editor), and the chat's getting-started step shows how it is going: brok's latest line, a progress bar from its `[n/6]` steps or the download percentage, and a **Cancel** button. **Brokspace: Cancel the Running Task** does the same from the Command Palette.

### Added

- `brokspace.updates.check` (off by default) and **Brokspace: Check for a Newer Version**: for installs from a `.vsix` file, ask GitHub's releases API (this repository's latest release, nothing else) once a day whether a newer version exists, and offer the release page once per version. It installs nothing.

## [0.8.0] - 2026-12-02

### Added

- **Brokspace: What's New** opens the changelog, and after an update the extension says so once and offers it. Marketplace and Open VSX installs update through the editor's own Auto Update setting.
- The chat says when your fallback model answered because the chosen provider was out of quota or rate limited (`llm.fallback`, brok 0.17 or newer with brok-agent 0.6 or newer) ([brok-agent#82](https://github.com/brokspace/brok-agent/issues/82)).

### Fixed

- The **Meta Workspace** view shows a folder that brok indexes itself, without a Brokspace of its own, as searchable, or as not indexed yet, instead of asking to set it up ([brok#264](https://github.com/brokspace/brok/issues/264)).

### Changed

- The extension is licensed under MIT only. Releases up to 0.7.0 stay available under MIT or Apache-2.0, at your option.

## [0.7.0] - 2026-12-01

### Added

- **Export Handover Document**, in the Meta Workspace view and the command palette (brok 0.15 or newer), opens the workspace's repositories, shared memories, skills and shards as an unsaved Markdown document ([#102](https://github.com/brokspace/vscode/issues/102)).
- Isolated workspaces (brok 0.15 and newer) are shown in the Overview, the status bar and the memory settings, global memories are not offered there, and **Link a workspace** asks before adding another folder ([brok#272](https://github.com/brokspace/brok/issues/272)).
- A **Meta Workspace** view in the sidebar lists the member repositories, whether each is searched, and how they relate. It appears only in a workspace with members ([#102](https://github.com/brokspace/vscode/issues/102)).

### Fixed

- A shard in the **Shards** view can be expanded again to show its permissions and topics.

### Changed

- Every pull request renders the chat and settings in dark, light and high-contrast themes at two widths and fails on a control without an accessible name ([#101](https://github.com/brokspace/vscode/issues/101)).
- The `/` and `@` popup has a title, says what to type next and when nothing matches, and shows skills loading or failing to load ([#100](https://github.com/brokspace/vscode/issues/100)).
- The chat's message box comes first: one **+** button lists every context source, saying why one is unavailable, and the model sits next to **Send**. The two extra attach buttons are gone ([#99](https://github.com/brokspace/vscode/issues/99)).

## [0.6.3] - 2026-11-30

### Fixed

- A closed getting-started checklist can be brought back: the chat says what is next and offers **Continue setup**, also after a restart, and **Tools → Getting started** opens it. The **Open Brokspace** button it replaces did nothing.
- A brok that is installed but does not start is reported with the reason, instead of leaving the checklist on **Install brok**. On Windows, a missing Microsoft Visual C++ Redistributable is named, with a link to get it.
- brok installed from a terminal while the editor is open is found by **Check again**.
- After a download, the checklist moves to the next step even when a status check was already running.
- Opening a folder no longer starts the checklist over.
- Without a folder open, the checklist says whether brok is installed; it showed it as done without looking.

### Changed

- **Install brok** is a guide: let the extension download it, or copy the terminal command for your system, then check again. A finished step shows the version and path found.
- Installing and setting up show that they are under way, in the checklist and with brok's latest line in the notification.

## [0.6.2] - 2026-11-28

### Fixed

- On macOS, **Brokspace: Search** is `Cmd+Shift+Option+F`. Its old shortcut, `Cmd+Option+F`, is the editor's **Replace**, which the extension took over.

### Changed

- A weekly check downloads brok with the extension's installer on Linux, macOS and Windows and goes through a first run ([#19](https://github.com/brokspace/vscode/issues/19)).

## [0.6.1] - 2026-11-28

### Fixed

- Settings show which choice is selected again: the period in **Diagnostics** and who sees it in **Memories** looked the same as the other options.

## [0.6.0] - 2026-11-28

### Added

- The status bar shows what works (keyword search, search by meaning, agent and model) in its tooltip, with one suggested next step you can run there or with **Brokspace: Run the Suggested Next Step**. It shows how much is embedded while search by meaning is being built, and warns when the index cannot be read. Needs brok 0.13 or newer; with older versions nothing changes ([brok#201](https://github.com/brokspace/brok/issues/201)).

### Fixed

- The getting-started checklist keeps its progress after VS Code restarts. A newly opened chat never received it, so a checklist in progress disappeared once a model was configured, and a closed one could come back ([#46](https://github.com/brokspace/vscode/issues/46)).
- When setup is cancelled while indexing, the getting-started checklist keeps **Set up this folder** open and offers **Finish indexing**. Before, it was marked done. Needs brok 0.13 or newer ([#46](https://github.com/brokspace/vscode/issues/46)).
- A download of brok that cannot reach GitHub says so, with **Try Again** and **Install Guide**. Before, the message was only "fetch failed" ([#46](https://github.com/brokspace/vscode/issues/46)).
- **Brokspace: Open Chat** and its shortcut, **New Chat**, **Get Started**, asking and reviewing show the chat when the sidebar is on History or Settings, and put the cursor in the message box. Before, the tab did not change, so an answer could be written out of sight ([#44](https://github.com/brokspace/vscode/issues/44)).
- The keyboard focus stays in place: arrows move it with the selected tab, and it is no longer lost after choosing from a menu, opening, renaming or deleting a conversation, saving a setting or cancelling a link ([#47](https://github.com/brokspace/vscode/issues/47)).
- In Settings, **Manage** under Shards opens the Shards view (it did nothing), and syncing linked workspaces says when they are up to date ([#41](https://github.com/brokspace/vscode/issues/41)).
- Opening the Brokspace view shows the chat: the Overview and Memory views start collapsed, which had squeezed the chat until its message box was out of sight. A layout you already arranged is kept ([#40](https://github.com/brokspace/vscode/issues/40)).
- Switching the model in the chat restarts a running brok. Before, the chat showed the new model while questions still went to the old one ([#41](https://github.com/brokspace/vscode/issues/41)). The switch waits while an answer is being written.
- The getting-started checklist no longer marks the model step done when brok 0.13 or newer reports that the model cannot be used, such as a local server that is not running ([#46](https://github.com/brokspace/vscode/issues/46)).
- **Brokspace: Get Started** shows the checklist again after the first answer too. Before, it showed nothing ([#46](https://github.com/brokspace/vscode/issues/46)).
- The model menu takes the keyboard when it opens, also while the models load, so arrows and Escape work ([#44](https://github.com/brokspace/vscode/issues/44)).
- Screen readers hear the names of the settings sections in a narrow sidebar, where only icons show, and the sections wrap instead of scrolling out of view ([#47](https://github.com/brokspace/vscode/issues/47)).
- Screen readers read the settings fields by their labels. The Model, Links and Report a Bug fields were read as their example text, such as `http://localhost:11434/v1` for **Base URL**, and the memory filter by scope had no name ([#47](https://github.com/brokspace/vscode/issues/47)).
- Screen readers no longer read decorative icons, say whether each **Diagnostics** check passed, warned or failed (before, only its icon showed it), and name the group of fields of each model provider ([#47](https://github.com/brokspace/vscode/issues/47)).
- The history search box follows the editor theme, the model name stays visible in the narrowest sidebar, and counts of one read in the singular ([#47](https://github.com/brokspace/vscode/issues/47)).

## [0.5.2] - 2026-11-26

### Fixed

- **Set up this folder** asks before writing files for coding agents into your project, listing them, and you can set up without them. Before, they were written while the checklist said nothing in your code changed ([brok#198](https://github.com/brokspace/brok/issues/198)).
- **Download and Install brok** now brings `brok-agent` too. Before, a downloaded brok had no agent, so there were no answers, reviews, commit messages or live index updates. If you downloaded brok earlier, the extension offers to add the agent ([#19](https://github.com/brokspace/vscode/issues/19)).

## [0.5.1] - 2026-11-26

### Fixed

- Workspace search stops the `brok` process of a query you have already changed, and of the one still running when you close the list, instead of letting them run to the end ([#70](https://github.com/brokspace/vscode/issues/70)).

## [0.5.0] - 2026-11-25

### Added

- Polish the chat header, composer and message footer (#68)
- Attach open tabs and folders and honor index.exclude (#66)
- Add a navigation menu and the workspace to the chat header (#65)

## [0.4.0] - 2026-11-25

### Added

- Chat polish: the header drops the duplicate settings gear and shows the model as a pill that switches between your configured providers (or asks the index alone once); with no model it reads "Index-only · Connect LLM" and opens the model setup. The navigation menu is now labeled **Tools**. The composer is one box: attached context sits inside it as pills, a **+ Context** menu offers the active file, selection, uncommitted Git changes, a folder, open tabs, problems and picked files (with quick buttons for the file and the selection), `@` in the box does the same from the keyboard, and Send turns into Stop while an answer streams. Sources show `file.ts:12-48 · symbol` with the folder muted, and every answer ends with Copy, Retry and the model that wrote it. Git changes never include credential, ignored or excluded files.
- More ways to attach context: the open tabs and a folder you pick (its first eight text files), both under the same rules as a single file, with a note of how many files were left out and why. Brokspace's own `index.exclude` now also keeps a file out of what is attached, besides Git's ignore rules and the credential filter.
- Add a design and accessibility baseline to the webviews (#62)
- Guide the first run with a checklist to a first answer (#60)

## [0.3.0] - 2026-11-25

### Added

- A design and accessibility baseline for the chat, history, settings and first-run checklist: one focus ring for every control, answers announced to screen readers when they start and finish (instead of reading a streamed answer word by word), motion that follows the reduced-motion preference, borders in high-contrast themes, a layout that holds in a narrow sidebar and a wide editor tab, and accessible names on every field. Tokens and components are documented in `docs/design-system.md`.
- A guided first run in the chat: a short checklist from how your data is handled, through brok, the folder and the workspace setup, to your first question, with optional steps (a model, a memory, MCP, a linked repository) that you can skip and resume. Each step follows the real state, so an existing brok, workspace or model is detected and kept, and someone who already has a model configured is not guided. Setting up the folder shows progress and can be cancelled and run again. A first answer (even from the index alone, with no model) completes it, hide it any time, and **Brokspace: Get Started** shows it again. Your choices are kept per workspace across restarts. Downloading brok still asks first, and offline or package-manager users get the install guide.
- Activity under each answer: an expandable list of the steps the assistant took (attached context, searching the index, asking your model, running a skill, saving a note) with their state, duration and the files or memories each read or changed, and a label that says whether a step only reads, sends your question to your LLM, or changes something. A step cut short by closing the window shows as stopped. Saving a note with `/remember` is the one write today and goes through an approval gate (typing the command is the approval); the gate runs an action once, never repeats a succeeded one, and reports one cancelled mid-way as such.
- A friendlier chat composer: typing `/` opens a menu of commands with descriptions (`/review`, `/review staged`, `/review base <ref>`, `/skill <name> <task>` with your skills listed, and the new `/search` and `/remember`), navigable with the arrow keys, Tab and Enter and announced to screen readers. Suggestions fill the box and never send. With code selected or a file open, the empty chat offers to explain it. Up and Down walk the earlier prompts from an empty box. `brokspace.chat.sendWith` chooses Enter or Ctrl/Cmd+Enter to send. New commands **Brokspace: New Chat** (`Ctrl+Alt+N`, `Cmd+Alt+N` on macOS, with the chat focused) and **Stop the Answer**; Escape stops an answer from the box.
- Attach context to a question: buttons above the composer add the active file, the selected code, files you pick, or the active file's errors and warnings. They show as chips before you send, with what was done to them (shortened, secrets hidden, left out). A chip is for the next question only, or pinned for the whole conversation. Files that hold credentials and files Git ignores are never attached, a file outside the workspace only when you pick it, secrets in the text are hidden, and each item and the total are bounded. The attached context reaches your LLM only with the question you send.
- Conversation history: a History tab in the sidebar lists the chats of this workspace, with search over titles and messages, resume, rename, delete and clear history (with confirmation). Chats are kept in the workspace's own storage with their sources and model, an answer cut short by closing the window comes back as interrupted, and nothing is kept when `brokspace.chat.saveSessions` or brok's `memory.sessions` is off. They are separate from memories.
- Settings live in the same sidebar: a Chat and Settings tab bar switches between them without losing the conversation or the draft. Clicking the model in the chat opens the Model settings.

## [0.2.0] - 2026-11-25

### Added

- Chat is now the first view of the Brokspace activity-bar container, so clicking the icon opens the assistant. It is the same conversation as before: **Brokspace: Open Chat** focuses it, and the new **Brokspace: Open Chat in the Editor** opens it in an editor tab for a larger canvas, sharing the same conversation.

### Changed

- Published to Open VSX (`brokspace.brokspace`) through Trusted Publishing, so Cursor, Windsurf, VSCodium and other Open VSX editors install it from their extensions view.

## [0.1.2] - 2026-11-24

### Changed

- The downloaded brok must be between 0.4.0 and below 1.0.0: a release outside that range is explained and not downloaded, instead of installing a brok the extension was not written for (brokspace/vscode#19).

## [0.1.1] - 2026-11-23

### Changed

- Clearer Marketplace listing: a descriptive name ("Brokspace: Local AI Code Search & Memory"), description, keywords, a search demo and an FAQ in the README. The extension id is unchanged.

### Fixed

- The README logo showed as raw HTML tags on the Visual Studio Marketplace; it is now a plain image.
- Search results were hidden whenever the words you typed did not match a result's label, which is most natural-language queries. brok ranks the results, and they are now always shown.

## [0.1.0] - 2026-11-23

The first release, replacing Brokspace IDE. Needs brok 0.4.0 or newer.

### Added

- Brokspace sidebar: overview, memories, linked workspaces, shards and skills,
  with welcome views that guide setup.
- Search across the workspace and its linked workspaces as you type.
- Chat panel with answers from your LLM through brok and their sources;
  `/review`, `/review staged`, `/skill`. Falls back to the index without an LLM.
- `@brokspace` chat participant where the editor has the Chat API.
- Memory: remember notes or the selection, browse, search and forget;
  chats saved as session memories.
- Linked workspaces: add a folder or Git repository, sync, remove.
- Reviews of the working tree or staged changes, and commit messages from the
  Source Control title bar.
- Skills, shards and agent setup commands.
- brok's MCP server registered with the editor (VS Code 1.101+).
- Settings page: model and providers, memory, linked workspaces, metrics,
  diagnostics and bug reports.
- English and Brazilian Portuguese.
- Download on first use: when brok is not found, the extension offers to download it from the
  brokspace/brok GitHub releases, verified against its published SHA-256, into its own storage
  (no administrator rights). An existing install always wins. New command
  **Brokspace: Download and Install brok** (brokspace/vscode#19).

### Changed

- The release workflow publishes to the Visual Studio Marketplace with
  Trusted Publishing (OIDC) instead of a `VSCE_PAT` secret. Open VSX publishing
  is unchanged. See the setup in the brok repository, `docs/publishing.md`.
- `package.json` declares the license as the SPDX expression
  `MIT OR Apache-2.0`.

### Fixed

- Send extension bug reports directly to `brokspace/vscode` when the installed
  brok supports the native `vscode` report target. Older brok releases keep
  the existing compatible fallback.
