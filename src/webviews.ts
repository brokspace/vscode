// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { type Answered, type AnswerSink, answer, sourceOf } from './chat';
import * as attach from './context';
import { Activity, ApprovalGate } from './core/activity';
import { destinationValue } from './core/agents';
import {
    type AgentCommand,
    agentsItem,
    agentUsage,
    assistantAgents,
    boundedResult,
    briefOf,
    doingText,
    matchRuns,
    parseAgentCommand,
    uniqueName,
    visible,
} from './core/assistant-agents';
import { CancelledError, isAtLeast, message } from './core/brok';
import { chooseRoute, isCommand, isRoute, type LocalCommand, parseLocalCommand, type Route } from './core/composer';
import {
    arrangePack,
    type ContextItem,
    chipOf,
    contextTurns,
    MAX_ITEM_CHARS,
    MAX_TOTAL_CHARS,
    packItem,
    withinBudget,
} from './core/context';
import { entryText, groupHistory, isHistoryKind } from './core/history';
import { engineUnsupported, notificationText } from './core/knowledge';
import { Latest } from './core/latest';
import { hasSecondarySidebar, localCommand, openChatCommands, runFirst } from './core/layout';
import { type Collaboration, type Flavor, levelLabel, parseLevelCommand } from './core/levels';
import { declaredInWorkspace, mcpStatus } from './core/mcp';
import { cliNameTaken, isAgentCli, knownCliPath, llmName, loginCommand } from './core/models';
import { emptyProgress, type Progress, readProgress } from './core/onboarding';
import type { AnswerRequest, BugInput, ContextPack, InstalledPocket, LinkInput } from './core/protocol';
import { parsePrCommand, type ReviewView } from './core/review';
import { isActive, suggestName as suggestAgentName } from './core/runs';
import { markInterrupted, readHistory, remove, rename, type StoredSession, titleFrom, upsert, writeHistory } from './core/sessions';
import {
    mayNameShard,
    parseShardCommand,
    runAgents,
    runnableShards,
    SAFE_CLI_BROK_VERSION,
    type ShardCatalog,
    type ShardCommand,
} from './core/shard-commands';
import { previewShard } from './core/shard-folder';
import type { ShardModelPick } from './core/shard-models';
import { enabledKey, isBuiltin } from './core/shards';
import { cite, noLinks, parseRequest, type SessionTurn } from './core/text';
import type { FormsController } from './forms';
import { chooseLevel, currentLevel, levelSupport, upgradeHint } from './levels';
import type { MemoryStore } from './memory';
import type { BrokspaceModel } from './model';
import { showErrorMessage, showInformationMessage, showWarningMessage } from './notify';
import type { ReviewFindings } from './review';
import type { AgentRuns } from './runs';
import { openHit } from './search';
import type {
    Busy,
    ChatTurn,
    ContextSource,
    HostMessage,
    Page,
    SettingsSection,
    ShowOptions,
    TaskDetail,
    WebviewMessage,
} from './webview-protocol';

const t = vscode.l10n.t;
/** Agent CLI executables the user picked in the file dialog: the only ones a webview may name. */
const chosenClis = new Set<string>();
/** One login terminal per provider: a second click shows it instead of opening another. */
const loginTerminals = new Map<string, vscode.Terminal>();
/** Results a search in the Assistant lists (the quick pick it replaced showed 20). */
const SEARCH_LIMIT = 20;

const HISTORY_KEY = 'brokspace.chat.history';
const ONBOARDING_KEY = 'brokspace.onboarding';
/** Read once, in any folder: opening a folder must not start the checklist over. */
const ACKNOWLEDGED_KEY = 'brokspace.acknowledged';

/** The VS Code settings of Brok Agents the Settings page may read and change. */
function isAgentSetting(key: string): key is 'notifications.steps' | 'agents.provider' {
    return key === 'notifications.steps' || key === 'agents.provider';
}

/** The smart forms' side of the editor, which the pages that show a form call into (`forms.*`). */
let forms: FormsController | undefined;

export function setFormsController(controller: FormsController): void {
    forms = controller;
}

let reviewFindings: ReviewFindings | undefined;

/** The review findings the Assistant steps through with `/pr` (#248). */
export function setReviewFindings(findings: ReviewFindings): void {
    reviewFindings = findings;
}

/** Shared by both webviews: RPC with brok, commands, opening files and links. */
abstract class BrokspaceWebview implements vscode.Disposable {
    protected panel: vscode.WebviewPanel | undefined;
    /** Every page showing this state: an editor tab and, for the chat, the sidebar view. */
    protected readonly webviews = new Set<vscode.Webview>();
    protected readonly disposables: vscode.Disposable[] = [];

    constructor(
        protected readonly context: vscode.ExtensionContext,
        protected readonly model: BrokspaceModel,
        protected readonly memory: MemoryStore,
        protected readonly page: Page,
        protected readonly title: string,
    ) {
        this.disposables.push(
            model.onDidChange(() => this.postState()),
            memory.onDidChange(() => this.postMemories()),
        );
    }

    dispose(): void {
        this.panel?.dispose();
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
    }

    /** Disposed with the page. */
    track(disposable: vscode.Disposable): void {
        this.disposables.push(disposable);
    }

    protected resourceRoots(): vscode.Uri[] {
        return [vscode.Uri.joinPath(this.context.extensionUri, 'dist'), vscode.Uri.joinPath(this.context.extensionUri, 'media')];
    }

    protected reveal(column: vscode.ViewColumn): vscode.WebviewPanel {
        if (this.panel) {
            this.panel.reveal(column);
            return this.panel;
        }
        const panel = vscode.window.createWebviewPanel(`brokspace.${this.page}`, this.title, column, {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: this.resourceRoots(),
        });
        panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon.png');
        this.attach(panel.webview, panel.onDidDispose.bind(panel));
        panel.onDidDispose(() => {
            this.panel = undefined;
        });
        this.panel = panel;
        return panel;
    }

    /** Shows the page in a webview (an editor tab or a sidebar view) and routes its messages here. */
    protected attach(webview: vscode.Webview, onDispose: (listener: () => void) => vscode.Disposable, page: Page = this.page): void {
        this.webviews.add(webview);
        webview.html = html(webview, this.context.extensionUri, page);
        webview.onDidReceiveMessage((msg: WebviewMessage) => this.onMessage(msg, webview), undefined, this.disposables);
        onDispose(() => this.webviews.delete(webview));
    }

    protected post(msg: HostMessage): void {
        for (const webview of this.webviews) {
            void webview.postMessage(msg);
        }
    }

    protected postState(): void {
        this.post({ type: 'state', state: this.model.state, root: this.model.root });
    }

    protected postMemories(): void {
        const { memories, isLoaded: loaded, error, review, reviewError } = this.memory;
        // The knowledge first, so a page never draws a review it may not show.
        this.post({ type: 'knowledge/state', knowledge: this.memory.knowledge.state });
        this.post({ type: 'memories', memories, loaded, error, review, reviewError });
    }

    protected async onMessage(msg: WebviewMessage, from?: vscode.Webview): Promise<void> {
        switch (msg.type) {
            case 'ready':
                this.postState();
                this.postMemories();
                this.onReady(from);
                return;
            case 'rpc':
                try {
                    this.post({ type: 'rpc', id: msg.id, result: await this.call(msg.method, msg.params ?? []) });
                } catch (error) {
                    this.post({ type: 'rpc', id: msg.id, error: message(error) });
                }
                return;
            case 'command':
                await vscode.commands.executeCommand(localCommand(msg.command, hasSecondarySidebar(vscode.version)), ...(msg.args ?? []));
                return;
            case 'open':
                if (this.model.root) {
                    await openHit(this.model.root, { path: msg.path, start_line: msg.line ?? 1, end_line: msg.endLine ?? msg.line ?? 1 });
                }
                return;
            case 'openFile':
                await vscode.window.showTextDocument(vscode.Uri.file(msg.path));
                return;
            case 'openExternal':
                await vscode.env.openExternal(vscode.Uri.parse(msg.url));
                return;
            default:
                this.onOtherMessage(msg);
        }
    }

    protected onReady(_from?: vscode.Webview): void {}

    protected onOtherMessage(_msg: WebviewMessage): void {}

    /** Adds a link; an isolated workspace asks first. `false` when nothing was added. */
    protected async addLink(root: string, link: LinkInput): Promise<boolean> {
        // The status may be a minute old, and isolation is turned on from a terminal.
        await this.model.refresh();
        const isolated = !!this.model.ready?.status.isolated;
        if (isolated) {
            const add = t('Add Anyway');
            const choice = await showWarningMessage(
                t(
                    'This workspace is isolated. {0} would be searched here: its content can reach your answers and coding agents. Add it?',
                    link.target,
                ),
                { modal: true },
                add,
            );
            if (choice !== add) {
                return false;
            }
        }
        await this.model.brok.addLink(root, link, isolated);
        return true;
    }

    /** The webview's calls into brok (with the workspace root) and the editor. */
    protected async call(method: string, params: unknown[]): Promise<unknown> {
        const brok = this.model.brok;
        const root = this.model.root ?? '';
        // Agent configs and Quick Skills are written in the workspace; never in the host's cwd.
        const needsRoot = () => {
            if (!root) {
                throw new Error(t('Open a folder first.'));
            }
        };
        switch (method) {
            case 'mcpStatus':
                return mcpStatus({
                    declared: !!root && declaredInWorkspace(root),
                    enabled: vscode.workspace.getConfiguration('brokspace').get<boolean>('mcp.enabled', true),
                    supported:
                        'McpStdioServerDefinition' in vscode &&
                        !!(vscode as unknown as { lm?: object }).lm &&
                        'registerMcpServerDefinitionProvider' in (vscode as unknown as { lm: object }).lm,
                    ready: !!this.model.ready,
                });
            case 'skills':
                return root ? brok.skills(root) : [];
            case 'agentStatus':
                needsRoot();
                return brok.agentStatus(root);
            case 'enableAgent':
                needsRoot();
                return brok.enableAgent(root, params[0] as string);
            case 'disableAgent':
                needsRoot();
                return brok.disableAgent(root, params[0] as string);
            case 'mcpServers':
                needsRoot();
                return brok.mcpServers(root);
            case 'exportSkills':
                needsRoot();
                return brok.exportSkills(root, params[0] === true, (event) => this.post({ type: 'agents/export', event }));
            case 'chooseExportFolder': {
                const picked = await vscode.window.showOpenDialog({
                    canSelectFolders: true,
                    canSelectFiles: false,
                    defaultUri: root ? vscode.Uri.file(root) : undefined,
                    openLabel: t('Choose'),
                });
                return picked?.[0] ? destinationValue(root, picked[0].fsPath) : undefined;
            }
            case 'llmModels':
                needsRoot();
                return brok.llmModels(root, params[0] as string | undefined);
            case 'takesShardRoles':
                needsRoot();
                return brok.takesShardRoles(root);
            case 'setShardModel': {
                needsRoot();
                const [shard, pick] = params as [string, ShardModelPick];
                const name = await brok.setShardModel(root, shard, pick);
                if (name === undefined) {
                    throw new Error(t('brok.yml changed since this page was shown. Pick the model again.'));
                }
                return name;
            }
            case 'llmCheck':
                needsRoot();
                return brok.llmCheck(root);
            case 'detectClis': {
                needsRoot();
                const location = params[0] as string | undefined;
                if (location && !knownCliPath(location, chosenClis, await brok.config(root))) {
                    throw new Error(t('Choose the executable with the file picker.'));
                }
                return brok.detectClis(root, location);
            }
            case 'addCli': {
                needsRoot();
                const [command, location, makeDefault, model] = params as [string, string | undefined, boolean, string | undefined];
                if (!isAgentCli(command)) {
                    throw new Error(t('{0} is not an agent CLI brok knows.', String(command)));
                }
                // Read now, not as the page last saw it: brok.yml can change while the page is open.
                const config = await brok.config(root);
                if (cliNameTaken(config, command)) {
                    throw new Error(t('A model named {0} already exists: remove or rename it first.', command));
                }
                if (location && !knownCliPath(location, chosenClis, config)) {
                    throw new Error(t('Choose the executable with the file picker.'));
                }
                return brok.addCli(root, command, location, makeDefault === true, typeof model === 'string' ? model.trim() : '');
            }
            case 'chooseCli': {
                const picked = await vscode.window.showOpenDialog({
                    canSelectFolders: false,
                    canSelectFiles: true,
                    openLabel: t('Choose'),
                });
                const location = picked?.[0]?.fsPath;
                if (location) {
                    chosenClis.add(location);
                }
                return location;
            }
            case 'cliLogin': {
                // The CLI's own login flow, in a terminal: brok and the extension never see the credentials.
                // The webview names a configured provider; what runs comes from the configuration and a fixed table.
                needsRoot();
                const login = loginCommand(await brok.config(root), String(params[0]));
                if (!login) {
                    throw new Error(t('{0} is not an agent CLI provider.', String(params[0])));
                }
                const open = loginTerminals.get(login.provider);
                if (open && open.exitStatus === undefined) {
                    open.show();
                    return undefined;
                }
                const located = login.pinned
                    ? ((await brok.detectClis(root, login.program)).find((d) =>
                          path.normalize(d.path).startsWith(path.normalize(login.program)),
                      )?.path ?? login.program)
                    : login.program;
                // No shell is involved: nothing is parsed or quoted. A Windows npm shim is a .cmd file, which cmd.exe starts.
                const shim = process.platform === 'win32' && !/\.exe$/i.test(located);
                const terminal = vscode.window.createTerminal({
                    name: t('{0} login', login.provider),
                    shellPath: shim ? (process.env.ComSpec ?? 'cmd.exe') : located,
                    shellArgs: shim ? ['/d', '/c', located, ...login.args] : login.args,
                });
                loginTerminals.set(login.provider, terminal);
                terminal.show();
                return undefined;
            }
            case 'shardInfo':
                needsRoot();
                return brok.shardInfo(root, params[0] as string);
            case 'previewShard':
                return previewShard(root, params[0] as string);
            case 'chooseShardFolder': {
                const picked = await vscode.window.showOpenDialog({
                    canSelectFolders: true,
                    canSelectFiles: false,
                    defaultUri: root ? vscode.Uri.file(root) : undefined,
                    openLabel: t('Choose'),
                });
                return picked?.[0]?.fsPath;
            }
            // The commands ask first, and show brok's output; they say whether it was done.
            case 'installShard':
                needsRoot();
                return vscode.commands.executeCommand('brokspace.installShard', params[0]);
            case 'removeShard':
                needsRoot();
                return vscode.commands.executeCommand('brokspace.removeShard', params[0]);
            case 'setShardEnabled': {
                needsRoot();
                const [name, enabled] = params as [string, boolean];
                // The shard that ships with brok runs the agent: switching it off is asked first.
                const builtin = this.model.ready?.status.shards?.find((shard) => shard.name === name);
                if (!enabled && builtin && isBuiltin(builtin)) {
                    const disable = t('Disable');
                    const answer = await showWarningMessage(
                        t('Disable {0}? It ships with brok, and the agent features of Brokspace depend on it.', name),
                        { modal: true },
                        disable,
                    );
                    if (answer !== disable) {
                        return false;
                    }
                }
                await brok.setConfig(root, enabledKey(name), enabled);
                await this.model.refresh();
                return true;
            }
            case 'brokSetting': {
                const key = String(params[0]);
                if (!isAgentSetting(key)) {
                    throw new Error(`unknown setting ${key}`);
                }
                return vscode.workspace.getConfiguration('brokspace').get<string>(key, key === 'agents.provider' ? '' : 'failures');
            }
            case 'setBrokSetting': {
                const [key, value] = params as [string, string];
                if (!isAgentSetting(key) || (key === 'notifications.steps' && !['off', 'failures', 'all'].includes(value))) {
                    throw new Error(`unknown setting ${key}`);
                }
                await vscode.workspace.getConfiguration('brokspace').update(key, value, vscode.ConfigurationTarget.Global);
                return undefined;
            }
            case 'config':
                return brok.config(root);
            case 'setConfig':
                return brok.setConfig(root, params[0] as string, params[1]);
            case 'unsetConfig':
                return brok.unsetConfig(root, params[0] as string);
            case 'stats':
                return brok.stats(root, params[0] as number);
            case 'doctor':
                return brok.doctor(this.model.root);
            case 'bugReport':
                return brok.bugReport(this.model.root, { ...(params[0] as BugInput), context: editorContext() });
            case 'addLink':
                return this.addLink(root, params[0] as Parameters<typeof brok.addLink>[1]);
            case 'removeLink':
                return brok.removeLink(root, params[0] as string);
            case 'syncLinks':
                return brok.syncLinks(root, (params[0] as string[] | undefined) ?? []);
            case 'saveMemory':
                return this.memory.save(params[0] as Parameters<MemoryStore['save']>[0]);
            case 'forgetMemory':
                return this.memory.forget(params[0] as Parameters<MemoryStore['forget']>[0]);
            case 'reloadMemories':
                return this.memory.refresh();
            case 'knowledgeMemory':
                needsRoot();
                return brok.memory(root, params[0] as string, params[1] as string);
            case 'knowledgeDecisions':
                needsRoot();
                return brok.decisions(root, String(params[0] ?? ''));
            case 'knowledgeDecision':
                needsRoot();
                return brok.decision(root, params[0] as string);
            // Both ask in the editor's own windows before anything happens.
            case 'knowledgeConfirm':
            case 'knowledgeDismiss': {
                needsRoot();
                const [scope, id] = params as [string, string];
                const done = await (method === 'knowledgeConfirm'
                    ? this.memory.knowledge.actions.confirm(scope, id)
                    : this.memory.knowledge.actions.dismiss(scope, id));
                if (done) {
                    await this.memory.refresh();
                }
                return done;
            }
            case 'openEvidence':
                return this.memory.knowledge.actions.openEvidence(params[0], params[1], params[2]);
            case 'openDecision':
                needsRoot();
                return this.memory.knowledge.actions.openDecision(params[0] as string);
            case 'copy':
                await vscode.env.clipboard.writeText(String(params[0] ?? ''));
                return undefined;
            case 'refresh':
                await this.model.refresh();
                return undefined;
            case 'chooseFolder': {
                const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: t('Link') });
                return picked?.[0]?.fsPath;
            }
            case 'confirm': {
                const [text, action] = params as [string, string];
                return (await showWarningMessage(text, { modal: true }, action)) === action;
            }
            case 'notify': {
                const [kind, text] = params as ['info' | 'error', string];
                void (kind === 'error' ? showErrorMessage(text) : showInformationMessage(text));
                return undefined;
            }
            default:
                if (method.startsWith('forms.') && forms) {
                    return forms.call(method, params, (msg) => this.post(msg));
                }
                throw new Error(`unknown method ${method}`);
        }
    }
}

/** Tells a page with forms that brok.yml changed under it. */
function followForms(webview: BrokspaceWebview, post: () => void): void {
    if (forms) {
        webview.track(forms.onDidChange(post));
    }
}

/** Brokspace settings, diagnostics and bug reports, in an editor tab. */
export class SettingsPanel extends BrokspaceWebview {
    protected pending: { section: SettingsSection; options: ShowOptions } | undefined;

    constructor(context: vscode.ExtensionContext, model: BrokspaceModel, memory: MemoryStore) {
        super(context, model, memory, 'settings', t('Brokspace Settings'));
        followForms(this, () => this.post({ type: 'forms/changed' }));
    }

    show(section: SettingsSection = 'overview', options: ShowOptions = {}): void {
        const fresh = !this.panel;
        this.reveal(vscode.ViewColumn.Active);
        if (section === 'memory') {
            void this.memory.ensureLoaded();
        }
        if (fresh) {
            this.pending = { section, options }; // sent once the page is ready
        } else {
            this.post({ type: 'show', section, options });
        }
    }

    protected override onReady(): void {
        if (this.pending) {
            this.post({ type: 'show', ...this.pending });
            this.pending = undefined;
        }
    }
}

/** The Integrations view of the side bar, and the same page in an editor tab for a long form. */
export class IntegrationsPanel extends BrokspaceWebview implements vscode.WebviewViewProvider {
    protected pending: string | undefined;

    constructor(context: vscode.ExtensionContext, model: BrokspaceModel, memory: MemoryStore) {
        super(context, model, memory, 'integrations', t('Brokspace Integrations'));
        followForms(this, () => this.post({ type: 'forms/changed' }));
    }

    resolveWebviewView(view: vscode.WebviewView): void {
        view.webview.options = { enableScripts: true, localResourceRoots: this.resourceRoots() };
        this.attach(view.webview, view.onDidDispose.bind(view));
    }

    /** Opens the page in an editor tab, on the form of `id` when given. */
    show(id?: string): void {
        const fresh = !this.panel;
        this.reveal(vscode.ViewColumn.Active);
        if (fresh) {
            this.pending = id;
        } else if (id) {
            this.post({ type: 'forms/open', id });
        }
    }

    protected override onReady(): void {
        if (this.pending) {
            this.post({ type: 'forms/open', id: this.pending });
            this.pending = undefined;
        }
    }
}

/** Brok Agents: run, monitor and manage agents, in an editor tab. */
export class AgentsPanel extends BrokspaceWebview {
    protected pending: { run?: string; form?: boolean } | undefined;
    protected providers: { names: string[]; fallback: string } = { names: [], fallback: '' };

    constructor(
        context: vscode.ExtensionContext,
        model: BrokspaceModel,
        memory: MemoryStore,
        protected readonly runs: AgentRuns,
    ) {
        super(context, model, memory, 'agents', t('Brok Agents'));
        this.disposables.push(
            runs.onDidChange(() => this.postAgents()),
            model.onDidChange(() => void this.loadProviders()),
            vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration('brokspace.agents') && this.postAgents()),
        );
    }

    /** Opens the page; `run` selects a run, `form` opens the New agent form. */
    show(run?: string, form = false): void {
        const fresh = !this.panel;
        this.reveal(vscode.ViewColumn.Active);
        if (fresh) {
            this.pending = { run, form };
        } else {
            this.post({ type: 'agents/show', run, form });
        }
    }

    protected override onReady(): void {
        void this.loadProviders();
        this.postAgents();
        if (this.pending) {
            this.post({ type: 'agents/show', ...this.pending });
            this.pending = undefined;
        }
    }

    protected async loadProviders(): Promise<void> {
        const root = this.model.ready ? this.model.root : undefined;
        if (!root) {
            return;
        }
        try {
            const config = await this.model.brok.config(root);
            this.providers = { names: Object.keys(config.llm.providers ?? {}), fallback: config.llm.default };
            this.postAgents();
        } catch {
            // The form offers the default model only.
        }
    }

    protected postAgents(): void {
        const chosen = vscode.workspace.getConfiguration('brokspace').get<string>('agents.provider', '');
        this.post({
            type: 'agents/state',
            view: {
                runs: this.runs.runs(),
                limit: this.runs.limit,
                connected: this.runs.connected,
                unavailable: this.runs.unavailable(),
                canStart: this.runs.stopped() || undefined,
                providers: this.providers.names,
                defaultProvider: this.providers.fallback,
                chosenProvider: this.providers.names.includes(chosen) ? chosen : '',
            },
        });
    }

    protected override async call(method: string, params: unknown[]): Promise<unknown> {
        switch (method) {
            case 'agentsStart': {
                const request = params[0] as { name: string; prompt: string; skills: string[]; provider?: string };
                return this.runs.start({
                    name: String(request.name ?? ''),
                    prompt: String(request.prompt ?? ''),
                    skills: Array.isArray(request.skills) ? request.skills.map(String) : [],
                    provider: request.provider ? String(request.provider) : undefined,
                });
            }
            case 'agentsControl': {
                const [action, id] = params as [string, string];
                if (action !== 'pause' && action !== 'resume' && action !== 'stop') {
                    throw new Error(`unknown action ${action}`);
                }
                return this.runs.control(action, String(id));
            }
            case 'agentsClear':
                this.runs.clearEnded();
                return undefined;
            default:
                return super.call(method, params);
        }
    }
}

/**
 * The Brokspace chat, in an editor tab next to the code: works in every
 * editor (VS Code, Cursor, Devin Desktop), with or without VS Code's chat.
 */
export class ChatPanel extends BrokspaceWebview {
    protected turns: ChatTurn[] = [];
    protected sessionId: string = crypto.randomUUID();
    protected running: vscode.CancellationTokenSource | undefined;

    constructor(
        context: vscode.ExtensionContext,
        model: BrokspaceModel,
        memory: MemoryStore,
        protected readonly runs: AgentRuns,
    ) {
        super(context, model, memory, 'chat', t('Brokspace Assistant'));
        this.history = readHistory(context.workspaceState.get(HISTORY_KEY));
        this.progress = readProgress(context.workspaceState.get(ONBOARDING_KEY));
        this.progress.acknowledged ||= context.globalState.get(ACKNOWLEDGED_KEY) === true;
        this.disposables.push(
            vscode.window.onDidChangeActiveTextEditor(() => this.postEditor()),
            vscode.window.onDidChangeTextEditorSelection(() => this.postEditor()),
            vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration('brokspace.chat') && this.postEditor()),
            vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration('brokspace.mcp') && this.postOnboarding()),
            // A new brok, a folder set up, or `brok level set` in a terminal: the level menu follows.
            model.onDidChange(() => void this.postLevel()),
            ...(reviewFindings ? [reviewFindings.onDidChange((view) => this.followReview(view))] : []),
            this.watchLevel(),
            // The named runs, from the table Brok Agents keeps: the strip and the runs in the conversation follow them.
            runs.onDidChange(() => this.postAgents()),
            model.onDidChange(() => this.postAgents()),
        );
    }

    /** What was last sent, so that a burst of answer chunks (which the chat does not show) sends nothing. */
    protected lastAgents = '';

    /** The named runs for the Assistant; `force` for a page that just opened. */
    protected postAgents(force = false): void {
        const agents = assistantAgents(this.runs.runs(), {
            limit: this.runs.limit,
            connected: this.runs.connected,
            unavailable: this.runs.unavailable(),
            canStart: this.runs.stopped() || undefined,
        });
        const key = JSON.stringify(agents);
        if (force || key !== this.lastAgents) {
            this.lastAgents = key;
            this.post({ type: 'assistant/agents', agents });
        }
    }

    /** The level of this workspace is kept in `.brokspace/local.yml`: the selector follows it at once. */
    protected watchLevel(): vscode.Disposable {
        const watcher = vscode.workspace.createFileSystemWatcher('**/.brokspace/local.yml');
        const changed = () => void this.postLevel();
        return vscode.Disposable.from(watcher, watcher.onDidCreate(changed), watcher.onDidChange(changed), watcher.onDidDelete(changed));
    }

    /** A message is being read as a `#shard` run: a second one is not taken meanwhile. */
    protected preparing = false;

    /** What `#` can run, and the models a run can be given, as brok lists them now. */
    protected async shardCatalog(): Promise<ShardCatalog> {
        const root = this.model.root;
        const ready = this.model.ready;
        if (!root || !ready) {
            return { shards: [], agents: [] };
        }
        const [skills, config] = await Promise.all([this.model.brok.skills(root), this.model.brok.config(root)]);
        const agents = runAgents(config, isAtLeast(ready.info.version, SAFE_CLI_BROK_VERSION));
        return {
            shards: runnableShards(skills, config, ready.status.shards),
            agents,
            defaultAgent: agents.find((agent) => agent.name === config.llm.default)?.name,
        };
    }

    /** `/level` in this conversation: passed to `brok ask` and `brok skill run` until `/level default` or a new chat. */
    protected levelOverride: Collaboration | undefined;

    /** Tells the composer what brok supports (levels, 0.21's modes or neither), the stored level and this conversation's. */
    async postLevel(): Promise<void> {
        const support = await levelSupport(this.model);
        if (this.levelOverride && this.levelOverride.flavor !== support) {
            this.levelOverride = undefined; // another brok: its names would not fit
        }
        const current = support === 'none' ? undefined : await currentLevel(this.model, support);
        this.post({ type: 'level/state', level: { support, current, override: this.levelOverride } });
    }

    /** Brokspace: Choose Level..., and the composer's level menu. */
    async chooseLevel(preset: Parameters<typeof chooseLevel>[1] = {}): Promise<boolean> {
        const changed = await chooseLevel(this.model, preset);
        if (changed) {
            // What was just picked applies: a `/level` of this conversation would hide it.
            this.levelOverride = undefined;
        }
        await this.postLevel();
        return changed;
    }

    /** `/level` (or `/mode`): answered here, without the LLM. */
    protected async runLevel(text: string, sink: AnswerSink): Promise<Answered> {
        const say = (answer: string): Answered => {
            sink.markdown(answer);
            return { text: answer, local: true };
        };
        const support = await levelSupport(this.model);
        if (support === 'none') {
            return say(upgradeHint());
        }
        const flavor: Flavor = support;
        const list = await this.model.brok.levelList(this.model.root ?? '', flavor).catch(() => undefined);
        const command = parseLevelCommand(text, flavor, list?.focuses);
        if (!command) {
            return say(upgradeHint());
        }
        const older = flavor === 'modes' ? `\n\n${upgradeHint('modes')}` : '';
        const label = (value: { level?: string; focus?: string } | undefined) => levelLabel(value, flavor, t);
        const stored = await currentLevel(this.model, flavor);
        const storedText = label(stored) ? `\`${label(stored)}\`` : t('the default (no level)');
        switch (command.kind) {
            case 'show':
                if (this.levelOverride) {
                    return say(
                        t(
                            'Level for this conversation: `{0}`. `/level default` goes back to {1}.',
                            label(this.levelOverride) ?? '',
                            storedText,
                        ) + older,
                    );
                }
                if (stored?.level) {
                    return say(
                        (stored.source === 'user'
                            ? t('Level in effect: {0}, your default. `/level <level>` changes it for this conversation.', storedText)
                            : t(
                                  'Level in effect: {0}, set for this workspace. `/level <level>` changes it for this conversation.',
                                  storedText,
                              )) + older,
                    );
                }
                return say(
                    t(
                        'No level is set: the agent works as it normally would. Try `/level copilot`, or pick one from the level menu below.',
                    ) + older,
                );
            case 'default':
                this.levelOverride = undefined;
                void this.postLevel();
                return say(t('Back to the stored level: {0}.', storedText));
            case 'set':
                this.levelOverride = command.collaboration;
                void this.postLevel();
                return say(
                    t(
                        'Level for this conversation: `{0}`. Questions and Quick Skills in this chat use it; `/level default` goes back to {1}.',
                        label(command.collaboration) ?? '',
                        storedText,
                    ) + older,
                );
            case 'invalid':
                switch (command.problem) {
                    case 'level':
                        return say(
                            flavor === 'levels'
                                ? t('Unknown level `{0}`. Use guided (1), copilot (2), autonomous (3) or default.', command.word)
                                : t('Unknown mode `{0}`. Use junior, pleno, senior or specialist.', command.word) + older,
                        );
                    case 'focus':
                        return say(t('Unknown focus `{0}`. Use one of: {1}.', command.word, (list?.focuses ?? []).join(', ')));
                    case 'focus-needs-specialist':
                        return say(t('A focus is for the specialist mode: `/level specialist {0}`.', command.word) + older);
                    default:
                        return say(t('`/level` takes a level and an optional focus. Ask your question in the next message.'));
                }
        }
    }

    /** What the composer needs to know about the editor: the active file, a selection, the send shortcut. */
    protected postEditor(): void {
        const editor = vscode.window.activeTextEditor;
        const root = this.model.root;
        const relative =
            editor && root && editor.document.uri.scheme === 'file' ? path.relative(root, editor.document.uri.fsPath) : undefined;
        const file = relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative.split(path.sep).join('/') : undefined;
        const sendWith =
            vscode.workspace.getConfiguration('brokspace').get<string>('chat.sendWith') === 'ctrlEnter' ? 'ctrlEnter' : 'enter';
        this.post({ type: 'editor/state', file, selection: !!editor && !editor.selection.isEmpty && file !== undefined, sendWith });
    }

    /** Shows the guided first run again (**Brokspace: Get Started**). */
    getStarted(): void {
        this.updateProgress({ dismissed: false, skipped: [], reopened: true });
    }

    /** Brings back a closed checklist where it stopped. */
    resumeGuide(): void {
        this.updateProgress({ dismissed: false, reopened: true });
    }

    /** Shows in the checklist that one of its actions is under way. */
    setBusy(busy: Busy | undefined): void {
        this.busy = busy;
        this.postOnboarding();
    }

    private busy: Busy | undefined;

    /** Shows, where the person is looking, how a long task is going (`undefined` when it ended). */
    setTask(task: TaskDetail | undefined): void {
        this.task = task;
        this.postOnboarding();
    }

    private task: TaskDetail | undefined;

    /** Starts a new conversation (the command, the composer's button). */
    newChat(): void {
        this.reset();
    }

    /** Stops the answer that is being written. */
    stop(): void {
        this.running?.cancel();
    }

    /** The saved conversations of this workspace (workspace storage: another workspace never sees them). */
    protected history: StoredSession[];

    /** Writes the current conversation to the history, when saving is on. */
    protected persist(id: string, turns: ChatTurn[]): void {
        if (!this.memory.sessionsEnabled || !turns.length) {
            return;
        }
        const session: StoredSession = {
            id,
            title: titleFrom(entryText(turns[0])),
            updatedAt: Date.now(),
            turns: structuredClone(turns),
        };
        this.history = upsert(this.history, session);
        void this.context.workspaceState.update(HISTORY_KEY, writeHistory(this.history));
    }

    protected saveHistory(history: StoredSession[]): void {
        this.history = history;
        void this.context.workspaceState.update(HISTORY_KEY, writeHistory(history));
    }

    /** Starts an empty conversation. */
    protected reset(): void {
        this.running?.cancel();
        this.turns = [];
        this.sessionId = crypto.randomUUID();
        this.attached = [];
        this.post({ type: 'chat/state', turns: this.turns });
        this.postOnboarding();
        this.postContext();
        this.levelOverride = undefined;
        void this.postLevel();
    }

    protected override async call(method: string, params: unknown[]): Promise<unknown> {
        switch (method) {
            case 'agentsControl': {
                const [action, id] = params as [string, string];
                if (action !== 'pause' && action !== 'resume' && action !== 'stop') {
                    throw new Error(`unknown action ${action}`);
                }
                const run = this.runs.table.get(String(id));
                if (action === 'stop') {
                    // It ends at once, and a stopped run cannot be continued: asked first.
                    const stop = t('Stop');
                    const choice = await showWarningMessage(
                        t('Stop {0}? It ends at once; what it wrote so far stays in Brok Agents.', run?.name ?? ''),
                        { modal: true },
                        stop,
                    );
                    if (choice !== stop) {
                        return false;
                    }
                }
                await this.runs.control(action, String(id));
                return true;
            }
            case 'agentResult': {
                const run = this.runs.table.get(String(params[0]));
                return run ? boundedResult(run.answer) : { text: '', truncated: false };
            }
            case 'shardCatalog':
                return this.shardCatalog();
            case 'levelList': {
                // The menu is opening: show what is stored now, `brok level set` in a terminal included.
                void this.postLevel();
                const support = await levelSupport(this.model);
                return support === 'none' ? { levels: [], focuses: [] } : this.model.brok.levelList(this.model.root ?? '', support);
            }
            case 'chooseLevel':
                return this.chooseLevel((params[0] as Parameters<typeof chooseLevel>[1]) ?? {});
            case 'sessions':
                return {
                    enabled: this.memory.sessionsEnabled,
                    ...groupHistory(
                        this.history,
                        (params[0] as string | undefined) ?? '',
                        isHistoryKind(params[1]) ? params[1] : undefined,
                    ),
                };
            case 'openSession': {
                const session = this.history.find((item) => item.id === params[0]);
                if (!session) {
                    return false;
                }
                this.running?.cancel();
                this.sessionId = session.id;
                this.attached = [];
                this.postContext();
                this.levelOverride = undefined;
                void this.postLevel();
                this.turns = markInterrupted(
                    structuredClone(session.turns),
                    t('Interrupted: the conversation was closed before this answer finished.'),
                );
                this.post({ type: 'chat/state', turns: this.turns });
                return true;
            }
            case 'renameSession': {
                const session = this.history.find((item) => item.id === params[0]);
                const title = session && (await vscode.window.showInputBox({ prompt: t('Rename the session'), value: session.title }));
                if (!session || title === undefined) {
                    return false;
                }
                this.saveHistory(rename(this.history, session.id, title));
                return true;
            }
            case 'deleteSession': {
                const action = t('Delete');
                if ((await showWarningMessage(t('Delete this session? This cannot be undone.'), { modal: true }, action)) !== action) {
                    return false;
                }
                const id = params[0] as string;
                this.saveHistory(remove(this.history, id));
                if (id === this.sessionId) {
                    this.reset();
                }
                return true;
            }
            case 'clearSessions': {
                const action = t('Delete all');
                if (
                    (await showWarningMessage(
                        t('Delete all the history of this workspace? This cannot be undone.'),
                        { modal: true },
                        action,
                    )) !== action
                ) {
                    return false;
                }
                this.saveHistory([]);
                this.reset();
                return true;
            }
            default:
                return super.call(method, params);
        }
    }

    /** The chat in the Brokspace sidebar: the home of the assistant. It shares this conversation with the editor tab. */
    resolveWebviewView(view: vscode.WebviewView): void {
        this.sidebar = view.webview;
        this.sidebarReady = false;
        // VS Code does not always set `focusedView` while the focus is inside a
        // webview view, so the view says it and the shortcuts use this key.
        const focused = (value: boolean) => void vscode.commands.executeCommand('setContext', 'brokspace.chatFocused', value);
        const listening = view.webview.onDidReceiveMessage((msg: WebviewMessage) => {
            if (msg.type === 'focus') {
                focused(msg.focused);
            } else if (msg.type === 'ready') {
                // Opened on History, Settings or Diagnostics before the page loaded: it starts on Chat.
                this.sidebarReady = true;
                for (const pending of this.pendingSidebar.splice(0)) {
                    void view.webview.postMessage(pending);
                }
            }
        });
        view.onDidDispose(() => {
            this.sidebar = undefined;
            this.sidebarReady = false;
            listening.dispose();
            focused(false);
        });
        view.webview.options = { enableScripts: true, localResourceRoots: this.resourceRoots() };
        this.attach(view.webview, view.onDidDispose.bind(view), 'workspace');
    }

    private sidebar: vscode.Webview | undefined;
    /** Whether the sidebar page has posted `ready` since it was (re)created. */
    private sidebarReady = false;
    /** What a sidebar still loading shows once it is ready, in order: History, a settings section or Diagnostics. */
    private readonly pendingSidebar: HostMessage[] = [];

    /** Sends `msg` to the sidebar, now or once its page has loaded. */
    private toSidebar(msg: HostMessage): void {
        if (this.sidebar && this.sidebarReady) {
            void this.sidebar.postMessage(msg);
        } else {
            this.pendingSidebar.push(msg);
        }
    }

    /**
     * Opens the sidebar on Settings (or Diagnostics, for `diagnostics` and
     * `report`) at `section`. An editor with no side bar gets `fallback`,
     * the settings in an editor tab.
     */
    showSettings(section: SettingsSection, options: ShowOptions, fallback: () => void): void {
        const commands = openChatCommands(hasSecondarySidebar(vscode.version));
        void runFirst(commands, (command) => vscode.commands.executeCommand(command)).then((opened) => {
            if (opened) {
                this.toSidebar({ type: 'show', section, options });
            } else {
                fallback();
            }
        });
    }

    /**
     * Opens the chat in the side bar (the Secondary Side Bar from VS Code 1.106,
     * the Activity Bar before); `prompt` is sent right away, by `route` (the
     * Assistant decides without one). An editor that can show neither gets the
     * chat in an editor tab.
     */
    show(prompt?: string, route?: Route): void {
        const commands = openChatCommands(hasSecondarySidebar(vscode.version));
        void runFirst(commands, (command) => vscode.commands.executeCommand(command)).then((opened) => {
            if (opened) {
                // A sidebar still loading starts on the chat; one already open may be on another tab.
                void this.sidebar?.postMessage({ type: 'chat/reveal' });
            } else {
                this.reveal(vscode.ViewColumn.Beside);
            }
        });
        this.sendPrompt(prompt, route);
    }

    /**
     * Opens the Assistant with its message box set to `route` and `draft` typed
     * in, for the person to finish and send (**Brokspace: Search the Workspace**
     * and **Ask Brokspace**).
     */
    compose(route: Route, draft?: string): void {
        const commands = openChatCommands(hasSecondarySidebar(vscode.version));
        const msg: HostMessage = { type: 'composer/set', route, draft };
        void runFirst(commands, (command) => vscode.commands.executeCommand(command)).then((opened) => {
            if (opened) {
                this.toSidebar({ type: 'chat/reveal' });
                this.toSidebar(msg);
            } else {
                this.reveal(vscode.ViewColumn.Beside);
                this.toPanel(msg);
            }
        });
    }

    /** Opens the sidebar on its History tab: the saved sessions of this workspace. */
    showHistory(): void {
        const commands = openChatCommands(hasSecondarySidebar(vscode.version));
        void runFirst(commands, (command) => vscode.commands.executeCommand(command)).then((opened) => {
            if (!opened) {
                void this.pickSession();
            } else {
                this.toSidebar({ type: 'history/reveal' });
            }
        });
    }

    /** Opens the sidebar on its Shard Hub tab. An editor with no side bar gets the Shards view. */
    showShardHub(): void {
        const commands = openChatCommands(hasSecondarySidebar(vscode.version));
        void runFirst(commands, (command) => vscode.commands.executeCommand(command)).then((opened) => {
            if (opened) {
                this.toSidebar({ type: 'hub/reveal' });
            } else {
                void vscode.commands.executeCommand('brokspace.shards.focus');
            }
        });
    }

    /** History for editors with no side bar: a quick pick of the saved sessions, opened in an editor tab. */
    private async pickSession(): Promise<void> {
        if (!this.history.length) {
            void showInformationMessage(t('No history in this workspace yet.'));
            return;
        }
        const picked = await vscode.window.showQuickPick(
            this.history.map((session) => ({
                label: session.title,
                description: new Date(session.updatedAt).toLocaleString(),
                id: session.id,
            })),
            { placeHolder: t('Open a session from the history') },
        );
        if (picked) {
            await this.call('openSession', [picked.id]);
            this.reveal(vscode.ViewColumn.Beside);
        }
    }

    /** The pages that have posted `ready`; what an editor tab is asked before that waits in `pendingFor`. */
    private readonly loaded = new WeakSet<vscode.Webview>();
    private readonly pendingFor = new WeakMap<vscode.Webview, HostMessage[]>();

    /** Sends `msg` to the editor tab once its page has loaded. */
    private toPanel(msg: HostMessage): void {
        const webview = this.panel?.webview;
        if (!webview) {
            return;
        }
        if (this.loaded.has(webview)) {
            void webview.postMessage(msg);
        } else {
            this.pendingFor.set(webview, [...(this.pendingFor.get(webview) ?? []), msg]);
        }
    }

    /** Opens the chat in an editor tab next to the code, for a larger canvas. */
    showInEditor(prompt?: string): void {
        this.reveal(vscode.ViewColumn.Beside);
        this.sendPrompt(prompt);
    }

    private sendPrompt(prompt?: string, route?: Route): void {
        // A page that is still loading gets the turn with the conversation once it is ready.
        if (prompt?.trim()) {
            void this.send(prompt, route);
        }
    }

    protected override onReady(from?: vscode.Webview): void {
        this.post({ type: 'chat/state', turns: this.turns });
        // The stored choices, or a page opened later (after a restart) would start the checklist from nothing.
        this.postOnboarding();
        this.postContext();
        this.postEditor();
        this.postAgents(true);
        void this.postLevel();
        // The editor tab was opened by a command that also asked for the message box.
        if (from) {
            this.loaded.add(from);
            for (const pending of this.pendingFor.get(from)?.splice(0) ?? []) {
                void from.postMessage(pending);
            }
        }
    }

    /** The guided first run: only the user's choices are stored, the rest comes from brok's state. */
    protected progress: Progress = emptyProgress();

    protected postOnboarding(): void {
        const mcpEnabled = vscode.workspace.getConfiguration('brokspace').get<boolean>('mcp.enabled', true);
        this.post({ type: 'onboarding/state', progress: this.progress, mcpEnabled, busy: this.busy, task: this.task });
    }

    protected updateProgress(patch: Partial<Progress>): void {
        this.progress = { ...this.progress, ...patch };
        void this.context.workspaceState.update(ONBOARDING_KEY, this.progress);
        this.postOnboarding();
    }

    /** Context attached to the conversation: shown as chips before anything is sent. */
    protected attached: ContextItem[] = [];

    protected postContext(): void {
        const { omitted } = withinBudget(this.attached);
        this.post({
            type: 'context/state',
            items: this.attached.map((item) => chipOf(item, omitted.includes(item))),
            limit: MAX_TOTAL_CHARS,
        });
    }

    /**
     * A Context Pack for `task` (asked for when empty), attached to the
     * conversation like any other context: nothing is sent until a question is.
     */
    async buildPack(task?: string): Promise<void> {
        const root = this.model.root;
        const knowledge = this.memory.knowledge;
        if (!root || !(await knowledge.settled()).pack) {
            knowledge.explainUnavailable();
            return;
        }
        // A slash command left in the box is not a task.
        const said = task?.trim().startsWith('/') ? '' : task?.trim();
        const about =
            said ||
            (
                await vscode.window.showInputBox({
                    prompt: t('What are you about to do? Brokspace collects the code, decisions and risks that bear on it.'),
                    placeHolder: t('Make refresh tokens expire sooner'),
                    ignoreFocusOut: true,
                })
            )?.trim();
        if (!about) {
            return;
        }
        const session = this.sessionId;
        try {
            const pack = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: t('Building the Context Pack…'), cancellable: true },
                (_progress, token) => {
                    const abort = new AbortController();
                    token.onCancellationRequested(() => abort.abort());
                    return this.packs(root, about, abort.signal);
                },
            );
            // A new chat started meanwhile: the pack was for the old one.
            if (session !== this.sessionId) {
                return;
            }
            const short = about.replace(/\s+/g, ' ');
            const label = t('Context Pack: {0}', short.length > 60 ? `${short.slice(0, 59)}…` : short);
            // One pack at a time: the new one is for the task at hand.
            const item = {
                ...packItem(crypto.randomUUID(), label, pack.pack),
                compare: pack.compare,
                compareNote: pack.compareNote,
                installed: pack.installed,
            };
            this.attached = [...this.attached.filter((existing) => existing.kind !== 'pack'), item];
            this.postContext();
            // Only now: opening the chat first would take the keyboard from the question about the task.
            this.show();
        } catch (error) {
            if (!(error instanceof CancelledError)) {
                void showErrorMessage(t('Brokspace could not build the Context Pack: {0}', notificationText(message(error))));
            }
        }
    }

    /**
     * The pack of the task and, with `brokspace.pack.compareEngines`, the graph
     * engine's pack beside it. A brok without `--engine` gives the default pack
     * only, and the view says so.
     */
    /** Opens `POCKET.md` of a pocket, or the source the user picks among it and its items. */
    private async openPocketSources(sources: string[]): Promise<void> {
        const files = sources.filter((source) => path.isAbsolute(source) && /\.(md|ya?ml|json)$/i.test(source));
        if (!files.length) {
            return;
        }
        const picked =
            files.length === 1
                ? files[0]
                : (
                      await vscode.window.showQuickPick(
                          files.map((file) => ({ label: path.basename(file), description: path.basename(path.dirname(file)), file })),
                          { placeHolder: t('Pocket sources: open one') },
                      )
                  )?.file;
        if (picked) {
            await vscode.window.showTextDocument(vscode.Uri.file(picked), { preview: true });
        }
    }

    private async packs(
        root: string,
        task: string,
        signal: AbortSignal,
    ): Promise<{ pack: ContextPack; compare?: ContextPack; compareNote?: string; installed?: InstalledPocket[] }> {
        // A brok without `shard list --json` lists no pockets: the panel shows those the pack used.
        const [packs, installed] = await Promise.all([
            this.enginePacks(root, task, signal),
            this.model.brok.shardPockets(root, signal).catch(() => undefined),
        ]);
        return { ...packs, installed };
    }

    private async enginePacks(
        root: string,
        task: string,
        signal: AbortSignal,
    ): Promise<{ pack: ContextPack; compare?: ContextPack; compareNote?: string }> {
        const brok = this.model.brok;
        if (!vscode.workspace.getConfiguration('brokspace').get<boolean>('pack.compareEngines', false)) {
            return { pack: await brok.contextPack(root, task, MAX_ITEM_CHARS, signal) };
        }
        const [lexical, graph] = await Promise.allSettled([
            brok.contextPack(root, task, MAX_ITEM_CHARS, signal, 'lexical'),
            brok.contextPack(root, task, MAX_ITEM_CHARS, signal, 'graph'),
        ]);
        if (lexical.status === 'rejected') {
            if (!engineUnsupported(lexical.reason)) {
                throw lexical.reason;
            }
            return {
                pack: await brok.contextPack(root, task, MAX_ITEM_CHARS, signal),
                compareNote: t('This brok has no pack engines (brok pack --engine): showing its only pack. Try "brok upgrade".'),
            };
        }
        if (graph.status === 'rejected') {
            return { pack: lexical.value, compareNote: t('The graph engine could not build a pack: {0}', message(graph.reason)) };
        }
        return { pack: lexical.value, compare: graph.value };
    }

    protected async addContext(source: ContextSource, task?: string): Promise<void> {
        const root = this.model.root;
        if (!root) {
            return;
        }
        if (source === 'pack') {
            await this.buildPack(task);
            return;
        }
        if (source === 'agents') {
            // The runs of Brok Agents, as text the user can see as a chip: nothing is sent until the question is.
            const item = agentsItem(crypto.randomUUID(), this.runs.runs(), t);
            if (item) {
                this.attached = [...this.attached.filter((existing) => existing.kind !== 'agents'), item];
            } else {
                void showInformationMessage(t('No agents have run yet. Start one with /agent <task>.'));
            }
            this.postContext();
            return;
        }
        // Brokspace's own exclusions apply to what is attached too.
        const exclude = await this.model.brok
            .config(root)
            .then((config) => config.index?.exclude ?? [])
            .catch(() => []);
        const found = await {
            diff: attach.gitDiff,
            tabs: attach.openTabs,
            folder: attach.pickFolder,
            file: attach.activeFile,
            selection: attach.selection,
            pick: attach.pickFiles,
            diagnostics: attach.diagnostics,
        }[source](root, exclude);
        for (const item of found.items) {
            // The same file or selection again replaces the earlier one instead of piling up.
            this.attached = [...this.attached.filter((existing) => existing.label !== item.label || existing.kind !== item.kind), item];
        }
        if (found.problem) {
            void showInformationMessage(found.problem);
        }
        this.postContext();
    }

    protected override onOtherMessage(msg: WebviewMessage): void {
        switch (msg.type) {
            case 'chat/send':
                void this.send(
                    msg.text,
                    isRoute(msg.route) ? msg.route : undefined,
                    msg.shard ? { agent: typeof msg.shard.agent === 'string' ? msg.shard.agent : undefined } : undefined,
                );
                return;
            case 'context/add':
                void this.addContext(msg.source, typeof msg.task === 'string' ? msg.task : undefined);
                return;
            case 'context/openPackItem': {
                // The page names the item; the path is the one brok gave, checked to stay in the workspace.
                const item = this.attached.find((attached) => attached.id === msg.id)?.pack?.items?.[msg.index];
                if (item) {
                    void this.memory.knowledge.actions.openEvidence(item.path, item.start_line, item.end_line);
                }
                return;
            }
            case 'context/packItem':
                if (['pin', 'unpin', 'drop', 'restore'].includes(msg.action) && Number.isInteger(msg.index)) {
                    this.attached = this.attached.map((item) => (item.id === msg.id ? arrangePack(item, msg.index, msg.action) : item));
                    this.postContext();
                }
                return;
            case 'context/openPocket': {
                // The page names the pocket by its place; the paths are those brok listed, opened read as files.
                const sources = this.attached.find((attached) => attached.id === msg.id)?.installed?.[msg.index]?.sources ?? [];
                void this.openPocketSources(sources);
                return;
            }
            case 'context/copyPack': {
                const item = this.attached.find((attached) => attached.id === msg.id && attached.kind === 'pack');
                if (item) {
                    void vscode.env.clipboard.writeText(item.text).then(() => showInformationMessage(t('Context Pack copied.')));
                }
                return;
            }
            case 'context/remove':
                this.attached = this.attached.filter((item) => item.id !== msg.id);
                this.postContext();
                return;
            case 'context/pin':
                this.attached = this.attached.map((item) => (item.id === msg.id ? { ...item, persistent: !item.persistent } : item));
                this.postContext();
                return;
            case 'chat/cancel':
                this.running?.cancel();
                return;
            case 'chat/new':
                this.reset();
                return;
            case 'onboarding/acknowledge':
                void this.context.globalState.update(ACKNOWLEDGED_KEY, true);
                this.updateProgress({ acknowledged: true });
                return;
            case 'onboarding/skip':
                this.updateProgress({ skipped: [...new Set([...this.progress.skipped, msg.step])] });
                return;
            case 'onboarding/resume':
                this.updateProgress({ skipped: this.progress.skipped.filter((id) => id !== msg.step), dismissed: false });
                return;
            case 'onboarding/dismiss':
                this.updateProgress({ dismissed: true, reopened: false });
                return;
            case 'onboarding/reopen':
                this.resumeGuide();
                return;
            case 'task/cancel':
                void vscode.commands.executeCommand('brokspace.cancelTask');
                return;
        }
    }

    /** Every action that changes something goes through here. */
    protected readonly gate = new ApprovalGate();

    /** Only the newest search of the Assistant runs: Stop, or a new chat, ends the brok process of the one before. */
    protected readonly searches = new Latest();

    /** `/search`, a message sent by Search, and `/remember`: answered here, without the LLM. */
    protected async runLocal(
        local: LocalCommand,
        sink: AnswerSink,
        activity: Activity,
        token: vscode.CancellationToken,
    ): Promise<Answered> {
        const root = this.model.root;
        if (!root || !this.model.ready) {
            throw new Error(t('Set up this folder first, with the command "Brokspace: Set Up Workspace".'));
        }
        if (!local.argument) {
            const text =
                local.command === 'search'
                    ? t('What should I look for? `/search where do we validate tokens`')
                    : t('Tell me what to remember: `/remember Orders are idempotent per cart id`');
            sink.markdown(text);
            return { text, local: true };
        }
        if (local.command === 'remember') {
            // A write: it goes through the gate, and typing the command is the approval.
            const action = {
                id: `remember-${crypto.randomUUID()}`,
                label: t('Saving a note to memory'),
                kind: 'write' as const,
                resources: [t('memory: {0}', local.argument)],
                run: () => this.memory.save({ title: local.argument, kind: 'note', source: 'vscode' }),
            };
            this.gate.request(action, true);
            activity.start(action.label, action.kind, action.resources, 'typed command');
            const outcome = await this.gate.execute(action);
            if (outcome.error || !outcome.value) {
                throw new Error(outcome.error ?? t('Brokspace could not save that memory.'));
            }
            const text = t('Remembered: {0}', outcome.value.title);
            sink.markdown(text);
            return { text, local: true };
        }
        sink.progress(t('Searching the index…'));
        const signal = this.searches.next();
        const stop = token.onCancellationRequested(() => this.searches.cancel());
        try {
            const hits = await this.model.brok.search(root, local.argument, SEARCH_LIMIT, signal);
            const text = hits.length
                ? hits.length === 1
                    ? t('1 result in the index')
                    : t('{0} results in the index', hits.length)
                : t('No results. Try other words, or check that the index is up to date.');
            sink.markdown(text);
            return { text, done: { sources: hits.map(sourceOf) }, local: true };
        } catch (error) {
            if (error instanceof CancelledError || token.isCancellationRequested) {
                return { text: '', local: true };
            }
            throw error;
        } finally {
            stop.dispose();
        }
    }

    /** The provider a run started from the Assistant asks: the one chosen in Settings, when brok still has it. */
    protected async agentProvider(root: string): Promise<string | undefined> {
        const chosen = vscode.workspace.getConfiguration('brokspace').get<string>('agents.provider', '');
        if (!chosen) {
            return undefined;
        }
        try {
            const config = await this.model.brok.config(root);
            return Object.keys(config.llm.providers ?? {}).includes(chosen) ? chosen : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * `/pr`: finds the pull request of this branch, reviews it with brok's deterministic report and draws the
     * findings step by step in the turn (#248). The turn follows the review until another one starts.
     */
    protected async runPullRequestReview(number: number | undefined, turn: ChatTurn, sink: AnswerSink): Promise<Answered> {
        const findings = reviewFindings;
        if (!findings) {
            throw new Error(t('Reviews in the editor are not available here.'));
        }
        sink.progress(number ? t('Looking for pull request #{0}…', number) : t('Looking for the pull request of this branch…'));
        const view = await findings.reviewPullRequest(number);
        if (!view?.pr) {
            throw new Error(t('No pull request was found for this branch. Push it and open one, or name it: `/pr 123`.'));
        }
        turn.review = view;
        this.reviewTurn = turn.id;
        // The first finding opens in the editor, highlighted, as the review starts there.
        const first = view.findings[view.current];
        if (first) {
            void findings.reveal(first.fingerprint);
        }
        const text = view.findings.length
            ? t(
                  'Reviewed pull request #{0}, {1}: {2} findings in {3} files.',
                  view.pr.number,
                  view.pr.title,
                  view.findings.length,
                  view.files,
              )
            : t('Reviewed pull request #{0}, {1}: brok found nothing to flag.', view.pr.number, view.pr.title);
        sink.markdown(noLinks(text));
        return { text: noLinks(text), local: true };
    }

    /** The turn that draws the current review, updated as findings are opened, dismissed or commented. */
    protected reviewTurn?: string;

    protected followReview(view: ReviewView | undefined): void {
        const turn = this.turns.find((item) => item.id === this.reviewTurn);
        if (!turn) {
            return;
        }
        turn.review = view;
        this.post({ type: 'chat/review', id: turn.id, review: view });
    }

    /**
     * `/agents` shows the named runs, `/agent` starts one. Answered here, without the LLM:
     * the runs come from the table Brok Agents keeps, and the turn draws them live.
     */
    protected async runAgents(command: AgentCommand, turn: ChatTurn, sink: AnswerSink, activity: Activity): Promise<Answered> {
        const say = (text: string): Answered => {
            sink.markdown(text);
            return { text, local: true };
        };
        const root = this.model.root;
        if (!root || !this.model.ready) {
            throw new Error(t('Set up this folder first, with the command "Brokspace: Set Up Workspace".'));
        }
        const why = this.runs.unavailable();
        if (command.kind === 'list') {
            const all = this.runs.runs();
            const shown = matchRuns(visible(all), command.filter);
            if (!shown.length) {
                if (command.filter) {
                    return say(t('No agent is named like "{0}". `/agents` lists them all.', command.filter));
                }
                if (why) {
                    return say(why);
                }
                return say(
                    this.runs.connected
                        ? t('No agents have run yet. Start one with `/agent <task>`, or open Brok Agents.')
                        : t('Brok Agents is not connected to Brokspace yet. If this lasts, upgrade brok with `brok upgrade`.'),
                );
            }
            turn.agents = { ids: shown.map((run) => run.id) };
            const lines = shown.map((run) => `- **${run.name}**: ${doingText(briefOf(run, all), t)}`);
            return say([...lines, ...(why ? ['', why] : [])].join('\n'));
        }
        const usage = agentUsage(command);
        if (usage === 'no-task') {
            return say(
                t(
                    'Tell the agent what to do: `/agent summarize how sessions are checked`. Start with `+name` to follow Quick Skills first: `/agent +code-review check the staged changes`.',
                ),
            );
        }
        if (usage === 'many-skills') {
            throw new Error(t('An agent follows at most 16 Quick Skills.'));
        }
        if (why) {
            throw new Error(why);
        }
        const provider = await this.agentProvider(root);
        const active = this.runs
            .runs()
            .filter((run) => isActive(run.state))
            .map((run) => run.name);
        const name = uniqueName(suggestAgentName(command.task, command.skills), active);
        // A run works in the background and asks your model: typing the command is the approval, as for `/remember`.
        const action = {
            id: `agent-${crypto.randomUUID()}`,
            label: t('Starting a Brok Agent'),
            kind: 'write' as const,
            resources: [t('agent: {0}', name), ...command.skills.map((skill) => t('Quick Skill: {0}', skill))],
            run: () => this.runs.start({ name, prompt: command.task, skills: command.skills, provider }),
        };
        this.gate.request(action, true);
        activity.start(action.label, action.kind, action.resources, 'typed command');
        const outcome = await this.gate.execute(action);
        if (outcome.error || !outcome.value) {
            throw new Error(outcome.error ?? t('Brok Agents did not start the agent.'));
        }
        turn.agents = { ids: [outcome.value] };
        this.postAgents(); // the run is known to the page before the turn is done
        return say(t('Started "{0}". It works in the background: follow it here or in Brok Agents.', name));
    }

    /**
     * One message of the composer. `route` says what to do with it when it is
     * not a slash command: answer it with the LLM (`ask`), list what the index
     * finds (`search`), or let the Assistant pick (`auto`).
     *
     * `shardRun` says the page read `text` as a `#shard` run; whether it is one
     * is decided here, from what brok lists now.
     */
    protected async send(text: string, route: Route = 'auto', shardRun?: { agent?: string }): Promise<void> {
        if (this.running || this.preparing || !text.trim()) {
            return;
        }
        let catalog: ShardCatalog | undefined;
        let shard: ShardCommand | undefined;
        let shardFailure: string | undefined;
        if (mayNameShard(text)) {
            this.preparing = true;
            try {
                catalog = await this.shardCatalog();
                shard = parseShardCommand(text, catalog.shards);
                if (!shard && shardRun) {
                    shardFailure = t('That shard has no Quick Skill to run any more. Check the Shard Hub tab.');
                }
            } catch (error) {
                // Without the page having seen a shard in it, this is ordinary text.
                if (shardRun) {
                    shardFailure = t('Could not list the shards: {0}', message(error));
                }
            } finally {
                this.preparing = false;
            }
        }
        const history = this.turns
            .filter((turn) => turn.kind === 'ask' && turn.done && !turn.error)
            .flatMap((turn) => [
                { role: 'user' as const, content: turn.question },
                { role: 'assistant' as const, content: turn.answer },
            ]);
        const request: AnswerRequest =
            shard?.kind === 'run'
                ? { kind: 'skill', name: shard.skill, input: shard.input, shard: shard.shard.name, provider: shardRun?.agent }
                : parseRequest(text, history);
        const aShard = !!shard || !!shardFailure;
        const llm = !!llmName(this.model.ready?.status.llm);
        // A slash command is what it says; anything else goes where the route (or, on auto, the words) say.
        const routed = isCommand(text) || aShard ? undefined : route === 'auto' ? chooseRoute(text, llm) : route;
        const local: LocalCommand | undefined =
            parseLocalCommand(text) ?? (routed === 'search' ? { command: 'search', argument: text.trim() } : undefined);
        const level = parseLevelCommand(text);
        const agentCommand = parseAgentCommand(text);
        const prCommand = parsePrCommand(text);
        if ((request.kind === 'ask' || request.kind === 'skill') && this.levelOverride) {
            request.collaboration = this.levelOverride;
        }
        const activity = new Activity();
        const turn: ChatTurn = {
            id: crypto.randomUUID(),
            question: text.trim(),
            kind: aShard
                ? 'skill'
                : prCommand
                  ? 'review'
                  : level
                    ? 'level'
                    : agentCommand
                      ? agentCommand.kind === 'start'
                          ? 'agent'
                          : 'agents'
                      : (local?.command ?? request.kind),
            shard: shard?.kind === 'run' ? { agent: shardRun?.agent } : undefined,
            answer: '',
            sources: [],
            steps: activity.steps,
            // The Assistant chose, and the other choice would have worked: the turn offers it.
            auto: routed !== undefined && route === 'auto' && llm ? true : undefined,
        };
        const question = request.kind === 'ask' && !local && !level && !agentCommand && !aShard && !prCommand;
        if (question && this.attached.length) {
            // Questions only: a review or a skill works from the repository, so the chips stay for the next question.
            const { included } = withinBudget(this.attached);
            request.history = [...contextTurns(included), ...(request.history ?? [])];
            turn.context = included.map((item) => item.label);
            activity.record(t('Attached context'), 'read', turn.context);
            this.attached = this.attached.filter((item) => item.persistent);
            this.postContext();
        }
        const [sessionId, conversation] = [this.sessionId, this.turns]; // the conversation may be replaced while this answers
        conversation.push(turn);
        this.persist(sessionId, conversation);
        this.post({ type: 'chat/turn', turn });
        const running = new vscode.CancellationTokenSource();
        this.running = running;
        try {
            const sync = () => this.post({ type: 'chat/steps', id: turn.id, steps: structuredClone(activity.steps) });
            const sink = {
                progress: (progress: string) => {
                    this.post({ type: 'chat/progress', id: turn.id, text: progress });
                    // Each stage brok reports is a step: reading the index stays on this machine, the rest sends the question to your LLM.
                    activity.start(progress, progress === t('Searching the index…') ? 'read' : 'network');
                    sync();
                },
                markdown: (chunk: string) => {
                    turn.answer += chunk;
                    this.post({ type: 'chat/chunk', id: turn.id, text: chunk });
                },
            };
            if (shardFailure) {
                throw new Error(shardFailure);
            }
            if (shard?.kind === 'run' && catalog) {
                checkRunAgent(catalog, shardRun?.agent);
            }
            const result =
                shard && shard.kind !== 'run'
                    ? whichSkill(shard, sink)
                    : prCommand
                      ? await this.runPullRequestReview(prCommand.number, turn, sink)
                      : level
                        ? await this.runLevel(text, sink)
                        : agentCommand
                          ? await this.runAgents(agentCommand, turn, sink, activity)
                          : local
                            ? await this.runLocal(local, sink, activity, running.token)
                            : await answer(this.model, request, sink, running.token);
            activity.finish(running.token.isCancellationRequested ? 'cancelled' : 'done', {
                resources: (result.done?.sources ?? []).map(cite),
            });
            sync();
            turn.answer = result.text;
            turn.sources = result.done?.sources ?? [];
            // An agent CLI on its own default reports no model: its name still says who answered.
            turn.model = [result.done?.provider, result.done?.model].filter(Boolean).join('/') || undefined;
            turn.fallbackFrom = result.done?.fallbackFrom;
            turn.usage = result.done?.usage;
            turn.local = result.local;
            turn.cancelled = running.token.isCancellationRequested;
            turn.done = true;
            if (question && !turn.cancelled) {
                const turns: SessionTurn[] = conversation
                    .filter((done) => done.kind === 'ask' && done.done && !done.error && done.answer)
                    .map((done) => ({ question: done.question, answer: done.answer, sources: done.sources.map(cite) }));
                void this.memory.saveSession(sessionId, turns).catch(() => undefined);
            }
        } catch (error) {
            turn.error = message(error);
            turn.done = true;
            activity.finish(running.token.isCancellationRequested ? 'cancelled' : 'failed', { error: turn.error });
        } finally {
            this.post({ type: 'chat/steps', id: turn.id, steps: structuredClone(activity.steps) });
            this.running = undefined;
            running.dispose();
            if (turn.done && !turn.error && !turn.cancelled && !this.progress.firstAnswer) {
                this.updateProgress({ firstAnswer: true });
            }
            this.persist(sessionId, conversation);
            this.post({ type: 'chat/done', turn });
        }
    }
}

/** Refuses a model that cannot take a shard run, before brok is asked. */
function checkRunAgent(catalog: ShardCatalog, picked: string | undefined): void {
    const name = picked ?? catalog.defaultAgent;
    const agent = catalog.agents.find((item) => item.name === name);
    if (picked && !agent) {
        throw new Error(t('{0} is not one of your models any more. Pick another one.', picked));
    }
    if (agent?.blocked) {
        throw new Error(
            t(
                '{0} is an agent CLI: running a shard with one needs brok {1} or newer. Pick another model, or run "brok upgrade" in a terminal.',
                agent.name,
                SAFE_CLI_BROK_VERSION,
            ),
        );
    }
}

/** `#shard` without a skill of it: names the ones it ships. Nothing is run. */
function whichSkill(command: Exclude<ShardCommand, { kind: 'run' }>, sink: AnswerSink): Answered {
    const { name, skills } = command.shard;
    const list = skills.map((skill) => `- \`#${name}/${skill.name}\``).join('\n');
    const intro =
        command.kind === 'unknown-skill'
            ? t('The shard `{0}` has no Quick Skill `{1}`. It has:', name, command.word.replace(/`/g, ''))
            : t('The shard `{0}` has more than one Quick Skill. Name one, then your task:', name);
    const text = `${intro}\n\n${list}\n\n${t('To send a message that starts like this as text, write `\\#`.')}`;
    sink.markdown(text);
    return { text };
}

/** The editor's versions, for bug reports. */
function editorContext(): string {
    const extension = vscode.extensions.getExtension('brokspace.brokspace');
    return [
        `Brokspace for VS Code ${extension?.packageJSON?.version ?? ''}`.trim(),
        `${vscode.env.appName} ${vscode.version} (${vscode.env.uiKind === vscode.UIKind.Web ? 'web' : 'desktop'}${vscode.env.remoteName ? `, remote ${vscode.env.remoteName}` : ''})`,
        `UI language: ${vscode.env.language}`,
    ].join('\n');
}

/** The page: the bundle, the codicons and the strings of the UI language. */
export function html(webview: vscode.Webview, extensionUri: vscode.Uri, page: Page): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const asset = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', ...parts)).toString();
    const boot = {
        page,
        l10n: vscode.l10n.bundle ?? {},
        language: vscode.env.language,
    };
    return `<!doctype html>
<html lang="${vscode.env.language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${asset('codicons', 'codicon.css')}">
<link rel="stylesheet" href="${asset('webview.css')}">
<title>Brokspace</title>
</head>
<body>
<div id="root"></div>
<script nonce="${nonce}">window.__BROKSPACE__ = ${JSON.stringify(boot).replace(/</g, '\\u003c')};</script>
<script nonce="${nonce}" src="${asset('webview.js')}"></script>
</body>
</html>`;
}
