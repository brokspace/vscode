<p align="center">
  <img src=".github/brokspace-banner.png" alt="Brokspace" width="500">
</p>
<p align="center"><b>Brokspace for VS Code: your workspace, understood.</b></p>
<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=brokspace.brokspace"><img alt="VS Code Marketplace" src="https://img.shields.io/visual-studio-marketplace/v/brokspace.brokspace?label=VS%20Code%20Marketplace"></a>
  <a href="https://open-vsx.org/extension/brokspace/brokspace"><img alt="Open VSX" src="https://img.shields.io/open-vsx/v/brokspace/brokspace?label=Open%20VSX"></a>
  <a href="https://github.com/brokspace/vscode/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/brokspace/vscode?sort=semver"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://github.com/brokspace/brok"><img alt="MCP compatible" src="https://img.shields.io/badge/MCP-compatible-5A4BE6"></a>
  <a href="#privacy"><img alt="Local-first" src="https://img.shields.io/badge/local--first-yes-2EA043"></a>
</p>

Brokspace lets you ask your code questions. It indexes the folder you open (one
repository or several), finds code by meaning, and has your own AI model answer
with the files and lines it used. It also reviews your changes and remembers the
decisions your team makes. It runs on your machine, through
[brok](https://github.com/brokspace/brok), a free command line tool. No account.

For VS Code 1.94 or newer and editors built on it. English and Brazilian Portuguese.

![The query "where do we refresh tokens" is typed in the Brokspace side bar, results appear, and picking rotateRefreshToken opens its lines](docs/images/search.gif)

## Install

- **VS Code:** in the Extensions view, search **Brokspace** and select **Install**,
  or run `code --install-extension brokspace.brokspace`.
- **Cursor, Devin Desktop (formerly Windsurf), VSCodium:** in the Extensions view, search **Brokspace**.
  These editors take extensions from
  [Open VSX](https://open-vsx.org/extension/brokspace/brokspace).
- **If your editor does not list it:** download the `.vsix` from
  [GitHub releases](https://github.com/brokspace/vscode/releases) and run
  **Extensions: Install from VSIX…**.
  [Without internet](https://github.com/brokspace/brok/blob/main/docs/offline.md).

We test in VS Code. In other editors a feature that needs something the editor
lacks (such as `@brokspace` in Copilot Chat) is turned off and the rest works.
[Report a problem](https://github.com/brokspace/vscode/issues) with the editor and its version.

The extension needs **brok**. If you do not have it, it asks before downloading
`brok` and `brok-agent` from their GitHub releases (about 160 to 235 MB), checks
their SHA-256 and keeps them in its own folder: no administrator rights, no change
to your `PATH`. A brok you installed yourself always wins. On Windows, brok needs the
[Microsoft Visual C++ Redistributable](https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist) (x64).

## Your first question

1. Open your project folder.
2. Open Brokspace (`Ctrl+Shift+Alt+B`, on macOS `Cmd+Shift+Alt+B`) and select
   **Set up this folder**. It indexes the code, with progress you can cancel,
   and asks before writing files for coding agents.
3. Type a question, for example `How does the refresh flow work?`, and press Enter.

You get an answer with **sources**: select one to open those lines. A
getting-started list in the side bar walks you through the same steps.

<p align="center">
  <img src="docs/images/first-run-dark.png" width="260" alt="The getting-started list in the Brokspace side bar">
  <img src="docs/images/conversation-dark.png" width="260" alt="An answer to a question about the code, with the attached context and its sources">
  <img src="docs/images/context-menu-dark.png" width="260" alt="The + menu: attach the active file, the selection, changes or errors">
</p>

## What needs a model

A **model** is what writes text: one on your machine (Ollama, LM Studio), a hosted
API, or an agent CLI you are logged in to (Claude Code, Codex, Gemini CLI, Qwen Code).
Add one in **Settings > AI Models**.

| Works without a model                                                 | Needs a model                     |
| --------------------------------------------------------------------- | --------------------------------- |
| Search by meaning and by name                                         | Written answers                   |
| Memory, linked workspaces                                             | Review and commit messages        |
| Search and memory for your coding agents (they bring their own model) | Quick Skills, shards, Brok Agents |

Without a model, a question is answered with what the index finds. Search by
meaning uses a small local search model that brok downloads once (about 140 MB).

## Features

### Search

`Ctrl+Alt+F` (macOS `Cmd+Shift+Alt+F`), then describe what you want:
`where do we refresh tokens`. In the message box, **Auto** decides between
answering and searching; **Ask** and **Search** choose for you.

### Ask about exactly this code

Select a function, type `@selection` (or use **+**), and ask
`What can make this return 401?`. You can also attach `@file`, `@files`,
`@folder`, `@tabs`, `@diff` (your changes) and `@problems` (errors).

### Review and commit messages

Stage your change and type `/review staged` in the chat (or `/review` for all
uncommitted changes, `/review base main` for a branch). Then select **Write
Commit Message** at the top of **Source Control**.

Type `/pr` to review the pull request of the checked-out branch step by step (`/pr 123` names one). Brokspace
finds it with the GitHub CLI (`gh pr view`, or GitHub's API for a public repository), runs brok's deterministic
review (`brok review --report --base=origin/<base>`: no model, nothing leaves the machine) and walks you through
the findings: a summary, then one finding at a time with **Go to Code**, **Compare with Diff**, **Ask for a Fix**,
**Dismiss** and, when `gh` is signed in, **Comment on PR** (asked first, then posted with `gh`). The findings
are highlighted on their lines in the editor, and the hover of a line offers the same actions.
**Brokspace: Show Review Findings in the Editor** does the same for your uncommitted changes.

### Memory

Select a few lines, press `Ctrl+Alt+M` (macOS `Cmd+Alt+M`) and write the decision:
`Profiles are cached for 5 minutes`. Choose who sees it: only you, your team
(through git) or all your projects. Later answers and your coding agents use it.
Browse and forget memories in **Settings > Memory**.

### Linked workspaces

Your web app calls your API? Run **Brokspace: Link a Workspace…** and give the
folder (`../larkspur-api`) or a git URL. Searches and answers now cover both.

### Levels

The selector next to **+** sets how much the model decides on its own. It applies
to this workspace; `/level autonomous` applies to one conversation only.

| Level          | How it works with you                                                      |
| -------------- | -------------------------------------------------------------------------- |
| **Default**    | No level: it works as it normally would.                                   |
| **Guided**     | Small steps, explains, asks often, waits for your approval before changes. |
| **Copilot**    | Agrees a plan first, then pauses at checkpoints and before risky changes.  |
| **Autonomous** | Goes end to end within the agreed scope and reports at the end.            |

A level never changes which model answers, what it is allowed to do, or your
project's checks ([more about levels](https://github.com/brokspace/brok/blob/main/docs/levels.md); needs brok 0.22 or newer).

<p align="center">
  <img src="docs/images/level-dark.png" width="260" alt="The level menu next to the + button, describing Default, Guided, Copilot and Autonomous">
  <img src="docs/images/shards-dark.png" width="260" alt="Typing #brok-fde/ lists the Quick Skills of that shard">
</p>

### Quick Skills and shards

A **Quick Skill** is a saved set of instructions. Type `/skill` and pick one, for
example `/skill tdd add a priority field`. Add your own with **Brokspace: Import
Quick Skill…**.

A **shard** is an add-on, and some bring Quick Skills. For example, install
[brok-fde](https://github.com/brokspace/brok-fde) with
`brok shard install https://github.com/brokspace/brok-fde`, then type
`#brok-fde/contract-drift where does the web app disagree with the API?`.
**Run with** picks the model for that run only; the model only answers, it edits
no files. Installed shards are in the **Shard Hub** tab, which can also install
one from a folder (the online catalog is not open yet).

### Installing a shard: what you see first

Every shard install in Brokspace (**Brokspace: Install Shard…**, **Brokspace: Install
from the Hub…**, a link, the install button of the Shard Hub tab) stops at one
screen before anything is installed. It needs a brok that has
`brok shard install --consent-stdio` (brok 0.29.0 or newer); with an older brok it
says to run `brok upgrade` and installs nothing. It does not fall back to the old
`--yes`.

The screen shows the folder it installs into, the publisher, the Hub's verdict and
evidence, what the shard asks for (files, network, programs, variables, events),
whether brok enforces those permissions on this system, and the address of the Hub
when it is not the default one. A link that names a digest also shows that it is
pinned. Text the publisher wrote is shown as plain text, with control and
direction characters made visible.

- **Do Not Install** is the default button: Enter, Escape and **Cancel** install nothing.
- A package the Hub marks **warn** has its own button, **Install unverified**. One
  the Hub marks **deny** has no install button at all.
- A version the Hub's moderators have **quarantined** (under review) is not installed
  and cannot be accepted here: Brokspace explains it and shows the terminal command,
  `brok shard install namespace/name@X.Y.Z --allow-quarantined`, with a **Copy command**
  button and a link to the [documentation](https://github.com/brokspace/brok/blob/main/docs/shards.md#quarantined-packages).
  There brok shows the warning and asks you to type the package name. The extension
  never passes that flag, and a link cannot carry it. A version the moderators
  **blocked**, or a package they suspended or delisted, is refused with no command.
- An update that asks for more than the version you approved lists what is new and
  needs its own approval.
- Nothing installs by itself. Installing a version you already have is refused; use
  `brok` in a terminal if you mean to reinstall it.
- Integrations are not installed from links; use the Integrations view.

What the screen does not say: **a digest shows that the version is the one the page
showed, not that the package or the Hub is honest**, and a verdict says which published
rules the evidence meets, not that a package is safe. On macOS and Windows the
permissions are shown but not enforced; the screen says so.

**Votes.** After a Hub install, brok reports it to the Hub (package, exact version and
`editor`, nothing else) unless you turned that off (`brok hub reports off`,
`BROK_HUB_REPORT_INSTALLS=0` or `hub.report_installs: false` in `brok.yml`). When the
Hub returned a voting receipt, the "installed" notification has **Vote Up** and **Vote
Down**: they run `brok shard vote namespace/name@X.Y.Z up|down --json`, which uses the
receipt brok keeps in your system's secret store, and the result can be taken back with
**Take Vote Back**. Nothing is sent unless you click. With a brok that does not report
installs, or with reports off, there are no vote buttons.

A link looks like `vscode://brokspace.brokspace/install?v=1&package=…&version=…&digest=sha256:…`.
VS Code first asks "Allow 'Brokspace' extension to open this URI?" (it can remember
the answer), then the Brokspace screen follows. A malformed link (an unknown or repeated
key, `latest`, an uppercase digest, a fragment, over 512 bytes) is refused with a short
message. In Restricted Mode the extension is disabled by VS Code, so a link does
nothing until you trust the folder. The parser also accepts the links of VS Code
Insiders, VSCodium, Cursor and Devin Desktop (formerly Windsurf), but Brokspace is only tested in VS Code
(1.94 and the current release).

### Integrations

The **Integrations** view (below Quick Skills; **Brokspace: Show Integrations**, or
**Open Integrations in an Editor Tab**) connects Brokspace to other tools with forms
instead of YAML. Each form shows only the fields that apply, checks them as you
type, and shows exactly what will change in `brok.yml` before anything is written.

- **Obsidian vault**: a vault on this machine (or the folder a sync client keeps
  here) as one more place to remember. **Check the vault** says whether the folder
  exists, is an Obsidian vault and can be written.
- **Obsidian on another machine**: the `brok-obsidian` shard mirrors a remote vault
  into a read-only folder here. The form sets its address, certificate and
  exclusions; it says when the shard is not installed.
- **Index sync**: share the index through S3, Cloudflare R2 or MinIO that you control,
  with **Check status** and **Dry run push** / **Dry run pull**. A real push or pull
  asks first and is only offered after a dry run.

How it keeps your files safe:

- **Keys are never stored.** A credentials field holds the _name_ of an environment
  variable (`AWS_ACCESS_KEY_ID`), and says whether it is set in the editor's
  environment, never its value. Something that looks like a key is refused.
- **Your `brok.yml` stays yours.** Comments and order are kept, a change made outside
  the form is noticed and never overwritten, and **Undo** puts the previous file back.
- **brok has the last word.** The form writes through `brok config` and `brok setup sync`,
  so brok validates it. When a change needs your approval (`brok trust`), the extension
  shows brok's own text and offers a terminal; it never approves for you.
- **Older brok works.** A form whose fields the installed brok does not know says so
  and keeps the rest; push and pull need a brok that has `brok sync`.

AI models, coding agents and linked workspaces stay in **Settings**.

### Search store

**Settings > Search and index > Advanced: search store** (folded until you open it)
shows where the index of each folder is kept (`index.store`) and whether the
approximate vector index of large workspaces is in use, from `brok status`. It warns
when a large index is searched exactly and when part of it was made with LanceDB.
Change the store, the approximate index (`index.ann`) or its size threshold with the
same form as the integrations: a preview of `brok.yml`, an undo, and brok has the last
word. A change that needs a rebuild says so and offers **Rebuild Index…**; nothing
starts until you confirm. **Check the index** shows the index checks of `brok doctor`.
With a brok that has `brok store` (newer than 0.27), **Vector server (Qdrant)** is also offered: the
address of a server you run and the **name** of the environment variable that holds its key.
They are connected with `brok store connect` and kept in your user settings of brok, never in
`brok.yml`. The preview shows the commands and sends nothing; the server receives vectors and
opaque ids only, never file text or paths, and it is not anonymous. **Test connection** runs the
check of `brok doctor`, and the section shows the server, how many vectors it acknowledged and
whether it is reachable. The local index stays complete and is searched whenever the server
cannot answer, so switching to a server rebuilds nothing. With an older brok the choice is not
offered.

### Brok Agents

Long task? `/agent summarize how sessions are checked` runs it in the background,
and `/agent +code-review check the staged changes` follows a Quick Skill first.
Watch, pause or stop them from the strip above the message box or with
**Brokspace: Open Brok Agents**. They answer; they do not edit your files.

### Token usage

Using a paid model? The **Token Usage** view (below Brok Agents; **Brokspace: Show
Token Usage**) and a small status bar item show the tokens your models used today
and in this session, a chart of the last 7 or 30 days, and each model's share, as
answers happen, also the ones you start from a terminal or a coding agent. The chat
shows the tokens of each answer next to the model's name.

- **Only what providers report.** Agent CLIs (Claude Code, Codex and the like) report
  no tokens, so they show "tokens not reported", never zero.
- **Cost only with your prices.** Brokspace has no price list. Add the price per
  million tokens of a model in `brokspace.usage.prices` and the view shows a cost,
  marked as an estimate (`~$4.80`); a model without a price shows tokens only.
- **Limits are off.** Set `brokspace.usage.dailyTokenLimit` or `dailyCostLimit` to get
  one warning a day when you reach it; nothing is ever blocked.
- **Local.** Counts only (never a question or an answer) come from `brok usage`
  and stay on your machine. Needs a brok that has `brok usage`; an older one is
  told to update.

```jsonc
"brokspace.usage.prices": { "my-provider/my-model": { "input": 3, "output": 15 } }
```

### Your coding agents and Copilot Chat

**Brokspace: Connect Coding Agents** gives Claude Code, Cursor, VS Code, Codex and
other agents the same search and memory over MCP, plus the Quick Skills. In a
VS Code that supports it, Copilot agent mode gets search and memory without that step. Where the editor has a chat view, you can also type
`@brokspace` there.

### More

- **History**: earlier questions, searches and memories, by session.
- **Engineering Knowledge** (brok 0.24 or newer): the evidence behind each memory,
  decisions and ADRs, a review list, and `@pack` to attach what bears on a task.
- **Meta Workspace**: for a folder of member repositories (`brok workspace add`), their
  list, how they relate, and **Export Handover Document**.
- **Fallback model**: a local model that answers when the hosted one is out of quota
  or cannot be reached ([set it up](https://brokspace.org/docs/local-llm)).
- **Isolated workspaces** (`brok isolate`): no global memories, and a question before linking.

## Where Brokspace is

In VS Code 1.106 or newer it is in the **Secondary Side Bar**, on the right, so
the Explorer stays on the left. In older versions it has an icon in the Activity
Bar. The Brokspace button at the top right of an open file opens it either way,
and **Brokspace: Open the Assistant in the Editor** opens the chat in a tab.

![VS Code with the Explorer on the left, a TypeScript file in the middle and the Brokspace chat on the right](docs/images/workbench-dark.png)

## Privacy

- **Stays on your machine:** the index, the memories, the chat history, search and the token counts of Token Usage.
- **Goes to your model:** when you ask, review, write a commit message or run a
  Quick Skill, shard or agent, brok sends your request, the code it found, recent
  turns and what you attached to the provider **you** chose. A local model keeps
  it on your machine. A hosted API receives it, and so does an agent CLI, which
  sends it to its own provider.
- **Never attached:** files that hold credentials and files Git ignores. Secrets
  in text are masked.
- **The extension's own network use:** the brok download you agree to, and the
  update check you can turn on (`brokspace.updates.check`). Both go to GitHub only.

A repository cannot send your keys or questions somewhere, run a shard or read
other folders without your approval: if something it set up does not work, run
`brok trust` in a terminal, then restart Brokspace
([what needs approval](https://brokspace.org/docs/configuration#where-your-keys-questions-and-files-may-go)).

## Settings

Models, memory and linked workspaces are set in the Brokspace **Settings** tab
(`Ctrl+Alt+,`). They are saved in `.brokspace/brok.yml`, so the command line and
your agents share them. These are the editor's own settings:

| Setting                                  | Default    | What it does                                                                     |
| ---------------------------------------- | ---------- | -------------------------------------------------------------------------------- |
| `brokspace.brokPath`                     | `""`       | Where `brok` is. Empty: found automatically.                                     |
| `brokspace.chat.sendWith`                | `enter`    | Whether Enter or Ctrl+Enter sends.                                               |
| `brokspace.chat.saveSessions`            | `true`     | Save chats as memories.                                                          |
| `brokspace.mcp.enabled`                  | `true`     | Give the editor's AI Brokspace search and memory.                                |
| `brokspace.statusBar.enabled`            | `true`     | Show Brokspace in the status bar.                                                |
| `brokspace.notifications.steps`          | `failures` | Which Brok Agents events notify you.                                             |
| `brokspace.agents.provider`              | `""`       | The model new Brok Agents use. Empty: the default model.                         |
| `brokspace.engineeringKnowledge.enabled` | `true`     | Show Engineering Knowledge.                                                      |
| `brokspace.usage.statusBar`              | `true`     | Show today's tokens in the status bar once a model reported some.                |
| `brokspace.usage.prices`                 | `{}`       | Price per million tokens of your models, to estimate a cost. No built-in prices. |
| `brokspace.usage.currency`               | `USD`      | The currency of those prices, for writing estimates.                             |
| `brokspace.usage.dailyTokenLimit`        | `0`        | Warn once a day at this many tokens. 0: never.                                   |
| `brokspace.usage.dailyCostLimit`         | `0`        | Warn once a day at this estimated cost. 0: never.                                |
| `brokspace.updates.check`                | `false`    | Look once a day for a newer version (for installs from a `.vsix` file only).     |

## If something does not work

- **Brokspace: Doctor** checks everything and says how to fix it.
- **No written answers?** Add a model in **Settings > AI Models** and select **Check Connection**.
- **Your project is not found?** Run **Brokspace: Set Up Workspace**.
- **Still stuck?** **Brokspace: Report a Bug** opens a GitHub issue filled in with
  diagnostics, secrets masked, for you to review before sending.

## Development

You need Node.js 24 and VS Code 1.94 or newer. Branch from `staging` and open
pull requests against it.

```sh
git clone https://github.com/brokspace/vscode && cd vscode
git switch staging
npm ci
npm run lint && npm run typecheck && npm run l10n:check && npm run test:unit   # what CI runs
```

- Press `F5` to run the extension in a second window; `npm run watch` rebuilds on save.
- `npm run package` builds the `.vsix`. `npm run test:integration` runs it inside VS Code
  (`xvfb-run` on a headless Linux; `BROK_TEST_PATH` for the tests that need brok).
- `test/editor/drive.py` drives the packaged extension in a real editor.
- New strings go through `vscode.l10n.t('...')` on one line, in single quotes, without
  apostrophes, then `npm run l10n:check -- --write` and the Portuguese translation.
- Before a release, in a profile with no `brok` on its `PATH`: the first-use prompt
  appears, **Download** ends with a working status bar, **Cancel** leaves nothing behind.

Guide for contributors and coding agents: [AGENTS.md](AGENTS.md). UI rules:
[docs/design-system.md](docs/design-system.md).

## License

MIT. Versions up to 0.7.0 were also available under Apache-2.0, at your option, and stay so.

## Support the project

If Brokspace saves you time finding your way around a codebase, or gives your coding agents better context, consider giving the repository a star on GitHub. It helps other developers find it.
