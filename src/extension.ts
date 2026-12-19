// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { registerBrokYml } from './brok-yml';
import { registerChatParticipant } from './chat';
import { isAtLeast, message } from './core/brok';
import { parseInstallInput } from './core/install-source';
import { assetName, installBrok, lacksAgent, networkCause } from './core/installer';
import { memoryScopes } from './core/isolation';
import { containerCommand, hasSecondarySidebar, NO_SECONDARY_SIDEBAR, runFirst, viewId } from './core/layout';
import { declaredInWorkspace } from './core/mcp';
import { llmName } from './core/models';
import { type TaskDetail, tidy, withLine } from './core/progress';
import {
    type BrokInfo,
    type BugInput,
    type Memory,
    type MemoryKind,
    type MemoryScope,
    MINIMUM_BROK_VERSION,
    type Readiness,
} from './core/protocol';
import { embeddedPercent, type NextStep, nextStep, searchBroken } from './core/readiness';
import { isActive } from './core/runs';
import { AGENT_PLAN_ARGS, parseAgentPlan, setupArgs } from './core/setup';
import { canRemove } from './core/shards';
import { lastLines, noLinks } from './core/text';
import { checkDue, latestExtensionRelease, newerRelease } from './core/updates';
import { announcement, changelogFile, RELEASE_NOTES_URL } from './core/whatsnew';
import { FormsController } from './forms';
import { importSkill } from './import-skill';
import { type InstallFlow, InstallLinks, type LinkOutcome } from './install';
import { ConsentInstall } from './install-consent';
import { Knowledge } from './knowledge';
import { MemoryStore } from './memory';
import { BrokspaceModel, type BrokspaceState } from './model';
import { showErrorMessage, showInformationMessage, showWarningMessage } from './notify';
import { ReviewFindings, registerReviewCommands } from './review';
import { AgentRuns } from './runs';
import { selectedQuery } from './search';
import { readinessLines, stepLabel } from './status';
import { UsageMonitor, UsageViewProvider, usageStatusBar } from './usage';
import { AgentsTree, type Item, kindIcon, LinksTree, MembersTree, SkillsTree } from './views';
import type { SettingsSection, ShowOptions } from './webview-protocol';
import { AgentsPanel, ChatPanel, IntegrationsPanel, SettingsPanel, setFormsController, setReviewFindings } from './webviews';

const t = vscode.l10n.t;
const INSTALL_URL = 'https://brokspace.org/docs/getting-started#1-install-brok';
const VC_RUNTIME_URL = 'https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist';
/** The first brok with `brok workspace export`. */
const HANDOVER_BROK_VERSION = '0.15.0';
const SECTIONS: SettingsSection[] = ['overview', 'model', 'search', 'memory', 'links', 'agents', 'brokagents', 'diagnostics', 'report'];

/** What the extension exposes to other extensions and tests. */
export interface BrokspaceApi {
    /** Where Brokspace stands in this window: `ready`, `not-initialized`, `no-brok`... */
    state(): BrokspaceState['kind'];
    /** Hands an install link to the handler, as the editor does; for tests. */
    handleInstallLink(uri: vscode.Uri): Promise<LinkOutcome>;
}

export function activate(context: vscode.ExtensionContext): BrokspaceApi {
    const model = new BrokspaceModel(context.globalStorageUri.fsPath);
    const knowledge = new Knowledge(model);
    const memory = new MemoryStore(model, knowledge);
    const settings = new SettingsPanel(context, model, memory);
    const runs = new AgentRuns(model);
    const findings = new ReviewFindings(model);
    setReviewFindings(findings); // before the Assistant, which follows its reviews
    const chat = new ChatPanel(context, model, memory, runs);
    const agents = new AgentsPanel(context, model, memory, runs);
    const output = vscode.window.createOutputChannel('Brokspace');
    context.subscriptions.push(model, knowledge, memory, runs, settings, findings, chat, agents, output);
    context.subscriptions.push(...registerBrokYml(context, model));

    // Older editors have no Secondary Side Bar: the views contributed to the
    // Activity Bar are shown there instead.
    const secondary = hasSecondarySidebar(vscode.version);
    void vscode.commands.executeCommand('setContext', NO_SECONDARY_SIDEBAR, !secondary);
    const trees: [string, vscode.TreeDataProvider<unknown>][] = [
        ['brokspace.links', new LinksTree(model)],
        ['brokspace.members', new MembersTree(model)],
        ['brokspace.skills', new SkillsTree(model)],
    ];
    for (const [view, tree] of trees) {
        context.subscriptions.push(vscode.window.registerTreeDataProvider(viewId(view, secondary), tree));
    }
    const agentsTree = vscode.window.createTreeView(viewId('brokspace.agents', secondary), {
        treeDataProvider: new AgentsTree(model, runs),
    });
    const summarize = (): void => {
        const all = runs.runs();
        const active = all.filter((run) => isActive(run.state));
        const running = all.filter((run) => run.state === 'running').length;
        const waiting = all.filter((run) => run.state === 'queued').length;
        agentsTree.badge = active.length ? { value: active.length, tooltip: t('{0} agents running or waiting', active.length) } : undefined;
        agentsTree.description = active.length
            ? waiting
                ? t('{0} of {1} running · {2} queued', running, runs.limit, waiting)
                : t('{0} of {1} running', running, runs.limit)
            : undefined;
    };
    context.subscriptions.push(agentsTree, runs.onDidChange(summarize));
    summarize();
    registerChatParticipant(context, model, memory);
    registerMcp(context, model);
    context.subscriptions.push(statusBar(model));
    const formsController = new FormsController(context, model);
    setFormsController(formsController);
    const integrations = new IntegrationsPanel(context, model, memory);
    context.subscriptions.push(
        formsController,
        integrations,
        vscode.window.registerWebviewViewProvider(viewId('brokspace.integrations', secondary), integrations, {
            webviewOptions: { retainContextWhenHidden: true },
        }),
        vscode.commands.registerCommand('brokspace.openIntegrations', async (id?: unknown) => {
            const opened = await runFirst(
                [`${viewId('brokspace.integrations', secondary)}.focus`, containerCommand(secondary)],
                (command) => vscode.commands.executeCommand(command),
            );
            if (!opened) {
                void showInformationMessage(t('Open the Brokspace side bar to see integrations.'));
            } else if (typeof id === 'string') {
                integrations.show(id);
            }
        }),
        vscode.commands.registerCommand('brokspace.openIntegrationsInEditor', (id?: unknown) =>
            integrations.show(typeof id === 'string' ? id : undefined),
        ),
    );
    const usage = new UsageMonitor(model, context.globalState);
    context.subscriptions.push(
        usage,
        usageStatusBar(usage),
        vscode.window.registerWebviewViewProvider(viewId('brokspace.usage', secondary), new UsageViewProvider(context, usage), {
            webviewOptions: { retainContextWhenHidden: true },
        }),
        vscode.commands.registerCommand('brokspace.openUsage', async () => {
            const opened = await runFirst([`${viewId('brokspace.usage', secondary)}.focus`, containerCommand(secondary)], (command) =>
                vscode.commands.executeCommand(command),
            );
            if (!opened) {
                void showInformationMessage(t('Open the Brokspace side bar to see token usage.'));
            }
        }),
        vscode.commands.registerCommand('brokspace.usageSettings', () =>
            vscode.commands.executeCommand('workbench.action.openSettings', 'brokspace.usage'),
        ),
    );

    /** The background task the chat can cancel. */
    let activeTask: { abort: AbortController; title: string } | undefined;
    context.subscriptions.push(
        vscode.commands.registerCommand('brokspace.cancelTask', () => {
            if (activeTask) {
                activeTask.abort.abort();
            } else {
                void showInformationMessage(t('Nothing is running.'));
            }
        }),
    );

    /** Runs a brok command, shows its output, refreshes; offers a bug report when it fails. */
    const runInOutput = async (title: string, args: string[], success?: string, cancellable = false): Promise<boolean> => {
        const root = model.root;
        if (!root) {
            void showWarningMessage(t('Open a folder first.'));
            return false;
        }
        output.appendLine(`\n${title}: brok ${args.join(' ')}`);
        // A task that can be stopped runs in the background: the status bar spins, the output channel stays closed, and the
        // chat shows how it is going with a Cancel button. The others keep their notification.
        const abort = new AbortController();
        let task: TaskDetail | undefined;
        if (cancellable) {
            activeTask = { abort, title };
            task = { title, text: '', cancellable: true };
            chat.setTask(task);
        } else {
            output.show(true);
        }
        let result: Awaited<ReturnType<typeof model.brok.run>> & { cancelled: boolean };
        try {
            result = await vscode.window.withProgress(
                {
                    location: cancellable ? vscode.ProgressLocation.Window : vscode.ProgressLocation.Notification,
                    title: `${title}…`,
                },
                (progress) =>
                    model.brok
                        .run(root, args, abort.signal, (line) => {
                            // A line of brok's output can hold a file name or a name from brok.yml: not a link.
                            progress.report({ message: noLinks(tidy(line)) });
                            if (task) {
                                task = withLine(task, line);
                                chat.setTask(task);
                            }
                        })
                        .then((done) => ({ ...done, cancelled: abort.signal.aborted })),
            );
        } finally {
            if (cancellable) {
                activeTask = undefined;
                chat.setTask(undefined);
            }
        }
        if (result.cancelled) {
            output.appendLine(t('Cancelled. Nothing is lost: run it again to continue.'));
            void model.refresh();
            void showInformationMessage(t('{0} was cancelled. Run it again to continue.', title));
            return false;
        }
        for (const line of `${result.stdout}${result.stderr}`.split(/\r?\n/)) {
            if (line.trim()) {
                output.appendLine(line);
            }
        }
        void model.refresh();
        if (result.code === 0) {
            if (success) {
                void showInformationMessage(success);
            }
            return true;
        }
        void offerReport(t('{0} failed. See the Brokspace output for details.', title), {
            title: `brok ${args[0] ?? ''}: ${title} failed`,
            whatHappened: lastLines(`${result.stdout}${result.stderr}`),
            steps: `brok ${args.join(' ')}`,
        });
        return false;
    };

    /** Runs brok and shows the outcome in a notification; whether it worked. */
    const runQuiet = async (args: string[], success: string): Promise<boolean> => {
        const root = model.root;
        if (!root) {
            return false;
        }
        const result = await model.brok.run(root, args);
        const ok = result.code === 0;
        if (ok) {
            void showInformationMessage(success);
        } else {
            const out = (result.stderr || result.stdout).trim();
            void offerReport(t('brok {0} failed: {1}', args.join(' '), out), {
                title: `brok ${args.join(' ')} failed`,
                whatHappened: lastLines(out),
                steps: `brok ${args.join(' ')}`,
            });
        }
        await model.refresh();
        return ok;
    };

    const offerReport = async (text: string, bug: Partial<BugInput>): Promise<void> => {
        const report = t('Report a Bug');
        if ((await showErrorMessage(text, report)) === report) {
            openSettings('report', { bug: { repo: 'brok', ...bug } });
        }
    };

    /** Settings and Diagnostics live in the side bar; an editor without one opens them in an editor tab. */
    const openSettings = (section: SettingsSection, options: ShowOptions = {}): void =>
        chat.showSettings(section, options, () => settings.show(section, options));

    const requireReady = (): boolean => {
        if (model.ready) {
            return true;
        }
        void vscode.commands.executeCommand(containerCommand(hasSecondarySidebar(vscode.version)));
        return false;
    };

    const register = (id: string, run: (...args: never[]) => unknown) =>
        context.subscriptions.push(vscode.commands.registerCommand(id, run as (...args: unknown[]) => unknown));

    // ---------------------------------------------------------------- search, chat, reviews
    // Search and ask are one message box in the Assistant; these two only choose what it starts as.
    register('brokspace.search', (query?: unknown) => {
        if (!requireReady()) {
            return;
        }
        if (typeof query === 'string' && query.trim()) {
            chat.show(query, 'search');
        } else {
            chat.compose('search', selectedQuery());
        }
    });
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(viewId('brokspace.chat', secondary), chat, {
            webviewOptions: { retainContextWhenHidden: true },
        }),
    );
    register('brokspace.open', () => chat.show());
    register('brokspace.openChat', () => chat.show());
    register('brokspace.openChatInEditor', () => chat.showInEditor());
    register('brokspace.showHistory', () => chat.showHistory());
    register('brokspace.newChat', () => {
        chat.newChat();
        chat.show();
    });
    register('brokspace.stopChat', () => chat.stop());
    register('brokspace.checkForUpdate', () => checkForUpdate(context, true));
    register('brokspace.whatsNew', async () => {
        // The changelog shipped inside this extension: every version, newest first. vsce stores it
        // as `changelog.md`, so it is looked up whatever its case (#246); the release notes when missing.
        const names = await vscode.workspace.fs.readDirectory(context.extensionUri).then(
            (entries) => entries.map(([name]) => name),
            () => [] as string[],
        );
        const name = changelogFile(names);
        if (!name) {
            await vscode.env.openExternal(vscode.Uri.parse(RELEASE_NOTES_URL));
            return;
        }
        await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.joinPath(context.extensionUri, name));
    });
    register('brokspace.getStarted', () => {
        chat.getStarted();
        chat.show();
    });
    register('brokspace.ask', (prompt?: unknown) => {
        if (typeof prompt === 'string' && prompt.trim()) {
            chat.show(prompt, 'ask');
        } else {
            chat.compose('ask');
        }
    });
    register('brokspace.chooseLevel', () => chat.chooseLevel());
    register('brokspace.review', () => requireReady() && chat.show('/review'));
    register('brokspace.reviewStaged', () => requireReady() && chat.show('/review staged'));
    registerReviewCommands(findings, (id, run) => register(id, run as (...args: never[]) => unknown), {
        show: (prompt, route) => requireReady() && chat.show(prompt, route),
    });
    register('brokspace.runSkill', async (arg?: unknown) => {
        const root = model.root;
        if (!root || !requireReady()) {
            return;
        }
        let skill = typeof arg === 'string' ? arg : (arg as Item | undefined)?.skill;
        if (!skill) {
            const skills = await model.brok.skills(root);
            const pick = await vscode.window.showQuickPick(
                skills.filter((s) => s.user_invoked).map((s) => ({ label: s.name, description: s.source, detail: s.description })),
                { placeHolder: t('Run a Quick Skill with your model') },
            );
            skill = pick?.label;
        }
        if (!skill) {
            return;
        }
        const input = await vscode.window.showInputBox({
            prompt: t('What should {0} work on?', skill),
            placeHolder: t('A task, a question, a file…'),
        });
        if (input !== undefined) {
            chat.show(`/skill ${skill} ${input}`);
        }
    });
    register('brokspace.commitMessage', async () => {
        const root = model.root;
        if (!root || !requireReady()) {
            return;
        }
        const git = vscode.extensions.getExtension<GitExtension>('vscode.git');
        const api = (git?.isActive ? git.exports : await git?.activate())?.getAPI(1);
        const repository = api?.repositories.find((repo) => root.startsWith(repo.rootUri.fsPath)) ?? api?.repositories[0];
        await vscode.window.withProgress(
            { location: vscode.ProgressLocation.SourceControl, title: t('Writing the commit message from the staged changes…') },
            async () => {
                try {
                    const text = await model.brok.commitMessage(root);
                    if (repository) {
                        repository.inputBox.value = text;
                    } else {
                        await vscode.env.clipboard.writeText(text);
                        void showInformationMessage(t('Commit message copied to the clipboard.'));
                    }
                } catch (error) {
                    void offerReport(t('Brokspace could not write the commit message: {0}', message(error)), {
                        title: 'brok commit --print failed',
                        whatHappened: message(error),
                        steps: 'brok commit --print',
                    });
                }
            },
        );
    });

    // ---------------------------------------------------------------- memory
    register('brokspace.remember', (initial?: { body?: string }) => requireReady() && remember(memory, initial?.body));
    register('brokspace.rememberSelection', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.selection.isEmpty || !requireReady()) {
            return;
        }
        const { start, end } = editor.selection;
        const code = editor.document.getText(editor.selection).trim();
        const where = `${vscode.workspace.asRelativePath(editor.document.uri)}:${start.line + 1}-${end.line + 1}`;
        await remember(memory, `\`${where}\`\n\n\`\`\`${editor.document.languageId}\n${code}\n\`\`\``);
    });
    register('brokspace.openMemory', async (target?: Memory) => {
        if (target?.path) {
            await vscode.window.showTextDocument(vscode.Uri.file(target.path), { preview: true });
        }
    });
    register('brokspace.forgetMemory', async (arg?: unknown) => {
        if (!requireReady()) {
            return;
        }
        let target = (arg as Item | undefined)?.memory ?? (isMemory(arg) ? arg : undefined);
        if (!target) {
            await memory.ensureLoaded();
            const pick = await vscode.window.showQuickPick(
                memory.memories.map((m) => ({
                    label: `$(${kindIcon(m.kind)}) ${m.title}`,
                    description: `${m.kind} · ${m.scope}`,
                    memory: m,
                })),
                { placeHolder: t('Choose a memory to forget') },
            );
            target = pick?.memory;
        }
        const forget = t('Forget');
        if (target && (await showWarningMessage(t('Forget "{0}"?', target.title), { modal: true }, forget)) === forget) {
            await memory.forget(target).catch((error) => showErrorMessage(message(error)));
        }
    });

    // ---------------------------------------------------------------- engineering knowledge
    // Confirming and dismissing have no command: they are asked from the memory they are about.
    const showKnowledge = async (feature: 'decisions' | 'review') => {
        if (!requireReady()) {
            return;
        }
        if ((await knowledge.settled())[feature]) {
            openSettings('memory', { memoryTab: feature });
        } else {
            knowledge.explainUnavailable();
        }
    };
    register('brokspace.showDecisions', () => showKnowledge('decisions'));
    register('brokspace.reviewMemories', () => showKnowledge('review'));
    register('brokspace.buildContextPack', async () => {
        if (requireReady()) {
            await chat.buildPack();
        }
    });

    // ---------------------------------------------------------------- linked workspaces
    register('brokspace.addLink', () => requireReady() && openSettings('links', { addLink: true }));
    register('brokspace.syncLinks', async (arg?: unknown) => {
        const root = model.root;
        if (!root || !requireReady()) {
            return;
        }
        const name = (arg as Item | undefined)?.link?.name;
        await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: t('Syncing linked workspaces…') },
            async () => {
                try {
                    const failed = (await model.brok.syncLinks(root, name ? [name] : [])).filter((result) => result.error);
                    if (failed.length) {
                        void showWarningMessage(failed.map((result) => `${result.name}: ${result.error}`).join('\n'));
                    } else {
                        void showInformationMessage(t('Linked workspaces are up to date.'));
                    }
                } catch (error) {
                    void showErrorMessage(message(error));
                }
            },
        );
        await model.refresh();
    });
    register('brokspace.removeLink', async (arg?: unknown) => {
        const root = model.root;
        if (!root || !requireReady()) {
            return;
        }
        let name = (arg as Item | undefined)?.link?.name;
        if (!name) {
            const links = model.ready?.status.links ?? [];
            name = (await vscode.window.showQuickPick(links.map((link) => ({ label: link.name, description: link.git ?? link.root }))))
                ?.label;
        }
        const unlink = t('Unlink');
        if (
            name &&
            (await showWarningMessage(
                t('Unlink {0}? Its folder is not touched; the copy and index Brokspace keeps for it are deleted.', name),
                { modal: true },
                unlink,
            )) === unlink
        ) {
            await model.brok.removeLink(root, name).catch((error) => showErrorMessage(message(error)));
            await model.refresh();
        }
    });

    // ---------------------------------------------------------------- settings, diagnostics, reports
    register('brokspace.settings', (section?: unknown) => openSettings(isSection(section) ? section : 'overview'));
    register('brokspace.showDiagnostics', () => openSettings('diagnostics'));
    register('brokspace.reportBug', (bug?: unknown) =>
        openSettings('report', { bug: typeof bug === 'object' && bug ? (bug as Partial<BugInput>) : { repo: 'vscode' } }),
    );

    // ---------------------------------------------------------------- Brok Agents
    register('brokspace.openAgents', (arg?: unknown) => agents.show(typeof arg === 'string' ? arg : undefined));
    register('brokspace.newAgent', () => agents.show(undefined, true));
    const runOf = (arg: unknown): string | undefined => (typeof arg === 'string' ? arg : (arg as Item | undefined)?.run?.id);
    for (const [id, action] of [
        ['brokspace.pauseRun', 'pause'],
        ['brokspace.resumeRun', 'resume'],
        ['brokspace.stopRun', 'stop'],
    ] as const) {
        register(id, async (arg?: unknown) => {
            const run = runOf(arg);
            if (run) {
                await runs.control(action, run).catch((error) => showErrorMessage(message(error)));
            }
        });
    }
    register('brokspace.clearRuns', () => runs.clearEnded());

    // ---------------------------------------------------------------- service, setup, shards
    let settingUp: Promise<boolean> | undefined;
    const setupWorkspace = async (): Promise<boolean> => {
        let withAgentFiles = false;
        const root = model.root;
        if (root) {
            const plan = await model.brok.run(root, AGENT_PLAN_ARGS);
            const files = parseAgentPlan(plan.code, plan.stdout);
            if (!files || files.length > 0) {
                const add = t('Add Agent Files');
                const without = t('Set Up Without Them');
                const choice = await showInformationMessage(
                    t('Also add files so your coding agents can use Brokspace?'),
                    {
                        modal: true,
                        detail: files
                            ? t(
                                  'Setting up indexes this folder in .brokspace/. These would also be written into your project: {0}',
                                  files.join(', '),
                              )
                            : t(
                                  'Setting up indexes this folder in .brokspace/. Agent files (Quick Skills and MCP settings) would also be written into your project; this brok cannot list them, update it to see the list.',
                              ),
                    },
                    add,
                    without,
                );
                if (!choice) {
                    return false;
                }
                withAgentFiles = choice === add;
            }
        }
        return runInOutput(t('Setting up Brokspace'), setupArgs(withAgentFiles), t('Brokspace is ready.'), true);
    };
    register('brokspace.setup', () => {
        settingUp ??= (async () => {
            chat.setBusy('setup');
            return setupWorkspace();
        })().finally(() => {
            settingUp = undefined;
            chat.setBusy(undefined);
        });
        return settingUp;
    });
    register('brokspace.start', () => runQuiet(['start'], t('Brokspace started.')));
    register('brokspace.stop', () => runQuiet(['stop'], t('Brokspace stopped.')));
    register('brokspace.restart', () => runQuiet(['restart'], t('Brokspace restarted.')));
    register('brokspace.reindex', () => runInOutput(t('Rebuilding the index'), ['index', '--rebuild'], t('Index rebuilt.')));
    register('brokspace.doctor', () => runInOutput(t('Brokspace doctor'), ['doctor']));
    register('brokspace.showLogs', () => runInOutput(t('Brokspace logs'), ['logs']));
    register('brokspace.connectAgents', () =>
        runInOutput(
            t('Connecting coding agents'),
            ['setup', 'agents', '--yes'],
            t('Coding agents connected: they can search and remember through Brokspace.'),
        ),
    );
    register('brokspace.exportSkills', () =>
        runInOutput(t('Exporting Quick Skills'), ['skill', 'export'], t('Quick Skills exported to your coding agents.')),
    );
    register('brokspace.exportHandover', async () => {
        const root = model.root;
        if (!root || !requireReady()) {
            return;
        }
        if (!isAtLeast(model.ready?.info.version, HANDOVER_BROK_VERSION)) {
            void showInformationMessage(
                t('The handover document needs brok {0} or newer. Run "brok upgrade" in a terminal.', HANDOVER_BROK_VERSION),
            );
            return;
        }
        try {
            // An unsaved document: the developer reads it before deciding where it goes.
            const content = await model.brok.handover(root);
            const document = await vscode.workspace.openTextDocument({ language: 'markdown', content });
            await vscode.window.showTextDocument(document, { preview: false });
        } catch (error) {
            void showErrorMessage(t('Brokspace could not write the handover document: {0}', message(error)));
        }
    });
    register('brokspace.importSkill', (arg?: unknown) => requireReady() && importSkill(model, arg));
    // A link from the Hub, and "Install from the Hub...": one typed request, checked, one at a time (ADR 0041).
    const installFlow: InstallFlow = new ConsentInstall(model, output);
    const installLinks = new InstallLinks(model, installFlow);
    context.subscriptions.push(installLinks);
    // From the Shard Hub tab the source comes as the argument (a folder it already showed the permissions of).
    register('brokspace.installShard', async (arg?: unknown): Promise<boolean> => {
        const typed =
            typeof arg === 'string' && arg.trim()
                ? arg.trim()
                : await vscode.window.showInputBox({
                      prompt: t(
                          'Install a shard: namespace/name, a git URL or a local folder. The next screen shows what it asks for, and nothing is installed without your click.',
                      ),
                      placeHolder: 'https://github.com/someone/some-shard',
                  });
        if (!typed) {
            return false;
        }
        const parsed = parseInstallInput(typed);
        if (!parsed.ok) {
            void showWarningMessage(
                t('That is not something Brokspace can install: use namespace/name, a git URL or the path of a folder.'),
            );
            return false;
        }
        return installLinks.install(parsed.source);
    });
    register('brokspace.removeShard', async (arg?: unknown): Promise<boolean> => {
        let name = typeof arg === 'string' ? arg : (arg as Item | undefined)?.shard?.name;
        if (!name) {
            const shards = (model.ready?.status.shards ?? []).filter(canRemove);
            name = (await vscode.window.showQuickPick(shards.map((shard) => ({ label: shard.name, description: shard.version }))))?.label;
        }
        const remove = t('Remove');
        if (name && (await showWarningMessage(t('Remove the shard {0}?', name), { modal: true }, remove)) === remove) {
            return runQuiet(['shard', 'remove', name], t('Removed {0}.', name));
        }
        return false;
    });
    register('brokspace.showShardHub', () => chat.showShardHub());
    register('brokspace.addProvider', async () => {
        const root = model.root;
        if (!root || !requireReady()) {
            return;
        }
        const name = await vscode.window.showInputBox({
            prompt: t('Name of the provider (letters, digits, dashes)'),
            placeHolder: 'openrouter',
            validateInput: (value) =>
                /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value) ? undefined : t('Use letters, digits, dashes and underscores.'),
        });
        const baseUrl =
            name &&
            (await vscode.window.showInputBox({
                prompt: t('Base URL of its OpenAI-compatible API, up to /v1'),
                value: 'http://localhost:11434/v1',
            }));
        const llm = baseUrl && (await vscode.window.showInputBox({ prompt: t('Model name'), placeHolder: 'qwen2.5-coder:7b' }));
        if (!name || !baseUrl || !llm) {
            return;
        }
        const keyEnv = await vscode.window.showInputBox({
            prompt: t('Environment variable with its API key (leave empty for local servers)'),
            placeHolder: 'OPENROUTER_API_KEY',
        });
        try {
            await model.brok.setConfig(root, `llm.providers.${name}`, {
                base_url: baseUrl,
                model: llm,
                ...(keyEnv ? { api_key_env: keyEnv } : {}),
            });
            void showInformationMessage(t('Added {0}. Make it the default in Brokspace settings.', name));
        } catch (error) {
            void showErrorMessage(message(error));
        }
        await model.refresh();
    });
    register('brokspace.refresh', () => model.refresh());
    register('brokspace.nextStep', async () => {
        const step = nextStep(model.ready?.status.readiness);
        if (!step) {
            void showInformationMessage(t('Brokspace has no step to suggest.'));
            return;
        }
        const run: Record<NextStep, () => unknown> = {
            rebuildIndex: () => vscode.commands.executeCommand('brokspace.reindex'),
            downloadSearchModel: () => runInOutput(stepLabel(step), ['model', 'download'], undefined, true),
            index: () => runInOutput(stepLabel(step), ['index'], undefined, true),
            restart: () => vscode.commands.executeCommand('brokspace.restart'),
            start: () => vscode.commands.executeCommand('brokspace.start'),
            // The same screen as any shard: what brok-agent asks for is shown, and nothing is installed without a click.
            installAgent: async () => {
                await installLinks.install({ kind: 'git', url: 'https://github.com/brokspace/brok-agent' });
            },
            setup: () => vscode.commands.executeCommand('brokspace.setup'),
            upgrade: () => showInformationMessage(t('Run "brok upgrade" in a terminal, then refresh.')),
            logs: () => vscode.commands.executeCommand('brokspace.showLogs'),
            chooseModel: () => settings.show('model'),
        };
        await run[step]();
    });
    register('brokspace.installHelp', () => vscode.env.openExternal(vscode.Uri.parse(INSTALL_URL)));

    // A workspace set up before the agent was there gains it by being set up again.
    const offerAgentSetup = (done: string) => {
        const shards = model.ready?.status.shards;
        const missing = shards && !shards.some((shard) => shard.name === 'brok-agent');
        const setUp = t('Set Up Workspace');
        void showInformationMessage(
            missing ? `${done} ${t('Set up this folder again to add the agent to it.')}` : done,
            ...(missing ? [setUp] : []),
        ).then((choice) => choice === setUp && vscode.commands.executeCommand('brokspace.setup'));
    };

    /** Says why the brok that is there cannot be used, with the way out. */
    const reportUnusable = (info: BrokInfo) => {
        const runtime = t('Get the Runtime');
        const guide = t('Install Guide');
        void showErrorMessage(
            info.missingRuntime
                ? t('brok cannot start: Windows is missing the Microsoft Visual C++ Redistributable (x64).')
                : t('brok does not start ({0}): {1}', info.path, info.error ?? ''),
            ...(info.missingRuntime ? [runtime, guide] : [guide]),
        ).then((choice) => {
            if (choice === runtime) {
                void vscode.env.openExternal(vscode.Uri.parse(VC_RUNTIME_URL));
            } else if (choice === guide) {
                void vscode.commands.executeCommand('brokspace.installHelp');
            }
        });
    };

    register('brokspace.checkBrok', async () => {
        const state = await model.reloadBrok();
        if (state.kind === 'no-brok') {
            if (state.info.broken) {
                reportUnusable(state.info);
            } else {
                void showWarningMessage(t('brok was not found yet. Install it, then check again.'));
            }
        } else if (state.kind !== 'loading' && state.info?.version) {
            void showInformationMessage(t('Found brok {0} at {1}.', state.info.version, state.info.path));
        }
    });

    // Download brok on first use, only with the user's consent and never over an existing install.
    let installing: Promise<boolean> | undefined;
    const installBrokCommand = (): Promise<boolean> => {
        installing ??= (async () => {
            const asset = assetName();
            if (!asset) {
                void showWarningMessage(t('There is no brok download for this platform. Install it by hand: {0}', INSTALL_URL));
                return false;
            }
            const confirm = t('Download');
            const answer = await showInformationMessage(
                t(
                    'Brokspace needs brok and brok-agent, which answers questions. Download both from {0} (about 160 to 235 MB)? Each is checked against its published SHA-256, kept in the extension storage folder and needs no administrator rights.',
                    'https://github.com/brokspace',
                ),
                { modal: true },
                confirm,
            );
            if (answer !== confirm) {
                return false;
            }
            try {
                chat.setBusy('install');
                const abort = new AbortController();
                const title = t('Downloading brok');
                activeTask = { abort, title };
                let task: TaskDetail = { title, text: '', cancellable: true };
                chat.setTask(task);
                let installed: Awaited<ReturnType<typeof installBrok>>;
                try {
                    installed = await vscode.window.withProgress(
                        { location: vscode.ProgressLocation.Window, title: `${title}…` },
                        async (progress) => {
                            let last = 0;
                            let downloading = '';
                            return installBrok({
                                storageDir: context.globalStorageUri.fsPath,
                                signal: abort.signal,
                                onProgress: (received, total, program) => {
                                    if (!total) {
                                        return;
                                    }
                                    const percent = Math.floor((received / total) * 100);
                                    if (program !== downloading) {
                                        // The bar starts over for each of the two files.
                                        progress.report({ increment: -last, message: program });
                                        downloading = program;
                                        last = 0;
                                    }
                                    progress.report({ increment: percent - last, message: `${program} ${percent}%` });
                                    last = percent;
                                    task = { ...task, text: `${program} ${percent}%`, percent };
                                    chat.setTask(task);
                                },
                            });
                        },
                    );
                } finally {
                    activeTask = undefined;
                    chat.setTask(undefined);
                }
                const state = await model.reloadBrok();
                // Back to the checklist, at the step that follows (or at what is wrong).
                chat.resumeGuide();
                chat.show();
                if (state.kind === 'no-brok') {
                    reportUnusable(state.info);
                    return false;
                }
                offerAgentSetup(t('brok {0} and brok-agent {1} installed.', installed.tag, installed.agent.tag));
                return true;
            } catch (error) {
                if (!(error instanceof Error && error.name === 'AbortError')) {
                    const cause = networkCause(error);
                    const retry = t('Try Again');
                    const guide = t('Install Guide');
                    void showErrorMessage(
                        cause
                            ? t(
                                  'brok could not be downloaded because GitHub was not reached ({0}). Check your connection and proxy settings, then try again.',
                                  cause,
                              )
                            : t('Could not install brok: {0}', message(error)),
                        retry,
                        guide,
                    ).then((choice) => {
                        if (choice === retry) {
                            void vscode.commands.executeCommand('brokspace.installBrok');
                        } else if (choice === guide) {
                            void vscode.commands.executeCommand('brokspace.installHelp');
                        }
                    });
                }
                return false;
            }
        })().finally(() => {
            installing = undefined;
            chat.setBusy(undefined);
        });
        return installing;
    };
    register('brokspace.installBrok', installBrokCommand);

    void model.refresh().then(async (state) => {
        // A download by an earlier version brought brok alone.
        const storage = context.globalStorageUri.fsPath;
        if (
            state.kind !== 'no-brok' &&
            state.kind !== 'loading' &&
            state.kind !== 'no-folder' &&
            lacksAgent(storage) &&
            model.brok.executable.startsWith(storage)
        ) {
            const add = t('Download brok-agent');
            const choice = await showWarningMessage(
                t('The brok that Brokspace downloaded has no agent, so questions cannot be answered.'),
                add,
            );
            if (choice === add) {
                await installBrokCommand();
            }
            return;
        }
        if (state.kind === 'no-brok' && state.info.broken) {
            reportUnusable(state.info);
            return;
        }
        if (state.kind !== 'no-brok' || context.globalState.get<boolean>('brokspace.skipInstallPrompt')) {
            return;
        }
        const install = t('Install brok');
        const never = t('Do not ask again');
        const choice = await showInformationMessage(
            t('Brokspace needs the brok command line tool, which was not found.'),
            install,
            t('Install guide'),
            never,
        );
        if (choice === install) {
            await installBrokCommand();
        } else if (choice === never) {
            await context.globalState.update('brokspace.skipInstallPrompt', true);
        } else if (choice) {
            await vscode.env.openExternal(vscode.Uri.parse(INSTALL_URL));
        }
    });
    void announceUpdate(context);
    void checkForUpdate(context, false);
    return { state: () => model.state.kind, handleInstallLink: (uri) => installLinks.handleUri(uri) };
}

export function deactivate(): void {}

const LAST_SEEN_VERSION = 'brokspace.lastSeenVersion';

/** After an update, once: say so and offer the changelog. A first install says nothing here. */
async function announceUpdate(context: vscode.ExtensionContext): Promise<void> {
    const current = String(context.extension.packageJSON.version ?? '');
    const kind = announcement(context.globalState.get<string>(LAST_SEEN_VERSION), current);
    await context.globalState.update(LAST_SEEN_VERSION, current);
    if (kind !== 'updated') {
        return;
    }
    const open = t('See what changed');
    const choice = await showInformationMessage(t('Brokspace was updated to {0}.', current), open);
    if (choice === open) {
        await vscode.commands.executeCommand('brokspace.whatsNew');
    }
}

const LAST_UPDATE_CHECK = 'brokspace.lastUpdateCheck';
const LAST_OFFERED_VERSION = 'brokspace.lastOfferedVersion';

/**
 * Asks GitHub whether a newer version of this extension exists. Automatic only when
 * `brokspace.updates.check` is on (off by default), at most once a day, and each version is offered once;
 * the command asks right away and always answers.
 */
async function checkForUpdate(context: vscode.ExtensionContext, manual: boolean): Promise<void> {
    if (!manual) {
        const enabled = vscode.workspace.getConfiguration('brokspace').get<boolean>('updates.check', false);
        if (!enabled || !checkDue(context.globalState.get<number>(LAST_UPDATE_CHECK), Date.now())) {
            return;
        }
    }
    const current = String(context.extension.packageJSON.version ?? '');
    try {
        await context.globalState.update(LAST_UPDATE_CHECK, Date.now());
        const release = newerRelease(current, await latestExtensionRelease(fetch, AbortSignal.timeout(10_000)));
        if (!release) {
            if (manual) {
                void showInformationMessage(t('Brokspace {0} is the latest version.', current));
            }
            return;
        }
        if (!manual && context.globalState.get<string>(LAST_OFFERED_VERSION) === release.version) {
            return;
        }
        await context.globalState.update(LAST_OFFERED_VERSION, release.version);
        const open = t('Open the release page');
        const choice = await showInformationMessage(
            t(
                'Brokspace {0} is available. You have {1}. If you installed from the Marketplace, VS Code updates it by itself.',
                release.version,
                current,
            ),
            open,
        );
        if (choice === open) {
            await vscode.env.openExternal(vscode.Uri.parse(release.url));
        }
    } catch (error) {
        if (manual) {
            void showWarningMessage(t('Could not check for a newer version: {0}', message(error)));
        }
    }
}

/** Remember something: a title, then its kind and who sees it. */
async function remember(memory: MemoryStore, body?: string): Promise<void> {
    const title = await vscode.window.showInputBox({
        prompt: t('What should Brokspace remember? One line: a decision, a fact, a convention.'),
        placeHolder: t('Orders are idempotent per cart id'),
    });
    if (!title?.trim()) {
        return;
    }
    const kinds: [MemoryKind, string][] = [
        ['note', t('Note')],
        ['decision', t('Decision')],
        ['fact', t('Fact')],
        ['handoff', t('Handoff')],
    ];
    const kind = await vscode.window.showQuickPick(
        kinds.map(([id, label]) => ({ id, label: `$(${kindIcon(id)}) ${label}` })),
        { placeHolder: t('What is it?') },
    );
    if (!kind) {
        return;
    }
    const labels: Record<MemoryScope, string> = {
        private: t('Private: only me, this workspace'),
        shared: t('Shared: my team, through git'),
        global: t('Global: me, every workspace'),
    };
    const scope = await vscode.window.showQuickPick(
        memoryScopes(memory.isolated).map((id) => ({ id, label: labels[id] })),
        { placeHolder: t('Who should it be for?') },
    );
    if (!scope) {
        return;
    }
    try {
        const saved = await memory.save({ title, body, kind: kind.id, scope: scope.id });
        if (saved) {
            void showInformationMessage(t('Remembered: {0}', saved.title));
        }
    } catch (error) {
        void showErrorMessage(t('Brokspace could not remember it: {0}', message(error)));
    }
}

/** What works and what to do next. Only the fixed link runs a command; brok's words are plain text. */
function readinessTooltip(summary: string, readiness: Readiness): vscode.MarkdownString {
    const tooltip = new vscode.MarkdownString();
    tooltip.appendText(summary);
    for (const line of readinessLines(readiness)) {
        tooltip.appendMarkdown('\n\n');
        tooltip.appendText(line);
    }
    const step = nextStep(readiness);
    if (step) {
        tooltip.appendMarkdown(`\n\n---\n\n[${stepLabel(step)}](command:brokspace.nextStep)`);
        tooltip.isTrusted = { enabledCommands: ['brokspace.nextStep'] };
    }
    return tooltip;
}

/** Service state, readiness and model at a glance; opens the Brokspace view. */
function statusBar(model: BrokspaceModel): vscode.Disposable {
    const item = vscode.window.createStatusBarItem('brokspace.status', vscode.StatusBarAlignment.Left, 100);
    item.name = 'Brokspace';
    const update = (state: BrokspaceState) => {
        if (!vscode.workspace.getConfiguration('brokspace').get<boolean>('statusBar.enabled', true)) {
            item.hide();
            return;
        }
        item.backgroundColor = undefined;
        item.command = 'brokspace.open';
        switch (state.kind) {
            case 'ready': {
                const running = state.status.daemon?.running;
                const readiness = state.status.readiness;
                const broken = searchBroken(readiness);
                const percent = embeddedPercent(readiness);
                const icon = broken ? 'warning' : running ? 'pulse' : 'circle-slash';
                const named = llmName(state.status.llm);
                const llm = named ? ` · ${named}` : '';
                const progress = percent === undefined ? '' : ` · ${t('{0}% embedded', percent)}`;
                item.text = `$(${icon}) Brokspace${llm}${progress}`;
                if (broken) {
                    item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
                }
                const summary = running
                    ? t('Brokspace is running: the index follows your edits. Click to open.')
                    : t('Brokspace is stopped: start it for live indexing. Click to open.');
                const said = state.status.isolated ? `${summary} ${t('This workspace is isolated: global memories are off.')}` : summary;
                item.tooltip = readiness ? readinessTooltip(said, readiness) : said;
                break;
            }
            case 'not-initialized':
                item.text = `$(rocket) ${t('Set up Brokspace')}`;
                item.tooltip = t('This folder has no Brokspace workspace yet. Click to set it up.');
                break;
            case 'no-brok':
                item.text = `$(warning) ${state.info.broken ? t('brok does not start') : t('brok not found')}`;
                item.tooltip = t('Install brok to use Brokspace. Click for the steps.');
                item.command = 'brokspace.getStarted';
                item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
                break;
            case 'outdated':
                item.text = `$(warning) brok ${state.info.version ?? ''}`;
                item.tooltip = t('This extension needs brok {0} or newer. Run "brok upgrade" in a terminal.', MINIMUM_BROK_VERSION);
                item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
                break;
            case 'error':
                item.text = `$(error) Brokspace`;
                item.tooltip = state.message;
                item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
                break;
            default:
                item.hide();
                return;
        }
        item.show();
    };
    const listener = model.onDidChange(update);
    const settings = vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('brokspace.statusBar') && update(model.state));
    update(model.state);
    return vscode.Disposable.from(item, listener, settings);
}

/**
 * Offers `brok mcp` to the editor's AI (VS Code 1.101+), so agent mode and
 * other tools get Brokspace search and memory without `brok setup agents`.
 * Skipped when the workspace's .vscode/mcp.json already declares it.
 */
function registerMcp(context: vscode.ExtensionContext, model: BrokspaceModel): void {
    const lm = (vscode as unknown as { lm?: Record<string, unknown> }).lm;
    const register = lm?.registerMcpServerDefinitionProvider as
        | ((
              id: string,
              provider: { onDidChangeMcpServerDefinitions: vscode.Event<void>; provideMcpServerDefinitions(): unknown[] },
          ) => vscode.Disposable)
        | undefined;
    const Definition = (vscode as unknown as { McpStdioServerDefinition?: new (...args: unknown[]) => { cwd?: vscode.Uri } })
        .McpStdioServerDefinition;
    if (typeof register !== 'function' || !Definition) {
        return;
    }
    const changed = new vscode.EventEmitter<void>();
    let wasReady = false;
    context.subscriptions.push(
        changed,
        model.onDidChange((state) => {
            if ((state.kind === 'ready') !== wasReady) {
                wasReady = state.kind === 'ready';
                changed.fire();
            }
        }),
        vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('brokspace.mcp') && changed.fire()),
        register('brokspace.mcp', {
            onDidChangeMcpServerDefinitions: changed.event,
            provideMcpServerDefinitions: () => {
                const root = model.root;
                if (!root || !model.ready || !vscode.workspace.getConfiguration('brokspace').get<boolean>('mcp.enabled', true)) {
                    return [];
                }
                if (declaredInWorkspace(root)) {
                    return [];
                }
                const definition = new Definition('Brokspace', model.brok.executable, ['mcp'], {}, model.ready.info.version);
                definition.cwd = vscode.Uri.file(root);
                return [definition];
            },
        }),
    );
}

function isSection(value: unknown): value is SettingsSection {
    return typeof value === 'string' && (SECTIONS as string[]).includes(value);
}

function isMemory(value: unknown): value is Memory {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as Memory).id === 'string' &&
        typeof (value as Memory).scope === 'string'
    );
}

/** The part of the built-in Git extension's API used here. */
interface GitExtension {
    getAPI(version: 1): { repositories: { rootUri: vscode.Uri; inputBox: { value: string } }[] };
}
