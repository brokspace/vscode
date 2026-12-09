<p align="center">
  <img src=".github/brokspace-banner.png" alt="Brokspace" width="500">
</p>
<p align="center"><b>Brokspace for VS Code: your workspace, understood.</b></p>

Brokspace in the editor you already use. Search every repository in your
folder by meaning, ask questions answered by your own LLM with the sources it
used, review your changes, write commit messages, and keep a memory of
decisions that lasts across sessions and workspaces. Everything runs locally
through [brok](https://github.com/brokspace/brok).

Runs in VS Code 1.94+ and is designed to install in editors based on it (see [Editors](#editors)).
English and Brazilian Portuguese.

![Searching a workspace by meaning in VS Code with Brokspace: type a question, pick a result, land on the matching lines](docs/images/search.gif)

_Searching by meaning with `Ctrl+Alt+F`, in the brok repository itself, with text search (no embeddings model)._

## What's inside

|                                    |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Search** (`Ctrl+Alt+F`)          | Semantic and keyword search across the workspace and its linked workspaces. It opens the Assistant on **Search**: the same message box as asking, with the results and where they are.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Assistant** (`Ctrl+Shift+Alt+B`) | The first view of the Brokspace sidebar (or an editor tab). Ask about the code and get answers from your LLM with their sources, or search the index without the LLM: one message box, with **Auto** (the Assistant decides: a question is answered, a few words or an identifier are searched), **Ask** and **Search**, and the results show their sources; add files, a selection, changes or errors with **+** or `@`, pick the model next to **Send**, type `/` for commands; see what the assistant did under each answer; resume earlier sessions, with the questions, searches and memories of each, from the History tab or the clock icon in the header; the compass icon brings back Getting started. Without an LLM, answers come from the index. |
| **`@brokspace` in Copilot Chat**   | The same agent as a chat participant, where the editor has the Chat API.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Memory** (`Ctrl+Alt+M`)          | Remember a decision, a convention or the selected code; browse, search and forget memories in Settings > Memory. Chats can be saved as session memories.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Engineering Knowledge**          | With a brok newer than 0.23.0 (not released yet): the status and evidence of each memory, decisions and ADRs, a review list where you confirm or dismiss, and a Context Pack (`@pack`) that attaches what bears on a task to your question.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Linked workspaces**              | Link a local folder or a Git repository (for example the `checkout` service your `user` service calls) and search both.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Meta Workspace**                 | In a workspace with member repositories (`brok workspace add`), a sidebar view lists them, whether each is searched (with brok 0.17 or newer, also folders without their own `.brokspace`), and how they relate. **Export Handover Document** opens the shared knowledge for the next engineer.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Isolated workspaces**            | With brok 0.15 or newer, a workspace kept apart with `brok isolate` is shown as such, offers no global memories, and asks before linking another folder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Local fallback**                 | With `llm.fallback` set (brok 0.17 and brok-agent 0.6 or newer), a question a hosted model refuses for quota or rate limits is answered by your [local model](https://brokspace.org/docs/local-llm), and the chat says so. With a newer brok and brok-agent it takes over too when the model cannot be reached or does not respond in time, and can be an ordered list of local models, which Settings > AI Models shows and reorders.                                                                                                                                                                                                                                                                                                                       |
| **Review and commit messages**     | Review the working tree or the staged changes; write the commit message from the Source Control title bar.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Quick Skills and shards**        | Run Quick Skills, import your own (**Brokspace: Import Quick Skill…**: a folder, a `.zip`, a `SKILL.md` or a git URL, into `.brokspace/skills/`; needs brok 0.20), install and remove shards, export Quick Skills to your agents.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Shard Hub**                      | A tab after History: the shards installed in this workspace with their state and what each is allowed to do; install one from a folder (its permissions are shown first), disable, enable or remove it. The online catalog is marked "Coming soon" and nothing here uses the network.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Brok Agents**                    | A section of the sidebar and a page in an editor tab (**Brokspace: Open Brok Agents**) to run agents in the background and follow them: start one with a name, a question and one Quick Skill or an ordered list of them (each is a step), then watch its state, steps, durations, model and result, and **Pause**, **Resume** or **Stop** it. At most N agents work at once (**Settings > Brok Agents**, `agents.max_concurrent` of brok-agent, 2 by default); the others wait in the queue, shown as waiting. Needs brok-agent 0.10 or newer; with brok 0.22 the answers of the Assistant and the command line are listed too.                                                                                                                             |
| **Agents in the Assistant**        | A strip above the message box shows the agents that are running, queued or paused (count, what each is doing, **Pause**, **Resume**, **Stop** with a confirmation) and opens Brok Agents. `/agent [+skill ...] <task>` starts one from the conversation (`+name` adds Quick Skills, in order), `/agents [name]` shows them, and each run is a live card with its steps and result. It all comes from the table Brok Agents keeps: nothing is sent to a model unless you attach **@agents** (their state, steps and the start of each result, as a chip) to a question. Needs brok-agent 0.10 or newer.                                                                                                                                                       |
| **MCP**                            | Registers brok's MCP server, so Copilot agent mode and other MCP clients get Brokspace search and memory.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Settings** (`Ctrl+Alt+,`)        | AI Models (an agent CLI such as Claude Code, Codex, Gemini CLI or Qwen Code, or an OpenAI-compatible API; the default, fallback and roles; Check Connection), memory, linked workspaces, coding agents (connect each one, Quick Skill export folders, a model per shard, picked from every model your providers and agent CLIs offer, with a newer brok and brok-agent), Brok Agents (how many work at once, which notifications you get, the model they ask), metrics, diagnostics and bug reports, in one page.                                                                                                                                                                                                                                            |

## Chat in the sidebar and `@brokspace` in Copilot Chat

Both use the same brok, index and memories, but they are not the same surface.

|                        | Brokspace chat (sidebar or editor tab)                                                                           | `@brokspace` in Copilot Chat                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Where                  | The Brokspace icon on any open file, or **Open the Assistant in the Editor**                                     | The editor's own chat view, where it has the Chat API |
| Needs                  | Only this extension and brok                                                                                     | An editor with the Chat API (VS Code, not every fork) |
| Context                | Attach the active file, the selection, picked files or errors, shown as chips before you send                    | What the editor's chat gives it                       |
| History                | A History tab per workspace: questions, searches and memories by session; filter, search, resume, rename, delete | The editor chat's own history                         |
| Activity               | The steps taken under each answer                                                                                | The editor's own display                              |
| Settings and first run | In the same sidebar, with a getting-started checklist                                                            | Open the Brokspace sidebar                            |
| Commands               | `/review`, `/review staged`, `/skill`, `/search`, `/remember`, `/agent`, `/agents`, and `#` for shards           | The same `/` commands                                 |
| Level                  | The selector next to **+** in the message box, and `/level` for one conversation (brok 0.22 and newer)           | The stored level (`brok level`)                       |

The sidebar chat is the full experience; the participant is a convenient way in when you already live in Copilot Chat.

**Level.** brok can give the agent one of three levels of autonomy: **Level 1 Guided** (small steps, explains, asks often, waits for your approval before changes), **Level 2 Copilot** (agrees a plan first, then pauses at checkpoints) and **Level 3 Autonomous** (goes end to end within the agreed scope and reports at the end), or the **Default**, with no level, where the agent works as it normally would. A level changes how the agent collaborates, not which model answers or what it is allowed to do (see [levels](https://github.com/brokspace/brok/blob/main/docs/levels.md)). The selector next to **+** in the message box names the level in effect, describes each one and stores your pick for this workspace on this machine; **Brokspace: Choose Level…** can also add an optional focus (such as `security`) and set your default for every workspace. `/level copilot` (or `/level 2`, `/level autonomous security`) changes it for the current conversation only, `/level default` goes back, and a new chat starts from the stored level; `/mode` works as an alias. With brok 0.21, which has the older collaboration modes instead, the same selector and `/level` drive those modes and say that upgrading brings levels. With a brok older than 0.21 the selector is hidden and `/level` says which brok to install.

**Shards (`#`).** Type `#` to run a Quick Skill that an installed shard ships: `#name` for the shard, `#name/skill` when it has several, then your task, as with `/skill`. **Run with**, above **Send**, picks the model for that run only among your configured models: an agent CLI you added (Claude Code, Codex, Gemini CLI, Qwen Code), a hosted API or a local server; your default model and `brok.yml` stay as they are, and a provider that comes with a repository's `brok.yml` still needs `brok trust`. The model gets the shard's instructions, your task, the level in effect and the passages brok retrieves, and it answers: it edits no files and runs no commands (running a shard with an agent CLI needs brok 0.23.0 or newer). What you attached with **+** or `@` is not sent with it. Only installed, enabled shards with Quick Skills are listed; install one from the **Shard Hub** tab or with `brok shard install <folder or git URL>`. A message that starts with `#` but names no shard (a heading, `#12`) is sent as written, and `\#name` sends a shard's name as text.

## What stays local and what is sent

- **Local:** the index, the memories, the chat history of a workspace (in the workspace's own storage) and everything search does. The extension itself makes two kinds of network request, both to GitHub: the optional brok download, only after you agree, and the optional check for a newer version of the extension (`brokspace.updates.check`, off by default).
- **Sent to your model:** when you ask for an answer, a review or a commit message, or run a Quick Skill or a shard, brok sends your question, the passages it retrieved, the recent turns of the conversation and any context you attached to the LLM provider you configured. A local provider (Ollama, LM Studio) keeps that on your machine; a hosted API receives it, and so does an agent CLI (Claude Code, Codex, Gemini CLI, Qwen Code), which sends it on to its own provider: a CLI is never local.
- **Guardrails on attached context:** files that hold credentials and files Git ignores are never attached; secrets in text are masked; each item and the total are size-bounded; a file outside the workspace is attached only when you pick it. Context reaches the model only with the question you send. The state of your Brok Agents is context like any other: it reaches the model only when you attach **@agents** (the chip shows it), and `/agent`, `/agents` and the agents strip never call a model themselves; an agent you start asks the model you configured, as in Brok Agents.
- **No LLM configured:** nothing is sent anywhere; search and index answers still work.

## A look at it

| First run                                                                                             | A conversation                                                                                     | Navigation                                                                    |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| ![The getting-started checklist in the Brokspace sidebar, dark theme](docs/images/first-run-dark.png) | ![An answer with its context, activity and sources, dark theme](docs/images/conversation-dark.png) | ![The model menu next to Send, light theme](docs/images/model-menu-light.png) |

_Rendered from the extension's own UI with sample data (`python3 scripts/screenshots.py`; History, Settings, Diagnostics and the dark, light and narrow variants are in `docs/images`)._

## Requirements

- [brok](https://brokspace.org/docs/getting-started) 0.4.0 or newer. The extension finds
  it at `brokspace.brokPath`, in `BROK_PATH`, in the usual install locations, or on the `PATH`.
  If it finds none, it offers to download it (see below).
- For answers, reviews and commit messages: an LLM brok can reach (Ollama,
  any OpenAI-compatible provider, or an agent CLI you are logged in to) and the `brok-agent` shard. **Brokspace:
  Set Up Workspace** walks you through it.

### Download on first use

If brok is not installed, the extension asks before doing anything. Say **Download** and it:

- downloads the `brok` and `brok-agent` executables for your platform from the GitHub releases of
  [brokspace/brok](https://github.com/brokspace/brok/releases) and
  [brokspace/brok-agent](https://github.com/brokspace/brok-agent/releases) (about 160 to 235 MB);
- checks each against the SHA-256 published next to it, and installs nothing if either does not match;
- keeps it in the extension's own storage folder: no administrator rights, no change to your `PATH`.

It never replaces a brok you already have: `brokspace.brokPath`, `BROK_PATH`, the usual install folders and
the `PATH` all win over the downloaded copy. Run **Brokspace: Download and Install brok** to do it later, and
remove it by uninstalling the extension. The download is a convenience, not a substitute for your package
manager: `brew install brokspace/brok/brok`, APT or the release binary keep working and update brok on their own.
This and the update check below are the only network access the extension itself makes; everything else goes through brok.

### Checking for a newer version of the extension

The Marketplace and Open VSX update the extension by themselves. If you installed it from a `.vsix` file, turn on
`brokspace.updates.check` (off by default): once a day the extension asks `api.github.com/repos/brokspace/vscode/releases/latest`,
and only that, whether a newer release exists, and tells you once per version with a link to the release page. It
installs nothing and sends nothing but the request. **Brokspace: Check for a Newer Version** asks right away,
whatever the setting.

## Why Brokspace

- **Your LLM, your machine.** Ollama, any OpenAI-compatible provider or an agent CLI you already use; nothing is sent anywhere you did not configure, and adding a CLI is a click you make.
- **Across repositories.** One search over a folder of several repositories and the ones you link, not one file at a time.
- **Memory that lasts.** Decisions and conventions survive across sessions, and the same index and memory serve your terminal and your coding agents through MCP.
- **Open source.** MIT, and no account.

## Getting started

1. Install this extension. It offers to download brok, or use a brok you installed yourself.
2. Open a folder and run **Brokspace: Set Up Workspace** from the Brokspace sidebar or
   the Command Palette. It creates `.brokspace/brok.yml`, indexes the folder
   and starts brok.
3. Press `Ctrl+Alt+F` to search, or `Ctrl+Shift+Alt+B` to ask: both open the Assistant.

With brok 0.13 or newer, the status bar tooltip shows what works and suggests the next step.

The chat walks you through this with a checklist, including installing brok: let the extension download it, or run the terminal command it shows and select **Check again**. Closed it? **Continue setup** in the chat, **Tools → Getting started** or **Brokspace: Get Started** bring it back. A model is optional: without one, search and answers from the index still work.

On Windows, brok needs the [Microsoft Visual C++ Redistributable](https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist) (x64). Most machines have it; the checklist says so when it is missing.

After an update the extension tells you once and offers the changelog; **Brokspace: What's New** opens it any time. Installs from the Marketplace or Open VSX update through the editor's own **Extensions: Auto Update** setting; one installed from a `.vsix` is updated by installing the newer file.

Something wrong? **Brokspace: Doctor** shows `brok doctor`, and
**Brokspace: Report a Bug** (also in the **Diagnostics** tab) opens a prefilled GitHub issue with the
diagnostics (secrets masked) in the right repository.

## Roadmap

Open work is tracked in [brokspace/vscode issues](https://github.com/brokspace/vscode/issues). Diff previews and approvals for edits wait for brok to report tool events.

## Settings

| Setting                                  | Default |                                                                                                           |
| ---------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------- |
| `brokspace.brokPath`                     | `""`    | Path to the brok executable. Empty: `BROK_PATH`, the install locations, then the `PATH`.                  |
| `brokspace.mcp.enabled`                  | `true`  | Register brok's MCP server with the editor. Skipped when `.vscode/mcp.json` already declares `brokspace`. |
| `brokspace.chat.saveSessions`            | `true`  | Save chats as session memories (also needs `memory.sessions` in `brok.yml`).                              |
| `brokspace.engineeringKnowledge.enabled` | `true`  | Evidence, decisions, memory review and Context Packs (needs a brok newer than 0.23.0).                    |
| `brokspace.statusBar.enabled`            | `true`  | Show Brokspace's state in the status bar.                                                                 |

Everything else (AI Models, memory, linked workspaces) lives in
`.brokspace/brok.yml`, so the CLI, the extension and your agents share it.
Editing it by hand, you get completions for its providers, models, roles and
shards, and a warning for a provider name that does not exist. With a YAML
extension (such as Red Hat's) the whole file is also checked against brok's
schema, which ships with the extension; `shard.json` is checked without one.

## FAQ

**Does my code leave my machine?** Not through the extension. Search and memory are local; answers go to the LLM you configured (a local one, an API or an agent CLI, which sends them to its own provider). The only network access the extension makes itself is the optional brok download and the optional check for a newer extension version (off by default).

**Do I need to install anything else?** The `brok` CLI. If it is missing the extension offers to download it, or install it with Homebrew, APT or the release binary.

**Something a repository set up is not working (a shard, a model, a linked folder).** brok asks you before a
repository runs a shard, receives your keys or questions, or reads folders outside itself, and the extension does
not show these requests yet. Run `brok trust` in a terminal in the workspace, then restart brok
([what needs approval](https://brokspace.org/docs/configuration#where-your-keys-questions-and-files-may-go)).

**It does not find my project.** Run **Brokspace: Set Up Workspace**, then check **Brokspace: Diagnostics**; report problems at [github.com/brokspace/vscode/issues](https://github.com/brokspace/vscode/issues).

## Where Brokspace is

In VS Code 1.106 or newer, Brokspace is in the **Secondary Side Bar**, on the right by default, so the Explorer
stays on the left. Show or hide that bar with **View: Toggle Secondary Side Bar Visibility** (`Ctrl+Alt+B`, on macOS
`Cmd+Alt+B`), click the Brokspace icon at the top right of any open file, or run **Brokspace: Open Brokspace**. In
VS Code 1.94 to 1.105, and in editors built on those, it has an icon in the Activity Bar instead, and the same button
opens it there. An editor that can show neither opens the chat in an editor tab. To hide the button, right-click it
and choose **Hide**. You can drag the views elsewhere.

![VS Code with the Explorer on the left, a Python file in the middle and the Brokspace chat in the Secondary Side Bar on the right](docs/images/workbench-dark.png)

## Editors

Visual Studio Code is the supported and tested editor. The extension uses only the public extension API
(`engines.vscode` is `^1.94.0`), so it is designed to install in editors based on VS Code, such as Cursor,
Windsurf, Devin Desktop and VSCodium. That is a design goal, not a guarantee: we test in VS Code only, and a
feature that needs an API a fork lacks (the `@brokspace` chat participant, MCP registration) is turned off
while the rest keeps working. The Visual Studio Marketplace serves Microsoft's products; editors that use
[Open VSX](https://open-vsx.org/extension/brokspace/brokspace) (Cursor, Windsurf, VSCodium and others) can install
`brokspace.brokspace` from their extensions view. Otherwise install the `.vsix` from the
[GitHub releases](https://github.com/brokspace/vscode/releases) with **Extensions: Install from VSIX** (for a machine without internet access, see [Installing without internet](https://github.com/brokspace/brok/blob/main/docs/offline.md)). Please
report problems with the editor and its version.

## Development

You need Node.js 24 and VS Code 1.94 or newer. brok (0.4.0 or newer) is optional for most work; the contract
and integration tests use it when `BROK_TEST_PATH` points at a binary.

```sh
git clone https://github.com/brokspace/vscode && cd vscode
git switch staging         # the reference branch; open PRs against it
npm ci
```

### Run it

Open the folder in VS Code and press `F5` (**Run Extension**). A second window, the Extension Development
Host, opens with the extension loaded; open a project folder in it and run **Brokspace: Set Up Workspace**.
`npm run watch` rebuilds on save; reload the host window (`Ctrl+R`) to pick up changes.

To try it like a user would, build the package and install it into a throwaway profile, leaving your own
editor untouched:

```sh
npm run package            # brokspace-<version>.vsix
code --user-data-dir /tmp/brok-ud --extensions-dir /tmp/brok-ext --install-extension brokspace-*.vsix
code --user-data-dir /tmp/brok-ud --extensions-dir /tmp/brok-ext <a project folder>
```

### Validate it

Run what CI runs before every push:

```sh
npm run lint && npm run typecheck && npm run l10n:check && npm run test:unit
```

| Command                    | What it checks                                                                                                                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:unit`        | Pure logic with `node:test`: brok's JSON, the downloader, search, formatting. Fast, no editor.                                                                                          |
| `npm run test:integration` | The extension inside a downloaded VS Code (needs a display; use `xvfb-run` on a headless Linux). Set `BROK_TEST_PATH=/path/to/brok` to also run the test that sets up a real workspace. |
| `npm run l10n:check`       | Every user-visible string has a Portuguese translation (`npm run l10n:check -- --write` extracts new ones).                                                                             |

New or changed strings go through `vscode.l10n.t('...')` on one line, in single quotes, without
apostrophes: the extraction reads them literally.

By hand, before a release, in a profile that has no `brok` on its `PATH` (for example
`PATH=/usr/bin:/bin code ...`): the first-use prompt should appear, **Download** should show progress and end
with a working status bar, and **Cancel** should leave nothing behind. With a `brok` installed, none of that
should appear and the extension must use yours.

Releases: the Promote workflow opens the `staging` to `main` PR; after it merges, tag `vX.Y.Z` (matching
`package.json`) on `main` and the Release workflow packages, attaches the VSIX and publishes. Setup of the
publishing accounts is in the brok repository, `docs/publishing.md`.

Contributor and agent guide: [AGENTS.md](AGENTS.md). UI tokens, components and accessibility rules: [docs/design-system.md](docs/design-system.md).

## License

MIT. Versions up to 0.7.0 were also available under Apache-2.0, at your option, and stay so.
