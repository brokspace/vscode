// Brokspace for VS Code. SPDX-License-Identifier: MIT
// Ported from Brokspace IDE's settings widget (brokspace/ide).

import * as React from 'react';
import {
    AGENT_IGNORES_SHARD_ROLES,
    type AgentState,
    agentState,
    applyExport,
    destinations,
    type ExportState,
    needsOutsideConsent,
    type ShardModelSupport,
    shardAsks,
    shardModelSupport,
    shardRoleKey,
    startExport,
    validAgentId,
} from '../src/core/agents';
import { memoryScopes } from '../src/core/isolation';
import {
    checkState,
    checksById,
    cliNameTaken,
    fallbackChoices,
    fallbackList,
    fallbackValue,
    filterProviders,
    isLocal,
    LLM_ROLES,
    type LlmRole,
    llmName,
    modelChoices,
    movedUp,
    providerKind,
    recommendedDefault,
    sortedProviders,
} from '../src/core/models';
import type {
    AgentDisabled,
    AgentEnabled,
    AgentManual,
    AgentStatus,
    BrokConfig,
    BugInput,
    BugRepo,
    BugReport,
    DetectedCli,
    DoctorCheck,
    ExportSummary,
    LinkInput,
    LinkStatus,
    LlmCatalog,
    LlmCheck,
    LlmProvider,
    McpServers,
    Memory,
    MemoryKind,
    MemoryScope,
    ShardDetails,
    ShardInfo,
    StatsSummary,
    StatusLlm,
} from '../src/core/protocol';
import { CONCURRENCY_KEY, concurrencyOf, DEFAULT_CONCURRENCY, MAX_CONCURRENCY } from '../src/core/runs';
import {
    connectionKey,
    type Destination,
    filterShardModels,
    modelDestination,
    providerConnections,
    providerHost,
    type ShardModelGroup,
    type ShardModelList,
    type ShardModelOption,
    sameModel,
    shardModelList,
} from '../src/core/shard-models';
import { firstLine, formatMs, rename, retarget } from '../src/core/text';
import {
    isDiagnostics,
    loadsDiagnostics,
    type McpStatus,
    type MemoryTab,
    type SettingsScope,
    type SettingsSection,
    type ShowOptions,
    scopeAccepts,
} from '../src/webview-protocol';
import { SearchStoreSection } from './forms';
import { codicon, type Host, t } from './host';
import { DecisionsPane, Disclosure, KnowledgeBadges, knowledgeScope, MemoryDetail, ReviewPane } from './knowledge';
import { mcpText } from './mcp';

/** A shard's picker with more models than this has a filter above it. */
const FILTER_ABOVE = 20;

/** What `loadShardModels` read. */
interface ShardModelData {
    takesRoles: boolean;
    /** Shard name: whether it asks a model, or why that could not be read. */
    asks: Map<string, boolean | string>;
    detected: DetectedCli[];
    error?: string;
}

const SECTIONS: { id: SettingsSection; icon: string }[] = [
    { id: 'overview', icon: 'home' },
    { id: 'model', icon: 'hubot' },
    { id: 'search', icon: 'search' },
    { id: 'memory', icon: 'library' },
    { id: 'links', icon: 'link' },
    { id: 'agents', icon: 'plug' },
    { id: 'brokagents', icon: 'layout-panel' },
];

/** Its own tab, after the settings: health, metrics and the bug report. */
const DIAGNOSTICS: { id: SettingsSection; icon: string } = { id: 'diagnostics', icon: 'pulse' };

const MEMORY_KINDS: MemoryKind[] = ['note', 'decision', 'fact', 'handoff', 'session'];

/**
 * Brokspace settings, in an editor tab: the workspace at a glance, the LLM,
 * search and index, memory, linked workspaces, coding agents, diagnostics
 * and bug reports. Every change goes through `brok config` (validated,
 * written to brok.yml at once); the page asks to restart brok when it runs.
 */
export class SettingsApp extends React.Component<{
    host: Host;
    scope?: SettingsScope;
    active?: boolean;
    /** Shown once mounted: a page mounted on demand missed the `show` that opened it. */
    initial?: { section: SettingsSection; options?: ShowOptions };
}> {
    protected section: SettingsSection = this.props.scope === 'diagnostics' ? 'diagnostics' : 'overview';
    protected config: BrokConfig | undefined;
    protected configError: string | undefined;
    /** Key -> outcome of its last change. */
    protected feedback = new Map<string, { ok: boolean; text: string }>();
    protected needsRestart = false;
    protected busy = new Set<string>();

    protected memoryFilter = '';
    protected memoryScope: MemoryScope | 'all' = 'all';
    protected memoryTab: MemoryTab = 'memories';
    /** Memories whose details are open, as `scope:id`. */
    protected openMemories = new Set<string>();
    protected draft: { title: string; body: string; kind: MemoryKind; scope: MemoryScope; tags: string } = emptyDraft();
    protected showDraft = false;
    protected linkDraft: LinkDraft = emptyLink();

    protected models: {
        loaded: boolean;
        loading: boolean;
        catalogs?: LlmCatalog[];
        /** Agent CLIs on PATH. */
        detected?: DetectedCli[];
        /** Agent CLIs at a path: the ones providers name and the ones picked in the file dialog. */
        elsewhere: DetectedCli[];
        /** Paths picked in the file dialog during this visit: these are passed to `--path` on Add. */
        chosen: Set<string>;
        detectError?: string;
        checks?: Map<string, LlmCheck>;
        checking: boolean;
        checkError?: string;
        filter: string;
        /** Model fields where a name is being typed instead of picked. */
        custom: Set<string>;
        /** The model picked for a detected CLI before it is added. */
        pick: Map<string, string>;
    } = freshModels();

    protected stats: StatsSummary | undefined;
    protected statsError: string | undefined;
    protected statsDays = 7;
    protected checks: DoctorCheck[] | undefined;
    protected checksError: string | undefined;
    protected bug: BugInput = { repo: 'vscode', title: '' };
    protected prepared: BugReport | undefined;
    protected unsubscribe: (() => void) | undefined;

    protected get host(): Host {
        return this.props.host;
    }

    override componentDidMount(): void {
        let wasReady = this.host.state.kind === 'ready';
        this.unsubscribe = this.host.on((msg) => {
            if (msg.type === 'agents/export') {
                if (this.exporting?.running) {
                    this.exporting = applyExport(this.exporting, msg.event);
                    this.update();
                }
                return;
            }
            if (msg.type === 'show') {
                if (this.accepts(msg.section, msg.options)) {
                    this.showSection(msg.section, msg.options);
                }
                return;
            }
            if (msg.type === 'state' && (this.host.state.kind === 'ready') !== wasReady) {
                wasReady = this.host.state.kind === 'ready';
                this.loadConfig();
            }
            this.update();
        });
        this.loadConfig();
        if (this.props.initial) {
            this.showSection(this.props.initial.section, this.props.initial.options);
        }
    }

    override componentDidUpdate(): void {
        // Model lists and detected CLIs are asked once per visit of AI Models, never while drawing.
        if (this.section === 'model' && this.config && this.host.state.kind === 'ready' && !this.models.loaded && !this.models.loading) {
            void this.loadModels();
        }
    }

    override componentWillUnmount(): void {
        this.unsubscribe?.();
    }

    protected update(): void {
        this.forceUpdate();
    }

    protected get scope(): SettingsScope {
        return this.props.scope ?? 'all';
    }

    /** In the side bar, each of the two pages takes only its own sections. */
    protected accepts(section: SettingsSection, options: ShowOptions = {}): boolean {
        return scopeAccepts(this.scope, section, options);
    }

    /** Shows a section; `links` with `addLink` opens the form to link a workspace. */
    showSection(section: SettingsSection, options: ShowOptions = {}): void {
        // The bug report lives in Diagnostics; `report` still opens it there.
        const report = section === 'report' || !!options.bug;
        if (!this.accepts(section, options)) {
            return;
        }
        this.section = isDiagnostics(section, options) ? 'diagnostics' : section;
        if (section === 'model') {
            this.models = freshModels();
        }
        if (section === 'brokagents') {
            this.agentSettings = undefined;
        }
        if (section === 'agents') {
            this.shardModels = undefined;
            this.shardModelsAsked = undefined;
            this.shardCatalogs = new Map();
            this.shardFilters.clear();
            this.mcp = undefined;
            this.agents = undefined;
            this.agentsError = undefined;
        }
        if (options.addLink) {
            this.linkDraft.open = true;
        }
        if (options.addMemory) {
            this.showDraft = true;
            this.memoryTab = 'memories';
        }
        if (options.memoryTab) {
            this.memoryTab = options.memoryTab;
        }
        // brok.yml may have changed since the page was drawn (edited by hand, `brok setup llm` in a terminal).
        void this.loadConfig();
        if (options.bug) {
            this.bug = { ...this.bug, ...options.bug };
            this.prepared = undefined;
        }
        if (section === 'memory') {
            void this.host.rpc('reloadMemories');
        }
        this.update();
        if (report) {
            this.reveal('bk-report', 'report-title');
        } else if (options.addLink) {
            this.reveal('bk-link-form', 'link-target');
        }
    }

    /** Scrolls a form into view once it is drawn and puts the focus in its first field. */
    protected reveal(id: string, focus: string, tries = 20): void {
        // The tab holding the form may still be hidden for a moment: try again until it is drawn.
        setTimeout(() => {
            const field = document.querySelector<HTMLElement>(`[data-reveal="${focus}"]`);
            if (!field?.offsetParent) {
                if (tries > 0) {
                    this.reveal(id, focus, tries - 1);
                }
                return;
            }
            document.getElementById(id)?.scrollIntoView({ block: 'start' });
            field.focus({ preventScroll: true });
        }, 50);
    }

    protected async loadConfig(): Promise<void> {
        if (!this.host.root || this.host.state.kind !== 'ready') {
            return;
        }
        try {
            this.config = await this.host.rpc<BrokConfig>('config');
            this.configError = undefined;
        } catch (error) {
            this.configError = message(error);
        }
        this.update();
    }

    // ------------------------------------------------------------------ layout

    override render(): React.ReactNode {
        const state = this.host.state;
        if (state.kind !== 'ready') {
            return (
                <div className="bk-settings-empty">
                    <span className={`bk-card-icon ${codicon('settings-gear')}`} aria-hidden="true" />
                    <p>{t('Brokspace settings appear once Brokspace is set up in this folder.')}</p>
                    <button type="button" className="theia-button main" onClick={() => this.run('workbench.view.extension.brokspace')}>
                        {t('Open Brokspace')}
                    </button>
                </div>
            );
        }
        const tabs = this.scope === 'all' ? [...SECTIONS, DIAGNOSTICS] : this.scope === 'settings' ? SECTIONS : [];
        return (
            <div className={`bk-settings ${tabs.length ? '' : 'bk-settings-single'}`}>
                <nav className="bk-settings-nav" aria-label={t('Brokspace Settings')} hidden={!tabs.length}>
                    {tabs.map(({ id, icon }) => (
                        <button
                            type="button"
                            key={id}
                            className={`bk-settings-tab ${this.section === id ? 'bk-settings-tab-on' : ''} ${id === DIAGNOSTICS.id ? 'bk-settings-tab-apart' : ''}`}
                            aria-current={this.section === id ? 'page' : undefined}
                            aria-label={sectionTitle(id)}
                            title={sectionTitle(id)}
                            onClick={() => this.showSection(id)}
                        >
                            <span className={codicon(icon)} aria-hidden="true" />
                            <span>{sectionTitle(id)}</span>
                        </button>
                    ))}
                </nav>
                <main className="bk-settings-main">
                    <header className="bk-settings-header">
                        <h1>{sectionTitle(this.section)}</h1>
                        <p>{sectionDescription(this.section)}</p>
                    </header>
                    {this.needsRestart && state.status.daemon?.running && (
                        <div className="bk-banner">
                            <span className={codicon('info')} aria-hidden="true" />
                            <span>{t('Brokspace is running with the previous settings.')}</span>
                            <button type="button" className="theia-button main" onClick={() => this.restart()}>
                                {t('Restart now')}
                            </button>
                        </div>
                    )}
                    {this.configError && (
                        <div className="bk-banner bk-banner-error">
                            <span className={codicon('error')} aria-hidden="true" />
                            <span>{this.configError}</span>
                        </div>
                    )}
                    {this.renderSection()}
                </main>
            </div>
        );
    }

    protected renderSection(): React.ReactNode {
        switch (this.section) {
            case 'overview':
                return this.renderOverview();
            case 'model':
                return this.renderModel();
            case 'search':
                return this.renderSearch();
            case 'memory':
                return this.renderMemory();
            case 'links':
                return this.renderLinks();
            case 'agents':
                return this.renderAgents();
            case 'brokagents':
                return this.renderBrokAgents();
            case 'diagnostics':
            case 'report':
                return this.renderDiagnostics();
        }
    }

    // ------------------------------------------------------------------ sections

    protected renderOverview(): React.ReactNode {
        const state = this.host.state;
        if (state.kind !== 'ready') {
            return undefined;
        }
        const { status } = state;
        const running = !!status.daemon?.running;
        const files = (status.index ?? []).reduce((sum, p) => sum + p.files, 0);
        const hybrid = (status.index ?? []).some((p) => p.semantic);
        const counts = status.memory?.counts;
        const memories = counts ? counts.private + counts.shared + counts.global : 0;
        const tile = (icon: string, label: string, value: string, section?: SettingsSection) => (
            <button type="button" className="bk-tile" disabled={!section} onClick={() => section && this.showSection(section)}>
                <span className={`bk-tile-icon ${codicon(icon)}`} aria-hidden="true" />
                <span className="bk-tile-label">{label}</span>
                <span className="bk-tile-value" title={value}>
                    {value}
                </span>
            </button>
        );
        return (
            <>
                <div className="bk-tiles">
                    {tile(running ? 'pass-filled' : 'circle-large-outline', t('Service'), running ? t('Running') : t('Stopped'))}
                    {tile('hubot', t('AI Models'), this.modelTile(status.llm), 'model')}
                    {tile('database', t('Index'), t('{0} files · {1}', files.toLocaleString(), hybrid ? t('hybrid') : t('text')), 'search')}
                    {tile('library', t('Memories'), status.memory?.enabled === false ? t('Off') : memories.toLocaleString(), 'memory')}
                    {tile('link', t('Linked workspaces'), String(status.links?.length ?? 0), 'links')}
                    {tile('extensions', t('Shards'), String(status.shards?.length ?? 0))}
                    {status.isolated && tile('shield', t('Isolated workspace'), t('global memories are off'), 'memory')}
                </div>
                <div className="bk-buttons" role="group" aria-label={t('Everyday actions')}>
                    <button type="button" className="theia-button secondary" onClick={() => this.run('brokspace.search')}>
                        <span className={codicon('search')} aria-hidden="true" /> {t('Search the workspace')}
                    </button>
                    <button type="button" className="theia-button secondary" onClick={() => this.run('brokspace.review')}>
                        <span className={codicon('checklist')} aria-hidden="true" /> {t('Review my changes')}
                    </button>
                    <button type="button" className="theia-button secondary" onClick={() => this.run('brokspace.refresh')}>
                        <span className={codicon('refresh')} aria-hidden="true" /> {t('Refresh')}
                    </button>
                </div>
                <div className="bk-settings-group">
                    <div className="bk-setting">
                        <div className="bk-setting-text">
                            <div className="bk-setting-label">{t('Workspace')}</div>
                            <div className="bk-setting-description bk-mono">{status.root}</div>
                        </div>
                        <div className="bk-setting-control bk-buttons">
                            <button type="button" className="theia-button secondary" onClick={() => this.openConfigFile()}>
                                {t('Open brok.yml')}
                            </button>
                        </div>
                    </div>
                    <div className="bk-setting">
                        <div className="bk-setting-text">
                            <div className="bk-setting-label">{t('Service')}</div>
                            <div className="bk-setting-description">
                                {t('The brok service keeps the index up to date while you edit, and runs the agent and shards.')}
                            </div>
                        </div>
                        <div className="bk-setting-control bk-buttons">
                            {running ? (
                                <>
                                    <button type="button" className="theia-button secondary" onClick={() => this.restart()}>
                                        {t('Restart')}
                                    </button>
                                    <button type="button" className="theia-button secondary" onClick={() => this.run('brokspace.stop')}>
                                        {t('Stop')}
                                    </button>
                                </>
                            ) : (
                                <button type="button" className="theia-button main" onClick={() => this.run('brokspace.start')}>
                                    {t('Start')}
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </>
        );
    }

    /** The Overview tile: the model that answers, and "CLI" when the question goes to an agent CLI. */
    protected modelTile(llm: StatusLlm | undefined): string {
        const name = llmName(llm);
        if (!llm || !name) {
            return t('None: local answers');
        }
        const entry = this.config?.llm.providers[llm.provider];
        const parts = [
            name,
            ...(name === llm.provider ? [] : [llm.provider]),
            ...(entry && providerKind(entry) === 'cli' ? [t('CLI')] : []),
        ];
        return parts.join(' · ');
    }

    protected renderModel(): React.ReactNode {
        const config = this.config;
        if (!config) {
            return this.loadingConfig();
        }
        const providers = sortedProviders(config);
        const cli = providers.filter(([, p]) => providerKind(p) === 'cli');
        const api = providers.filter(([, p]) => providerKind(p) === 'api');
        const recommended = recommendedDefault(config.llm.providers);
        const shown = filterProviders(providers, this.models.filter);
        const fallbacks = fallbackChoices(config);
        const roles = config.llm.roles ?? {};
        return (
            <>
                <section className="bk-settings-group" aria-label={t('Default model')}>
                    <div className="bk-setting">
                        <div className="bk-setting-text">
                            <label className="bk-setting-label" htmlFor="bk-llm.default">
                                {t('Default model')}
                            </label>
                            <div className="bk-setting-description">
                                {recommended
                                    ? t(
                                          'Every question, review and Quick Skill goes through brok to this model. Recommended: {0}, on this machine.',
                                          recommended,
                                      )
                                    : t('Every question, review and Quick Skill goes through brok to this model.')}
                            </div>
                            {this.feedbackLine('llm.default')}
                        </div>
                        <div className="bk-setting-control bk-model-picker">
                            {providers.length > 5 && (
                                <input
                                    className="theia-input bk-text"
                                    type="search"
                                    aria-label={t('Filter models')}
                                    placeholder={t('Filter models')}
                                    value={this.models.filter}
                                    onChange={(e) => {
                                        this.models.filter = e.currentTarget.value;
                                        this.update();
                                    }}
                                />
                            )}
                            <select
                                id="bk-llm.default"
                                className="theia-select"
                                value={config.llm.default}
                                disabled={this.busy.has('llm.default')}
                                onChange={(e) => this.save('llm.default', e.currentTarget.value)}
                            >
                                {!shown.some(([n]) => n === config.llm.default) && (
                                    <option value={config.llm.default}>{config.llm.default}</option>
                                )}
                                {shown.map(([name, p]) => (
                                    <option key={name} value={name}>
                                        {`${name} · ${p.model || t('its own default')} · ${providerKind(p) === 'cli' ? t('CLI') : t('API')}`}
                                    </option>
                                ))}
                            </select>
                            {recommended && recommended !== config.llm.default && (
                                <button type="button" className="bk-link-button" onClick={() => this.save('llm.default', recommended)}>
                                    {t('Use {0}', recommended)}
                                </button>
                            )}
                        </div>
                    </div>
                    {this.renderFallback(config, fallbacks)}
                    <details className="bk-preview">
                        <summary>{t('Roles')}</summary>
                        {LLM_ROLES.map((role) =>
                            this.select(
                                `llm.roles.${role}`,
                                roles[role] ?? '',
                                withCurrent(
                                    [['', t('Same as the default')], ...providers.map(([n]): [string, string] => [n, n])],
                                    roles[role],
                                    t('{0} (not configured)', roles[role] ?? ''),
                                ),
                                roleLabel(role),
                                t('Used by review and panel workflows.'),
                                (value) => (value ? this.save(`llm.roles.${role}`, value) : this.unset(`llm.roles.${role}`)),
                            ),
                        )}
                    </details>
                </section>

                <div className="bk-buttons">
                    <button
                        type="button"
                        className="theia-button main"
                        disabled={this.models.checking}
                        aria-busy={this.models.checking}
                        onClick={() => void this.checkConnections()}
                    >
                        <span className={codicon(this.models.checking ? 'loading' : 'plug')} aria-hidden="true" />{' '}
                        {this.models.checking ? t('Checking…') : t('Check Connection')}
                    </button>
                </div>
                {this.models.checkError && (
                    <div className="bk-warn" role="alert">
                        {this.models.checkError}
                    </div>
                )}
                {/* One announcement for the whole check; the badges of each model are plain text. */}
                <div className="bk-sr-only" role="status" aria-live="polite">
                    {this.checkSummary()}
                </div>

                <h2 className="bk-settings-subtitle">{t('CLI-based models')}</h2>
                <p className="bk-settings-note">
                    {t(
                        'Agent CLIs you already use and are logged in to. brok runs them for you; each CLI handles its own login, and brok never reads its credentials. Unlike a model on this machine, a CLI sends your questions and the code brok retrieves to its own provider.',
                    )}
                </p>
                {cli.map(([name, provider]) => this.renderProvider(name, provider, name === config.llm.default))}
                {this.renderDetected(config)}

                <h2 className="bk-settings-subtitle">{t('API-based models')}</h2>
                {api.map(([name, provider]) => this.renderProvider(name, provider, name === config.llm.default))}
                <p className="bk-settings-note">
                    {t(
                        'OpenAI-compatible endpoints: Ollama, LM Studio or a hosted API. API keys stay in environment variables; brok.yml only names the variable.',
                    )}
                </p>
                <div className="bk-buttons">
                    <button type="button" className="theia-button secondary" onClick={() => this.addProvider()}>
                        <span className={codicon('add')} aria-hidden="true" /> {t('Add API provider')}
                    </button>
                </div>
            </>
        );
    }

    protected renderDetected(config: BrokConfig): React.ReactNode {
        const configured = new Set(
            Object.values(config.llm.providers)
                .filter((p) => providerKind(p) === 'cli')
                .map((p) => p.command),
        );
        const fresh = this.freshClis().filter((d) => !configured.has(d.id));
        return (
            <section className="bk-settings-group" aria-label={t('Detected agent CLIs')}>
                <div className="bk-group-head">
                    <span className="bk-group-title">{t('Detected agent CLIs')}</span>
                    <span className="bk-spacer" />
                    {this.iconButton('refresh', t('Detect again'), () => void this.detectClis())}
                </div>
                {this.models.detected === undefined ? (
                    <div className="bk-muted">{this.models.detectError ?? t('Looking for agent CLIs…')}</div>
                ) : fresh.length === 0 ? (
                    <div className="bk-muted">
                        {this.models.detected.length || this.models.elsewhere.length
                            ? t('Every detected CLI is configured.')
                            : t('No agent CLI found on PATH.')}
                    </div>
                ) : (
                    <ul className="bk-rows">
                        {fresh.map((cli) => {
                            const busy = this.busy.has(`cli:${cli.id}`);
                            const clash = cliNameTaken(config, cli.id);
                            const picked = this.models.pick.get(cli.id) ?? '';
                            return (
                                <li key={cli.id} className="bk-row bk-row-cli" data-cli={cli.id}>
                                    <span className="bk-row-main">
                                        <span className="bk-row-title">
                                            {cli.name} {cli.version && <span className="bk-badge">{cli.version}</span>}
                                        </span>
                                        <span className="bk-setting-description bk-mono bk-wrap" title={cli.path}>
                                            {cli.path}
                                        </span>
                                        <span className="bk-setting-description">
                                            {clash
                                                ? t('A model named {0} already exists: remove or rename it first.', cli.id)
                                                : t('Adding it lets brok send questions and retrieved code to this CLI and its provider.')}
                                        </span>
                                        {cli.models && cli.models.length > 0 && (
                                            <select
                                                className="theia-select bk-cli-model"
                                                aria-label={t('Model for {0}', cli.name)}
                                                value={picked}
                                                onChange={(e) => {
                                                    this.models.pick.set(cli.id, e.currentTarget.value);
                                                    this.update();
                                                }}
                                            >
                                                <option value="">{t('its own default')}</option>
                                                {cli.models.map((m) => (
                                                    <option key={m} value={m}>
                                                        {m}
                                                    </option>
                                                ))}
                                            </select>
                                        )}
                                    </span>
                                    <button
                                        type="button"
                                        className="theia-button secondary"
                                        aria-label={t('Add {0}', cli.name)}
                                        disabled={busy || clash}
                                        onClick={() => void this.addCli(cli, false)}
                                    >
                                        {t('Add')}
                                    </button>
                                    <button
                                        type="button"
                                        className="theia-button secondary"
                                        aria-label={t('Add {0} as default', cli.name)}
                                        disabled={busy || clash}
                                        onClick={() => void this.addCli(cli, true)}
                                    >
                                        {t('Add as default')}
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {this.feedbackLine('cli')}
                <div className="bk-buttons">
                    <button type="button" className="bk-link-button" onClick={() => void this.findCli()}>
                        {t('Installed elsewhere? Choose its executable…')}
                    </button>
                </div>
            </section>
        );
    }

    /** What to offer for Add: each CLI once, the one picked in the file dialog before the one on PATH. */
    protected freshClis(): DetectedCli[] {
        const chosen = this.models.elsewhere.filter((d) => [...this.models.chosen].some((p) => insidePath(d.path, p)));
        const ids = new Set(chosen.map((d) => d.id));
        return [...chosen, ...(this.models.detected ?? []).filter((d) => !ids.has(d.id))];
    }

    /** The detected CLI a configured provider runs: at its `path`, or else the one on PATH. */
    protected detectedFor(provider: LlmProvider): DetectedCli | undefined {
        if (provider.path) {
            const where = provider.path;
            return this.models.elsewhere.find((d) => d.id === provider.command && insidePath(d.path, where));
        }
        return this.models.detected?.find((d) => d.id === provider.command);
    }

    protected renderProvider(name: string, provider: LlmProvider, isDefault: boolean): React.ReactNode {
        const key = `llm.providers.${name}`;
        const cli = providerKind(provider) === 'cli';
        const catalog = this.models.catalogs?.find((c) => c.id === name);
        const detected = cli ? this.detectedFor(provider) : undefined;
        const executable = provider.path ?? detected?.path ?? provider.command;
        return (
            <section key={name} className="bk-settings-group" aria-label={name} data-provider={name}>
                <div className="bk-group-head">
                    <span className="bk-group-title">{name}</span>
                    {isDefault && <span className="bk-badge bk-badge-accent">{t('default')}</span>}
                    {isLocal(provider) && <span className="bk-badge">{t('local')}</span>}
                    {this.renderCheck(name)}
                    <span className="bk-spacer" />
                    {!isDefault && (
                        <>
                            <button type="button" className="bk-link-button" onClick={() => this.save('llm.default', name)}>
                                {t('Make default')}
                            </button>
                            {this.iconButton('trash', t('Remove {0}', name), () => this.unset(key))}
                        </>
                    )}
                </div>
                {/* brok refuses to remove a model a fallback or role still names: say why. */}
                {this.feedbackLine(key)}
                {this.models.checks?.get(name)?.error && (
                    <div className="bk-warn bk-wrap" role="alert">
                        {this.models.checks.get(name)?.error}
                    </div>
                )}
                {this.modelField(
                    `${key}.model`,
                    provider.model,
                    modelChoices(catalog, provider.model),
                    catalog,
                    cli,
                    this.models.checks?.get(name)?.error,
                )}
                {cli ? (
                    <>
                        {this.row(
                            `${key}.path`,
                            t('Executable'),
                            '',
                            <span className="bk-mono bk-wrap" title={executable}>
                                {executable}
                            </span>,
                            false,
                        )}
                        {this.row(
                            `${key}.login`,
                            t('Login'),
                            detected?.login === 'ok'
                                ? t('Logged in, as the CLI reports.')
                                : detected?.login === 'needed'
                                  ? t('Not logged in: run its login in a terminal.')
                                  : t('The CLI handles its own login. The first answer tells whether it is logged in.'),
                            <button
                                type="button"
                                id={`bk-${key}.login`}
                                className="theia-button secondary"
                                aria-label={t('Log in to {0}', name)}
                                // The host builds the command from this provider's configuration: no command text is sent.
                                onClick={() =>
                                    void this.host.rpc('cliLogin', name).catch((error) => this.host.notify('error', message(error)))
                                }
                            >
                                {t('Log in…')}
                            </button>,
                        )}
                    </>
                ) : (
                    <>
                        {this.text(`${key}.base_url`, provider.base_url, t('Base URL'), '', 'http://localhost:11434/v1')}
                        {this.text(
                            `${key}.api_key_env`,
                            provider.api_key_env ?? '',
                            t('API key variable'),
                            t('Name of the environment variable that holds the key (never the key itself).'),
                            'OPENAI_API_KEY',
                            true,
                        )}
                    </>
                )}
            </section>
        );
    }

    /**
     * The model of a provider: a list of what it reports (or brok suggests) with a Custom option for any other
     * name. With no list (an older brok, or a server that does not answer) it is a plain field.
     */
    protected modelField(
        key: string,
        value: string,
        choices: string[],
        catalog: LlmCatalog | undefined,
        cli: boolean,
        shown?: string,
    ): React.ReactNode {
        const listed = (catalog?.models.length ?? 0) > 0;
        const typing = !listed || this.models.custom.has(key);
        const commit = (input: HTMLInputElement) => {
            const next = input.value.trim();
            this.models.custom.delete(key);
            if (next !== value && (next || cli)) {
                this.save(key, next);
            } else {
                this.update();
            }
        };
        // The same error is already shown above, in the warning of a model that failed its check.
        const description =
            catalog?.error && catalog.error !== shown
                ? catalog.error
                : listed
                  ? catalog?.source === 'reported'
                      ? catalog.models.length === 1
                          ? t('1 model available. Pick it, or choose Custom… to type a name.')
                          : t('{0} models available. Pick one, or choose Custom… to type a name.', catalog.models.length)
                      : cli
                        ? t('Suggestions; choose Custom… for another name. Its own default keeps the CLI default.')
                        : t('Suggestions; choose Custom… to type another name.')
                  : this.models.loading
                    ? t('Loading the model list…')
                    : cli
                      ? t('Empty keeps the CLI default.')
                      : t('Type the model name.');
        const hint = `bk-${key}-desc`;
        return this.row(
            key,
            t('Model'),
            description,
            <div className="bk-model-picker">
                {listed && (
                    <select
                        id={`bk-${key}`}
                        className="theia-select"
                        aria-describedby={hint}
                        value={this.models.custom.has(key) ? CUSTOM_MODEL : value}
                        disabled={this.busy.has(key)}
                        onChange={(e) => {
                            const next = e.currentTarget.value;
                            if (next === CUSTOM_MODEL) {
                                this.models.custom.add(key);
                                this.update();
                                requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-custom-model="${key}"]`)?.focus());
                            } else {
                                this.models.custom.delete(key);
                                if (next === value) {
                                    this.update();
                                } else {
                                    this.save(key, next);
                                }
                            }
                        }}
                    >
                        {cli && <option value="">{t('its own default')}</option>}
                        {choices.map((m) => (
                            <option key={m} value={m}>
                                {m}
                            </option>
                        ))}
                        <option value={CUSTOM_MODEL}>{t('Custom…')}</option>
                    </select>
                )}
                {typing &&
                    (listed ? (
                        <input
                            data-custom-model={key}
                            key={`${key}:${value}`}
                            className="theia-input bk-text"
                            aria-describedby={hint}
                            aria-label={t('Model name')}
                            defaultValue={value}
                            placeholder={cli ? t('its own default') : 'qwen2.5-coder:7b'}
                            spellCheck={false}
                            onBlur={(e) => commit(e.currentTarget)}
                            onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget)}
                        />
                    ) : (
                        <input
                            id={`bk-${key}`}
                            key={`${key}:${value}`}
                            className="theia-input bk-text"
                            aria-describedby={hint}
                            defaultValue={value}
                            placeholder={cli ? t('its own default') : 'qwen2.5-coder:7b'}
                            spellCheck={false}
                            onBlur={(e) => commit(e.currentTarget)}
                            onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget)}
                        />
                    ))}
            </div>,
        );
    }

    /** What a screen reader hears when Check Connection ends. */
    protected checkSummary(): string {
        if (this.models.checking) {
            return t('Checking…');
        }
        const checks = this.models.checks;
        if (!checks) {
            return '';
        }
        const failed = [...checks.values()].filter((c) => checkState(c) === 'failed').length;
        return t('Check finished. {0} of {1} models failed.', failed, checks.size);
    }

    protected renderCheck(name: string): React.ReactNode {
        const check = this.models.checks?.get(name);
        if (!check) {
            return this.models.checking ? <span className="bk-badge">{t('Checking…')}</span> : undefined;
        }
        const state = checkState(check);
        const text =
            state === 'ok'
                ? check.latency_ms !== undefined
                    ? t('Connected · {0}', formatMs(check.latency_ms))
                    : t('Connected')
                : state === 'unverified'
                  ? t('Found · login not verified')
                  : t('Failed');
        return (
            <span
                className={`bk-badge bk-check bk-check-${state} ${state === 'ok' ? 'bk-badge-accent' : ''}`}
                title={check.error ?? check.note ?? text}
            >
                <span className={codicon(state === 'ok' ? 'pass' : state === 'unverified' ? 'info' : 'error')} aria-hidden="true" /> {text}
            </span>
        );
    }

    protected renderSearch(): React.ReactNode {
        const config = this.config;
        if (!config) {
            return this.loadingConfig();
        }
        return (
            <>
                <div className="bk-settings-group">
                    {this.toggle(
                        'embeddings.enabled',
                        config.embeddings.enabled,
                        t('Search by meaning'),
                        t(
                            'A local embedding model ({0}) finds code by meaning, not only by words. Turning it on or off rebuilds the index.',
                            config.embeddings.model,
                        ),
                    )}
                    {this.number(
                        'search.limit',
                        config.search.limit,
                        t('Results per search'),
                        t('Also how much context a question gets.'),
                        1,
                        50,
                        1,
                    )}
                    {this.number(
                        'search.cold_weight',
                        config.search.cold_weight,
                        t('Weight outside the current repository'),
                        t('Results from other submodules and nested repositories are scaled by this (0 to 1).'),
                        0,
                        1,
                        0.05,
                    )}
                    {this.number(
                        'search.link_weight',
                        config.search.link_weight,
                        t('Weight of linked workspaces'),
                        t('Results from linked workspaces are scaled by this (0 to 1), so your code wins ties.'),
                        0,
                        1,
                        0.05,
                    )}
                </div>
                <div className="bk-settings-group">
                    {this.toggle(
                        'workspace.submodules',
                        config.workspace.submodules,
                        t('Index submodules separately'),
                        t('Git submodules and nested repositories get their own small index, quick to update.'),
                    )}
                    {this.number(
                        'index.max_file_kb',
                        config.index.max_file_kb,
                        t('Largest file (KB)'),
                        t('Bigger files are skipped.'),
                        16,
                        16384,
                        16,
                    )}
                    {this.list(
                        'index.exclude',
                        config.index.exclude,
                        t('Skip these files'),
                        t('Glob patterns, one per line. .gitignore is always honored too.'),
                    )}
                </div>
                <div className="bk-buttons">
                    <button type="button" className="theia-button secondary" onClick={() => this.run('brokspace.reindex')}>
                        {t('Rebuild Index')}
                    </button>
                </div>
                <SearchStoreSection host={this.host} />
            </>
        );
    }

    protected get isolated(): boolean {
        return this.host.state.kind === 'ready' && !!this.host.state.status.isolated;
    }

    protected get memoryScopes(): MemoryScope[] {
        return memoryScopes(this.isolated);
    }

    protected renderMemory(): React.ReactNode {
        const config = this.config;
        if (!config) {
            return this.loadingConfig();
        }
        const enabled = config.memory.enabled;
        return (
            <>
                {this.isolated && (
                    <p role="note">
                        {t('This workspace is isolated: global memories and your Obsidian vault are neither read nor written here.')}
                    </p>
                )}
                <div className="bk-settings-group">
                    {this.toggle(
                        'memory.enabled',
                        enabled,
                        t('Remember between sessions'),
                        t('Decisions, facts and notes are found with your code by questions, searches and coding agents.'),
                    )}
                    {this.toggle(
                        'memory.sessions',
                        config.memory.sessions,
                        t('Remember chat sessions'),
                        t('Each chat with the Brokspace agent is saved as a private memory, so the next one can build on it.'),
                        !enabled,
                    )}
                    {this.toggle(
                        'memory.global',
                        config.memory.global,
                        t('Use my global memories'),
                        t('Your personal memories, shared by every workspace (preferences, conventions).'),
                        !enabled || this.isolated,
                    )}
                </div>
                {enabled && this.renderKnowledge()}
            </>
        );
    }

    /** The memories, with Decisions and Review next to them when brok has them. */
    protected renderKnowledge(): React.ReactNode {
        const knowledge = this.host.knowledge;
        const tabs: { id: MemoryTab; label: string }[] = [{ id: 'memories', label: t('Memories') }];
        if (knowledge.decisions) {
            tabs.push({ id: 'decisions', label: t('Decisions') });
        }
        if (knowledge.review) {
            const waiting = this.host.review?.items.length;
            tabs.push({ id: 'review', label: waiting ? t('Review ({0})', waiting) : t('Review') });
        }
        const tab = tabs.some((entry) => entry.id === this.memoryTab) ? this.memoryTab : 'memories';
        return (
            <>
                {knowledge.missing !== undefined && (
                    <p role="note" className="bk-muted bk-knowledge-hint">
                        {t(
                            'Evidence, decisions, memory review and Context Packs need a newer brok than {0}. Try "brok upgrade" in a terminal.',
                            knowledge.missing,
                        )}
                    </p>
                )}
                {tabs.length > 1 && (
                    <div className="bk-choices bk-knowledge-tabs" role="radiogroup" aria-label={t('What to show')}>
                        {tabs.map((entry) => (
                            <button
                                type="button"
                                key={entry.id}
                                role="radio"
                                aria-checked={tab === entry.id}
                                className={`bk-choice ${tab === entry.id ? 'bk-choice-on' : ''}`}
                                onClick={() => {
                                    this.memoryTab = entry.id;
                                    this.update();
                                }}
                            >
                                {entry.label}
                            </button>
                        ))}
                    </div>
                )}
                {tab === 'decisions' ? (
                    <DecisionsPane host={this.host} />
                ) : tab === 'review' ? (
                    <ReviewPane host={this.host} />
                ) : (
                    this.renderMemories()
                )}
            </>
        );
    }

    protected renderMemories(): React.ReactNode {
        const filter = this.memoryFilter.trim().toLowerCase();
        const memories = this.host.memories.filter(
            (m) =>
                (this.memoryScope === 'all' || m.scope === this.memoryScope) &&
                (!filter || `${m.title}\n${m.body}\n${m.tags.join(' ')}`.toLowerCase().includes(filter)),
        );
        return (
            <section className="bk-settings-group">
                <div className="bk-group-head">
                    <span className="bk-group-title">{t('Memories')}</span>
                    <span className="bk-spacer" />
                    <button
                        type="button"
                        className="theia-button main bk-compact"
                        onClick={() => {
                            this.showDraft = !this.showDraft;
                            this.update();
                        }}
                    >
                        <span className={codicon(this.showDraft ? 'close' : 'add')} aria-hidden="true" /> {t('New memory')}
                    </button>
                </div>
                {this.showDraft && this.renderDraft()}
                <div className="bk-filters">
                    <input
                        className="theia-input bk-grow"
                        aria-label={t('Filter memories')}
                        placeholder={t('Filter memories')}
                        value={this.memoryFilter}
                        spellCheck={false}
                        onChange={(e) => {
                            this.memoryFilter = e.currentTarget.value;
                            this.update();
                        }}
                    />
                    <div className="bk-choices" role="radiogroup" aria-label={t('Who sees it')}>
                        {(['all', ...this.memoryScopes] as const).map((scope) => (
                            <button
                                type="button"
                                key={scope}
                                role="radio"
                                aria-checked={this.memoryScope === scope}
                                className={`bk-choice ${this.memoryScope === scope ? 'bk-choice-on' : ''}`}
                                onClick={() => {
                                    this.memoryScope = scope;
                                    this.update();
                                }}
                            >
                                {scope === 'all' ? t('All') : scopeLabel(scope)}
                            </button>
                        ))}
                    </div>
                </div>
                {this.host.memoriesError && <div className="bk-error">{this.host.memoriesError}</div>}
                {!this.host.memoriesLoaded ? (
                    <div className="bk-muted">{t('Loading…')}</div>
                ) : memories.length === 0 ? (
                    <div className="bk-muted">
                        {this.host.memories.length
                            ? t('No memory matches.')
                            : t('Nothing remembered yet. Add a decision here, or ask your coding agent to remember something.')}
                    </div>
                ) : (
                    <ul className="bk-memory-list">{memories.map((m) => this.renderMemoryItem(m))}</ul>
                )}
            </section>
        );
    }

    protected renderMemoryItem(memory: Memory): React.ReactNode {
        const key = `${memory.scope}:${memory.id}`;
        const knowledge = this.host.knowledge;
        // `memory list` knows only what files state; the review knows what looking at the code found.
        const reviewed = this.host.review?.items.find((item) => `${item.scope}:${item.id}` === key);
        // Evidence is looked up by the brok that also has these commands.
        const details = (knowledge.decisions || knowledge.review) && memory.kind !== 'session';
        const open = details && this.openMemories.has(key);
        const links = memory.evidence?.length ?? 0;
        return (
            <li key={key} className="bk-memory">
                <button type="button" className="bk-memory-main" title={memory.path} onClick={() => this.host.openFile(memory.path)}>
                    <span className="bk-memory-title">{memory.title}</span>
                    <span className="bk-memory-body">{firstLine(memory.body)}</span>
                    <span className="bk-memory-meta">
                        <span className={`bk-badge bk-kind-${memory.kind}`}>{kindLabel(memory.kind)}</span>
                        <span className="bk-badge">{scopeLabel(memory.scope)}</span>
                        {knowledge.enabled && <KnowledgeBadges status={reviewed?.status ?? memory.status} standing={memory.standing} />}
                        {knowledge.enabled && links > 0 && (
                            <span className="bk-tag">{links === 1 ? t('1 link') : t('{0} links', links)}</span>
                        )}
                        {memory.tags.map((tag) => (
                            <span key={tag} className="bk-tag">
                                #{tag}
                            </span>
                        ))}
                        <span className="bk-memory-date">{memory.updated.slice(0, 10)}</span>
                    </span>
                </button>
                <span className="bk-memory-actions">{this.iconButton('trash', t('Forget'), () => this.forget(memory))}</span>
                {details && (
                    <div className="bk-memory-more">
                        <Disclosure
                            open={open}
                            label={t('Details of {0}', memory.title)}
                            onToggle={() => {
                                if (!this.openMemories.delete(key)) {
                                    this.openMemories.add(key);
                                }
                                this.update();
                            }}
                        />
                        {open && <MemoryDetail host={this.host} scope={memory.scope} id={memory.id} />}
                    </div>
                )}
            </li>
        );
    }

    protected renderDraft(): React.ReactNode {
        const draft = this.draft;
        const set = (patch: Partial<typeof draft>) => {
            this.draft = { ...draft, ...patch };
            this.update();
        };
        return (
            <form
                className="bk-draft"
                onSubmit={(e) => {
                    e.preventDefault();
                    this.saveDraft();
                }}
            >
                <input
                    className="theia-input"
                    autoFocus
                    aria-label={t('What to remember, in one line')}
                    placeholder={t('What to remember, in one line')}
                    value={draft.title}
                    onChange={(e) => set({ title: e.currentTarget.value })}
                />
                <textarea
                    className="theia-input"
                    rows={4}
                    aria-label={t('Details: why, where, what to watch out for (Markdown)')}
                    placeholder={t('Details: why, where, what to watch out for (Markdown)')}
                    value={draft.body}
                    onChange={(e) => set({ body: e.currentTarget.value })}
                />
                <div className="bk-draft-row">
                    <select
                        className="theia-select"
                        value={draft.kind}
                        aria-label={t('Kind')}
                        onChange={(e) => set({ kind: e.currentTarget.value as MemoryKind })}
                    >
                        {MEMORY_KINDS.filter((k) => k !== 'session').map((kind) => (
                            <option key={kind} value={kind}>
                                {kindLabel(kind)}
                            </option>
                        ))}
                    </select>
                    <select
                        className="theia-select"
                        value={draft.scope}
                        aria-label={t('Who sees it')}
                        onChange={(e) => set({ scope: e.currentTarget.value as MemoryScope })}
                    >
                        {this.memoryScopes.map((scope) => (
                            <option key={scope} value={scope}>
                                {scopeDescription(scope)}
                            </option>
                        ))}
                    </select>
                    <input
                        className="theia-input bk-grow"
                        aria-label={t('Tags, separated by commas')}
                        placeholder={t('Tags, separated by commas')}
                        value={draft.tags}
                        onChange={(e) => set({ tags: e.currentTarget.value })}
                    />
                    <button type="submit" className="theia-button main" disabled={!draft.title.trim() || this.busy.has('memory')}>
                        {t('Remember')}
                    </button>
                </div>
            </form>
        );
    }

    protected renderLinks(): React.ReactNode {
        const state = this.host.state;
        const links = state.kind === 'ready' ? (state.status.links ?? []) : [];
        return (
            <>
                {links.length === 0 && !this.linkDraft.open && (
                    <div className="bk-settings-group bk-empty-group">
                        <p>
                            {t(
                                'Working on a service that calls another one? Link it: questions and searches then know both, and their memories.',
                            )}
                        </p>
                    </div>
                )}
                {links.map((link) => this.renderLink(link))}
                {this.linkDraft.open ? (
                    this.renderLinkDraft()
                ) : (
                    <div className="bk-buttons">
                        <button
                            id="bk-link-new"
                            type="button"
                            className="theia-button main"
                            onClick={() => {
                                this.linkDraft.open = true;
                                this.update();
                            }}
                        >
                            <span className={codicon('link')} aria-hidden="true" /> {t('Link a workspace')}
                        </button>
                        {links.length > 0 && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={this.busy.has('sync')}
                                onClick={() => this.syncLinks()}
                            >
                                <span className={codicon('sync')} aria-hidden="true" /> {t('Sync all')}
                            </button>
                        )}
                    </div>
                )}
            </>
        );
    }

    protected renderLink(link: LinkStatus): React.ReactNode {
        const syncing = this.busy.has(`sync:${link.name}`);
        return (
            <section key={link.name} className="bk-settings-group">
                <div className="bk-group-head">
                    <span className={codicon(link.kind === 'git' ? 'repo' : 'folder')} aria-hidden="true" />
                    <span className="bk-group-title">{link.name}</span>
                    <span className="bk-badge">{link.kind === 'git' ? 'git' : t('folder')}</span>
                    {link.index === 'own' && (
                        <span className="bk-badge" title={t('A Brokspace workspace: its own index and memories are used.')}>
                            Brokspace
                        </span>
                    )}
                    <span className="bk-spacer" />
                    {this.iconButton(syncing ? 'loading codicon-modifier-spin' : 'sync', t('Sync'), () => this.syncLinks(link.name))}
                    {this.iconButton('trash', t('Unlink {0}', link.name), () => this.removeLink(link))}
                </div>
                {link.description && <p className="bk-settings-note">{link.description}</p>}
                <dl className="bk-props">
                    <dt>{t('Location')}</dt>
                    <dd className="bk-mono" title={link.path}>
                        {link.git ?? link.root}
                    </dd>
                    {link.branch && (
                        <>
                            <dt>{t('Branch')}</dt>
                            <dd>{link.branch}</dd>
                        </>
                    )}
                    <dt>{t('Index')}</dt>
                    <dd className={link.error ? 'bk-warn' : ''}>
                        {link.error ?? t('{0} files, {1} chunks', link.files.toLocaleString(), link.chunks.toLocaleString())}
                    </dd>
                    <dt>{t('Memories')}</dt>
                    <dd>{link.memory ? t('searched') : t('not searched')}</dd>
                </dl>
            </section>
        );
    }

    protected renderLinkDraft(): React.ReactNode {
        const draft = this.linkDraft;
        const isGit = /:\/\/|^git@|\.git$/.test(draft.target.trim());
        const set = (patch: Partial<typeof draft>) => {
            this.linkDraft = { ...draft, ...patch };
            this.update();
        };
        const busy = this.busy.has('link');
        return (
            <form
                id="bk-link-form"
                className="bk-settings-group bk-draft"
                onSubmit={(e) => {
                    e.preventDefault();
                    this.addLink();
                }}
            >
                <div className="bk-group-head">
                    <span className="bk-group-title">{t('Link a workspace')}</span>
                </div>
                <div className="bk-field">
                    <span>{t('Folder or git URL')}</span>
                    <div className="bk-draft-row">
                        <input
                            data-reveal="link-target"
                            className="theia-input bk-grow bk-mono"
                            autoFocus
                            aria-label={t('Folder or git URL')}
                            placeholder="../checkout · https://github.com/acme/checkout.git"
                            value={draft.target}
                            onChange={(e) => {
                                this.linkDraft = retarget(draft, e.currentTarget.value);
                                this.update();
                            }}
                        />
                        <button type="button" className="theia-button secondary" onClick={() => this.chooseFolder()}>
                            {t('Choose folder…')}
                        </button>
                    </div>
                </div>
                <div className="bk-draft-row">
                    <label className="bk-field bk-grow">
                        <span>{t('Name')}</span>
                        <input
                            className="theia-input"
                            placeholder="checkout"
                            value={draft.name}
                            onChange={(e) => {
                                this.linkDraft = rename(draft, e.currentTarget.value);
                                this.update();
                            }}
                        />
                    </label>
                    {isGit && (
                        <label className="bk-field bk-grow">
                            <span>{t('Branch')}</span>
                            <input
                                className="theia-input"
                                placeholder="main"
                                value={draft.branch ?? ''}
                                onChange={(e) => set({ branch: e.currentTarget.value })}
                            />
                        </label>
                    )}
                </div>
                <label className="bk-field">
                    <span>{t('How this workspace uses it (optional, helps the AI)')}</span>
                    <input
                        className="theia-input"
                        placeholder={t('Carts and payments; we call its createOrder API')}
                        value={draft.description ?? ''}
                        onChange={(e) => set({ description: e.currentTarget.value })}
                    />
                </label>
                <label className="bk-check">
                    <input type="checkbox" checked={draft.memory !== false} onChange={(e) => set({ memory: e.currentTarget.checked })} />
                    <span>{t('Search its memories too')}</span>
                </label>
                <div className="bk-buttons">
                    <button type="submit" className="theia-button main" disabled={busy || !draft.name.trim() || !draft.target.trim()}>
                        {busy ? t('Linking and indexing…') : t('Link and index')}
                    </button>
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={busy}
                        onClick={() => {
                            this.linkDraft = emptyLink();
                            this.update();
                            this.focusIfLost('bk-link-new');
                        }}
                    >
                        {t('Cancel')}
                    </button>
                </div>
            </form>
        );
    }

    protected mcp: McpStatus | 'loading' | undefined;

    /** Read when the section is shown, and again each time it is asked for. */
    protected loadMcp(): void {
        this.mcp = 'loading';
        void this.host.rpc<McpStatus>('mcpStatus').then((status) => {
            this.mcp = status;
            this.forceUpdate();
        });
    }

    /** Coding Agents: read from brok when the section is shown and after each change. */
    protected agents: AgentStatus[] | undefined;
    protected agentsError: string | undefined;
    protected servers: McpServers | undefined;
    protected serversError: string | undefined;
    /** Agent id -> what its last enable or disable left to do or know. */
    protected agentNotes = new Map<string, { manual?: AgentManual | null; skillsLeft?: number; error?: string }>();
    protected exporting: ExportState | undefined;
    protected newDestination: { id: string; dir: string } | undefined;

    protected loadAgents(): void {
        this.busy.add('agents');
        void Promise.allSettled([this.host.rpc<AgentStatus[]>('agentStatus'), this.host.rpc<McpServers>('mcpServers')]).then(
            ([agents, servers]) => {
                this.busy.delete('agents');
                this.agents = agents.status === 'fulfilled' ? agents.value : undefined;
                this.agentsError = agents.status === 'rejected' ? agentsFailure(agents.reason) : undefined;
                this.servers = servers.status === 'fulfilled' ? servers.value : undefined;
                this.serversError = servers.status === 'rejected' ? agentsFailure(servers.reason) : undefined;
                this.update();
            },
        );
    }

    protected async toggleAgent(agent: AgentStatus, enable: boolean): Promise<void> {
        if (!enable && !(await this.confirmDisconnect(agent))) {
            return;
        }
        const key = `agent:${agent.id}`;
        this.busy.add(key);
        this.agentNotes.delete(agent.id);
        this.update();
        try {
            if (enable) {
                const done = await this.host.rpc<AgentEnabled>('enableAgent', agent.id);
                this.agentNotes.set(agent.id, { manual: done.manual });
            } else {
                const done = await this.host.rpc<AgentDisabled>('disableAgent', agent.id);
                this.agentNotes.set(agent.id, { manual: done.manual, skillsLeft: done.removed.skills_left });
            }
        } catch (error) {
            this.agentNotes.set(agent.id, { error: message(error) });
        } finally {
            this.busy.delete(key);
            this.loadAgents();
        }
    }

    /** Disconnecting deletes files from the agent's folders: name them and ask first. */
    protected confirmDisconnect(agent: AgentStatus): Promise<boolean> {
        const parts = [
            ...(agent.mcp ? [t('the brok MCP entry in {0}', agent.config_path ?? agent.name)] : []),
            ...(agent.skills > 0 && agent.skills_dir ? [t('{0} exported Quick Skills in {1}', agent.skills, agent.skills_dir)] : []),
        ];
        const text = parts.length
            ? t('Disconnect {0}? This removes {1}.', agent.name, parts.join(t(' and ')))
            : t('Disconnect {0}?', agent.name);
        return this.host.confirm(text, t('Disconnect'));
    }

    protected async exportSkills(allowOutside = false): Promise<void> {
        if (this.exporting?.running) {
            return;
        }
        this.exporting = startExport();
        this.update();
        try {
            const summaries = await this.host.rpc<ExportSummary[]>('exportSkills', allowOutside);
            this.exporting = { ...this.exporting, running: false, done: 1, current: undefined, summaries };
        } catch (error) {
            this.exporting = { ...this.exporting, running: false, current: undefined, error: message(error) };
        }
        this.update();
        this.loadAgents();
    }

    protected async allowOutside(): Promise<void> {
        const agree = t('Write There');
        if (
            await this.host.confirm(
                t(
                    'brok.yml sends Quick Skills to folders outside this workspace. Write there? brok remembers your answer on this machine.',
                ),
                agree,
            )
        ) {
            await this.exportSkills(true);
        }
    }

    protected async changeDestination(id: string): Promise<void> {
        const dir = await this.host.rpc<string | undefined>('chooseExportFolder');
        if (dir) {
            await this.save(`skills.export.${id}`, dir);
        }
    }

    protected editDestination(draft: { id: string; dir: string } | undefined): void {
        this.newDestination = draft;
        this.update();
    }

    protected async addDestination(): Promise<void> {
        const draft = this.newDestination;
        if (!draft || !validAgentId(draft.id) || !draft.dir.trim()) {
            return;
        }
        await this.save(`skills.export.${draft.id}`, draft.dir.trim());
        if (this.feedback.get(`skills.export.${draft.id}`)?.ok) {
            this.newDestination = undefined;
            this.update();
        }
    }

    protected renderAgents(): React.ReactNode {
        if (this.mcp === undefined) {
            this.loadMcp();
        }
        if (this.agents === undefined && this.agentsError === undefined && !this.busy.has('agents')) {
            this.loadAgents();
        }
        const mcp = this.mcp === 'loading' || this.mcp === undefined ? undefined : this.mcp;
        const refresh = (
            <button
                type="button"
                className="theia-button secondary bk-compact"
                disabled={this.busy.has('agents')}
                onClick={() => {
                    this.mcp = undefined;
                    this.loadAgents();
                }}
            >
                <span className={codicon('refresh')} aria-hidden="true" /> {t('Refresh')}
            </button>
        );
        return (
            <>
                <section className="bk-settings-group" aria-label={t('MCP Server')}>
                    <div className="bk-group-head">
                        <span className="bk-group-title">{t('MCP Server')}</span>
                        <span className="bk-spacer" />
                        {refresh}
                    </div>
                    <div className="bk-setting">
                        <span className={`bk-setting-icon ${codicon('server')}`} aria-hidden="true" />
                        <div className="bk-setting-text">
                            <div className="bk-setting-label">{t('MCP server in this editor')}</div>
                            <div className="bk-setting-description" role="status">
                                {mcp ? mcpText(mcp) : t('Loading…')}
                            </div>
                        </div>
                        <div className="bk-setting-control">
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() => this.run('workbench.action.openSettings', 'brokspace.mcp.enabled')}
                            >
                                {t('Change')}
                            </button>
                        </div>
                    </div>
                    {this.renderBrokMcp()}
                    {this.renderServers()}
                </section>
                {this.renderAgentConnections()}
                {this.renderExport()}
                {this.renderShardModels()}
            </>
        );
    }

    protected renderBrokMcp(): React.ReactNode {
        const brok = this.servers?.brok;
        const text = brok
            ? brok.startable
                ? brok.daemon
                    ? t('Coding agents can start it here; searches reuse the running brok service.')
                    : t('Coding agents can start it here. Start Brokspace for faster searches.')
                : !brok.on_path
                  ? t('brok is not on PATH, so coding agents cannot start it.')
                  : t('Available once the folder is set up')
            : (this.serversError ?? t('Loading…'));
        return (
            <div className="bk-setting">
                <span className={`bk-setting-icon ${codicon(brok?.startable ? 'pass' : 'warning')}`} aria-hidden="true" />
                <div className="bk-setting-text">
                    <div className="bk-setting-label">
                        {t('Brokspace MCP server')} {brok && <span className="bk-badge bk-mono">{brok.command}</span>}
                    </div>
                    <div className={`bk-setting-description ${this.serversError ? 'bk-warn' : ''}`} role="status">
                        {text}
                    </div>
                </div>
            </div>
        );
    }

    protected renderServers(): React.ReactNode {
        const servers = this.servers?.servers;
        if (!servers) {
            return undefined;
        }
        return (
            <div className="bk-setting bk-setting-list">
                <span className={`bk-setting-icon ${codicon('list-unordered')}`} aria-hidden="true" />
                <div className="bk-setting-text">
                    <div className="bk-setting-label">{t('MCP servers in this workspace')}</div>
                    {servers.length === 0 ? (
                        <div className="bk-setting-description">{t('No agent config in this workspace declares an MCP server.')}</div>
                    ) : (
                        <ul className="bk-rows">
                            {servers.map((server) => (
                                <li key={`${server.source}:${server.name}`} className="bk-row">
                                    <span className="bk-row-main">
                                        <span className="bk-row-title">{server.name || server.source}</span>
                                        <span className="bk-setting-description bk-mono">
                                            {server.name ? `${server.source} · ${server.transport}` : server.source}
                                        </span>
                                    </span>
                                    <span
                                        className={`bk-badge ${server.status === 'missing' || server.status === 'unparsed' ? 'bk-warn' : ''}`}
                                    >
                                        {serverStatusText(server.status)}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>
        );
    }

    protected renderAgentConnections(): React.ReactNode {
        return (
            <section className="bk-settings-group" aria-label={t('Connect Coding Agents')}>
                <div className="bk-group-head">
                    <span className="bk-group-title">{t('Connect Coding Agents')}</span>
                    <span className="bk-spacer" />
                    <button type="button" className="theia-button secondary bk-compact" onClick={() => this.run('brokspace.connectAgents')}>
                        <span className={codicon('plug')} aria-hidden="true" /> {t('Connect Detected')}
                    </button>
                </div>
                <p className="bk-setting-description">
                    {t(
                        'Gives each agent Brokspace search and memory over MCP, plus the Quick Skills. Disconnecting removes only what brok added.',
                    )}
                </p>
                {this.agentsError && (
                    <p className="bk-warn" role="alert">
                        {this.agentsError}
                    </p>
                )}
                {!this.agents && !this.agentsError && <div className="bk-muted">{t('Loading…')}</div>}
                {this.agents?.map((agent) => this.renderAgent(agent))}
            </section>
        );
    }

    protected renderAgent(agent: AgentStatus): React.ReactNode {
        const state = agentState(agent);
        const busy = this.busy.has(`agent:${agent.id}`);
        const note = this.agentNotes.get(agent.id);
        const sharedSkills = this.agents?.find((a) => a.id === 'agents');
        const details = [
            agent.config_path && (agent.mcp ? t('MCP in {0}', agent.config_path) : t('No MCP entry in {0}', agent.config_path)),
            agent.skills_dir && t('{0} Quick Skills in {1}', agent.skills, agent.skills_dir),
        ].filter(Boolean);
        const connected = state === 'connected';
        return (
            <div key={agent.id} className="bk-setting" data-agent={agent.id}>
                <span
                    className={`bk-setting-icon ${codicon(connected ? 'pass-filled' : state === 'user-settings' ? 'info' : 'circle-large-outline')}`}
                    aria-hidden="true"
                />
                <div className="bk-setting-text">
                    <div className="bk-setting-label">
                        {agent.name} <span className={`bk-badge ${connected ? 'bk-badge-accent' : ''}`}>{agentStateText(state)}</span>
                    </div>
                    {details.length > 0 && <div className="bk-setting-description bk-mono">{details.join(' · ')}</div>}
                    {note?.error && (
                        <div className="bk-warn" role="alert">
                            {note.error}
                        </div>
                    )}
                    {!!note?.skillsLeft && (
                        <div className="bk-setting-description" role="status">
                            {t(
                                '{0} Quick Skills stay in {1}, which other agents share. Disconnect "{2}" to remove them.',
                                note.skillsLeft,
                                sharedSkills?.skills_dir ?? '.agents/skills',
                                sharedSkills?.name ?? 'agents',
                            )}
                        </div>
                    )}
                    {note?.manual && this.renderManual(note.manual)}
                </div>
                <div className="bk-setting-control">
                    {state === 'user-settings' ? (
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={busy}
                            onClick={() => void this.toggleAgent(agent, true)}
                        >
                            {t('Show Setup')}
                        </button>
                    ) : (
                        <button
                            type="button"
                            className={`theia-button ${connected ? 'secondary' : ''}`}
                            disabled={busy}
                            aria-label={connected ? t('Disconnect {0}', agent.name) : t('Connect {0}', agent.name)}
                            onClick={() => void this.toggleAgent(agent, !connected)}
                        >
                            {busy ? t('Working…') : connected ? t('Disconnect') : t('Connect')}
                        </button>
                    )}
                </div>
            </div>
        );
    }

    protected renderManual(manual: AgentManual): React.ReactNode {
        const text = manual.snippet ?? manual.remove ?? '';
        return (
            <div className="bk-manual">
                <div className="bk-setting-description">
                    {manual.snippet ? t('Add this to {0} by hand:', manual.file) : t('Remove this from {0} by hand:', manual.file)}
                </div>
                <pre className="bk-mono bk-snippet">{text}</pre>
                <button type="button" className="theia-button secondary bk-compact" onClick={() => void this.host.rpc('copy', text)}>
                    <span className={codicon('copy')} aria-hidden="true" /> {t('Copy')}
                </button>
            </div>
        );
    }

    protected renderExport(): React.ReactNode {
        const config = this.config;
        const exporting = this.exporting;
        const list = destinations(config?.skills?.export);
        const draft = this.newDestination;
        return (
            <section className="bk-settings-group" aria-label={t('Export Quick Skills to Coding Agents')}>
                <div className="bk-group-head">
                    <span className="bk-group-title">{t('Export Quick Skills to Coding Agents')}</span>
                    <span className="bk-spacer" />
                    <button
                        type="button"
                        className="theia-button bk-compact"
                        disabled={exporting?.running}
                        onClick={() => void this.exportSkills()}
                    >
                        <span className={codicon('export')} aria-hidden="true" /> {t('Export')}
                    </button>
                </div>
                {!config && this.loadingConfig()}
                {config &&
                    list.map((d) => {
                        const key = `skills.export.${d.id}`;
                        const feedback = this.feedback.get(key);
                        return (
                            <div key={d.id} className="bk-setting" data-destination={d.id}>
                                <span className={`bk-setting-icon ${codicon('folder')}`} aria-hidden="true" />
                                <div className="bk-setting-text">
                                    <div className="bk-setting-label">
                                        {agentLabel(d.id)} {d.added && <span className="bk-badge">{t('Custom')}</span>}
                                    </div>
                                    <div className="bk-setting-description bk-mono">
                                        {d.dir}
                                        {!d.custom && ` (${t('default')})`}
                                    </div>
                                    {feedback && <div className={feedback.ok ? 'bk-saved' : 'bk-warn'}>{feedback.text}</div>}
                                </div>
                                <div className="bk-setting-control bk-buttons">
                                    <button
                                        type="button"
                                        className="theia-button secondary bk-compact"
                                        disabled={this.busy.has(key)}
                                        aria-label={t('Change the folder of {0}', agentLabel(d.id))}
                                        onClick={() => void this.changeDestination(d.id)}
                                    >
                                        {t('Change')}
                                    </button>
                                    {d.custom && (
                                        <button
                                            type="button"
                                            className="theia-button secondary bk-compact"
                                            disabled={this.busy.has(key)}
                                            aria-label={d.added ? t('Remove {0}', d.id) : t('Reset the folder of {0}', agentLabel(d.id))}
                                            onClick={() => void this.unset(key)}
                                        >
                                            {d.added ? t('Remove') : t('Reset')}
                                        </button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                {config && !draft && (
                    <div className="bk-buttons">
                        <button
                            type="button"
                            className="theia-button secondary bk-compact"
                            onClick={() => this.editDestination({ id: '', dir: '' })}
                        >
                            <span className={codicon('add')} aria-hidden="true" /> {t('Add Destination')}
                        </button>
                    </div>
                )}
                {draft && (
                    <div className="bk-draft">
                        <label className="bk-field">
                            <span>{t('Agent id')}</span>
                            <input
                                className="theia-input bk-text"
                                value={draft.id}
                                aria-invalid={!!draft.id && !validAgentId(draft.id)}
                                aria-describedby={draft.id && !validAgentId(draft.id) ? 'bk-dest-id-error' : undefined}
                                placeholder="my-agent"
                                onChange={(e) => this.editDestination({ ...draft, id: e.target.value.trim() })}
                            />
                        </label>
                        {draft.id && !validAgentId(draft.id) && (
                            <div className="bk-warn" id="bk-dest-id-error" role="alert">
                                {t('Use lowercase letters, digits and dashes.')}
                            </div>
                        )}
                        <label className="bk-field">
                            <span>{t('Folder')}</span>
                            <input
                                className="theia-input bk-text"
                                value={draft.dir}
                                placeholder="tools/my-agent/skills"
                                onChange={(e) => this.editDestination({ ...draft, dir: e.target.value })}
                            />
                        </label>
                        {this.feedback.get(`skills.export.${draft.id}`)?.ok === false && (
                            <div className="bk-warn" role="alert">
                                {this.feedback.get(`skills.export.${draft.id}`)?.text}
                            </div>
                        )}
                        <div className="bk-buttons">
                            <button
                                type="button"
                                className="theia-button"
                                disabled={!validAgentId(draft.id) || !draft.dir.trim()}
                                onClick={() => void this.addDestination()}
                            >
                                {t('Add')}
                            </button>
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={async () => {
                                    const dir = await this.host.rpc<string | undefined>('chooseExportFolder');
                                    if (dir) {
                                        this.editDestination({ ...draft, dir });
                                    }
                                }}
                            >
                                {t('Choose Folder…')}
                            </button>
                            <button type="button" className="theia-button secondary" onClick={() => this.editDestination(undefined)}>
                                {t('Cancel')}
                            </button>
                        </div>
                    </div>
                )}
                {exporting && this.renderExportProgress(exporting)}
            </section>
        );
    }

    protected renderExportProgress(exporting: ExportState): React.ReactNode {
        const percent = Math.round(exporting.done * 100);
        return (
            <div className="bk-export" aria-live="polite">
                {exporting.running && (
                    <>
                        <div
                            className="bk-meter"
                            role="progressbar"
                            aria-label={t('Exporting Quick Skills')}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={percent}
                        >
                            <div className="bk-meter-bar" style={{ width: `${percent}%` }} />
                        </div>
                        <div className="bk-setting-description">
                            {exporting.current
                                ? `${agentLabel(exporting.current.agent)}: ${exporting.current.skill}`
                                : t('Exporting Quick Skills')}
                        </div>
                    </>
                )}
                {exporting.error && (
                    <div className="bk-warn" role="alert">
                        {exporting.error}
                    </div>
                )}
                {!exporting.running && exporting.summaries.length > 0 && (
                    <ul className="bk-rows" aria-label={t('Where the Quick Skills went')}>
                        {exporting.summaries.map((s) => (
                            <li key={s.agent} className="bk-row">
                                <span className="bk-row-main">
                                    <span className="bk-row-title">{agentLabel(s.agent)}</span>
                                    <span className="bk-setting-description bk-mono">{s.dir}</span>
                                    {s.errors.map((e) => (
                                        <span key={`${e.skill}:${e.error}`} className="bk-warn">
                                            {e.skill ? `${e.skill}: ${e.error}` : e.error}
                                        </span>
                                    ))}
                                </span>
                                <span className={`bk-badge ${s.errors.length ? 'bk-warn' : ''}`}>
                                    {s.shared_with?.length && !s.exported.length && !s.errors.length
                                        ? t('shared folder')
                                        : t('{0} exported · {1} skipped', s.exported.length, s.skipped.length)}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                {!exporting.running && needsOutsideConsent(exporting.summaries) && (
                    <div className="bk-buttons">
                        <button type="button" className="theia-button secondary" onClick={() => void this.allowOutside()}>
                            {t('Write Outside the Workspace…')}
                        </button>
                    </div>
                )}
            </div>
        );
    }

    /** The VS Code settings of Brok Agents, read when the section is shown. */
    protected agentSettings: { steps: string; provider: string } | undefined;

    protected loadAgentSettings(): void {
        this.busy.add('agent-settings');
        void Promise.all([
            this.host.rpc<string>('brokSetting', 'notifications.steps'),
            this.host.rpc<string>('brokSetting', 'agents.provider'),
        ])
            .then(([steps, provider]) => {
                this.agentSettings = { steps, provider };
            })
            .catch(() => {
                this.agentSettings = { steps: 'failures', provider: '' };
            })
            .finally(() => {
                this.busy.delete('agent-settings');
                this.update();
            });
    }

    protected async saveAgentSetting(key: 'notifications.steps' | 'agents.provider', value: string): Promise<void> {
        try {
            await this.host.rpc('setBrokSetting', key, value);
            this.feedback.set(key, { ok: true, text: t('Saved') });
            setTimeout(() => {
                this.feedback.delete(key);
                this.update();
            }, 2500);
        } catch (error) {
            this.feedback.set(key, { ok: false, text: message(error) });
        }
        this.loadAgentSettings();
    }

    protected renderBrokAgents(): React.ReactNode {
        if (!this.config) {
            return this.loadingConfig();
        }
        if (!this.agentSettings && !this.busy.has('agent-settings')) {
            this.loadAgentSettings();
        }
        const settings = this.agentSettings ?? { steps: 'failures', provider: '' };
        const providers = Object.keys(this.config.llm.providers ?? {});
        const threads = Math.min(MAX_CONCURRENCY, Math.floor(globalThis.navigator?.hardwareConcurrency ?? 0));
        return (
            <>
                <section className="bk-settings-group" aria-label={t('Running agents')}>
                    <div className="bk-group-head">
                        <span className="bk-group-title">{t('Running agents')}</span>
                        <span className="bk-spacer" />
                        <button
                            type="button"
                            className="theia-button secondary bk-compact"
                            onClick={() => this.run('brokspace.openAgents')}
                        >
                            {t('Open Brok Agents')}
                        </button>
                    </div>
                    {this.number(
                        CONCURRENCY_KEY,
                        concurrencyOf(this.config),
                        t('Agents at once'),
                        t(
                            'How many agents work at the same time; the others wait in the queue and the Brok Agents page shows them as waiting. The default is {0}: a local model serves few calls at once, so raise it with care. It takes effect when Brokspace restarts.',
                            DEFAULT_CONCURRENCY,
                        ),
                        1,
                        MAX_CONCURRENCY,
                        1,
                    )}
                    {threads > 0 && threads !== concurrencyOf(this.config) && (
                        <div className="bk-buttons">
                            <button
                                type="button"
                                className="theia-button secondary bk-compact"
                                onClick={() => void this.save(CONCURRENCY_KEY, threads)}
                            >
                                {t('Use {0}, the threads of this machine', threads)}
                            </button>
                        </div>
                    )}
                </section>
                <section className="bk-settings-group" aria-label={t('Notifications')}>
                    <div className="bk-group-head">
                        <span className="bk-group-title">{t('Notifications')}</span>
                    </div>
                    {this.select(
                        'notifications.steps',
                        settings.steps,
                        [
                            ['off', t('None')],
                            ['failures', t('Failures only')],
                            ['all', t('Every step and every finished agent')],
                        ],
                        t('Tell me about'),
                        t(
                            'A failed agent, or one paused on a failed Quick Skill, is worth a message. A message for each step is only for watching an agent closely.',
                        ),
                        (next) => void this.saveAgentSetting('notifications.steps', next),
                    )}
                </section>
                <section className="bk-settings-group" aria-label={t('Advanced')}>
                    <div className="bk-group-head">
                        <span className="bk-group-title">{t('Advanced')}</span>
                    </div>
                    {this.select(
                        'agents.provider',
                        providers.includes(settings.provider) ? settings.provider : '',
                        [['', t('Default ({0})', this.config.llm.default)], ...providers.map((name): [string, string] => [name, name])],
                        t('Model for new agents'),
                        t(
                            'The model a new agent asks unless you pick another in the New agent form. A model brok runs through an agent CLI is chosen the same way.',
                        ),
                        (next) => void this.saveAgentSetting('agents.provider', next),
                    )}
                </section>
            </>
        );
    }

    /** What picking a model per shard needs, read when Coding agents is shown. */
    protected shardModels: ShardModelData | undefined;
    /** What was last asked for: the shards and their versions. */
    protected shardModelsAsked: string | undefined;
    /** What `brok llm models` said for each provider (by connection); `null` while it is asked. */
    protected shardCatalogs = new Map<string, LlmCatalog | null>();
    /** The text typed to filter a shard's long model list. */
    protected shardFilters = new Map<string, string>();

    /**
     * Whether brok and brok-agent apply a model per shard, which shards ask a model at all, and the agent CLIs
     * brok detects. All of it comes from brok: the extension reads no file of those CLIs.
     */
    protected async loadShardModels(asked: string, shards: ShardInfo[]): Promise<void> {
        this.shardModelsAsked = asked;
        const data: ShardModelData = { takesRoles: false, asks: new Map(), detected: [] };
        // A newer read, or a new visit, replaces this one.
        const show = () => {
            if (this.shardModelsAsked === asked) {
                this.shardModels = data;
                this.update();
            }
        };
        try {
            data.takesRoles = await this.host.rpc<boolean>('takesShardRoles');
            const state = this.host.state;
            if (state.kind === 'ready' && !shardModelSupport(data.takesRoles, state.status.shards ?? []).needs) {
                for (const shard of shards) {
                    try {
                        const details = await this.host.rpc<ShardDetails>('shardInfo', shard.name);
                        data.asks.set(shard.name, shardAsks(details.manifest));
                    } catch (error) {
                        data.asks.set(shard.name, message(error));
                    }
                }
                if ([...data.asks.values()].includes(true)) {
                    // Asking each CLI for its version takes a while: the pickers do not wait for it.
                    show();
                    data.detected = await this.host.rpc<DetectedCli[]>('detectClis').catch(() => []);
                }
            }
        } catch (error) {
            data.error = message(error);
        }
        show();
    }

    /** Asks for the model list of each provider, each on its own: one that is slow or down holds back no other. */
    protected loadShardCatalogs(config: BrokConfig): void {
        const catalogs = this.shardCatalogs;
        for (const { id, base } of providerConnections(config)) {
            if (catalogs.has(id)) {
                continue;
            }
            catalogs.set(id, null);
            const failed = (error: string): LlmCatalog => ({
                id: base,
                kind: 'api',
                default: false,
                model: '',
                source: 'suggested',
                models: [],
                error,
            });
            void this.host
                .rpc<LlmCatalog[]>('llmModels', base)
                .then(
                    ([found]) => found ?? failed(t('brok listed nothing for {0}.', base)),
                    (error) => failed(message(error)),
                )
                .then((catalog) => {
                    if (catalogs === this.shardCatalogs) {
                        catalogs.set(id, catalog);
                        this.update();
                    }
                });
        }
    }

    protected renderShardModels(): React.ReactNode {
        const state = this.host.state;
        const status = state.kind === 'ready' ? state.status : undefined;
        const shards = (status?.shards ?? []).filter((shard) => shard.state !== 'skills');
        const config = this.config;
        if (config && shards.length > 0) {
            const asked = JSON.stringify([status?.version, shards.map((s) => [s.name, s.version])]);
            if (this.shardModelsAsked !== asked) {
                void this.loadShardModels(asked, shards);
            }
        }
        const data = this.shardModels;
        const support = data && !data.error ? shardModelSupport(data.takesRoles, status?.shards ?? []) : undefined;
        // The lists are only asked for where there is a picker to show them in.
        const picking = !!config && !!support && !support.needs && shards.some((s) => data?.asks.get(s.name) === true);
        if (config && picking) {
            this.loadShardCatalogs(config);
        }
        const catalogs = new Map([...this.shardCatalogs].filter((entry): entry is [string, LlmCatalog] => !!entry[1]));
        const list = config && picking ? shardModelList(config, catalogs, data?.detected ?? []) : undefined;
        return (
            <section className="bk-settings-group" aria-label={t('Shards')}>
                <div className="bk-group-head">
                    <span className="bk-group-title">{t('Shards')}</span>
                    <span className="bk-spacer" />
                    <button type="button" className="theia-button secondary bk-compact" onClick={() => this.run('brokspace.installShard')}>
                        {t('Install a Shard…')}
                    </button>
                </div>
                <p className="bk-setting-description">{t('Agents that run on this machine for this workspace.')}</p>
                {shards.length === 0 && <div className="bk-muted">{t('No shard with an agent is installed.')}</div>}
                {shards.length > 0 && !data && <div className="bk-muted">{t('Loading…')}</div>}
                {data?.error && (
                    <div className="bk-warn bk-wrap" role="alert">
                        {data.error}
                    </div>
                )}
                {shards.length > 0 && support && (
                    <p className="bk-setting-description" data-shard-models={support.needs ?? 'ready'}>
                        {support.needs === 'brok'
                            ? t('Picking a model per shard needs a newer brok. Until then, every shard uses the default model.')
                            : support.needs === 'agent'
                              ? support.installed
                                  ? t(
                                        'Picking a model per shard needs a brok-agent newer than {0} (installed: {1}). Until then, every shard uses the default model.',
                                        AGENT_IGNORES_SHARD_ROLES,
                                        support.installed,
                                    )
                                  : t(
                                        'Picking a model per shard needs a brok-agent newer than {0}, which is not installed here.',
                                        AGENT_IGNORES_SHARD_ROLES,
                                    )
                              : t('A shard that asks a model uses the default one unless you pick another here.')}
                    </p>
                )}
                {config && list && this.renderShardModelNotes(config, list, catalogs, shards)}
                {config && data && shards.map((shard) => this.renderShardModel(config, data, shard, support, list, catalogs))}
                <div className="bk-buttons">
                    <button type="button" className="theia-button secondary bk-compact" onClick={() => this.showSection('model')}>
                        <span className={codicon('hubot')} aria-hidden="true" /> {t('AI Models')}
                    </button>
                </div>
            </section>
        );
    }

    /** What is still being listed, and the providers that could not list: only their configured models show. */
    protected renderShardModelNotes(
        config: BrokConfig,
        list: ShardModelList,
        catalogs: ReadonlyMap<string, LlmCatalog>,
        shards: ShardInfo[],
    ): React.ReactNode {
        // The provider of a shard's model says its own problem under that shard.
        const inUse = new Set(
            shards
                .filter((shard) => this.shardModels?.asks.get(shard.name) === true)
                .map((shard) => config.llm.providers?.[config.llm.roles?.[`shard:${shard.name}`] || config.llm.default])
                .map((provider) => provider && connectionKey(provider)),
        );
        const loading = list.groups.some((group) => !group.detected && !catalogs.has(group.id));
        return (
            <>
                {/* Kept while empty, so a screen reader hears it appear; it takes no room then. */}
                <div className={loading ? 'bk-muted' : 'bk-sr-only'} role="status" data-shard-lists={loading ? 'loading' : 'ready'}>
                    {loading ? t('Loading the model lists…') : ''}
                </div>
                {list.groups.map((group) => {
                    const catalog = catalogs.get(group.id);
                    if (!catalog || inUse.has(group.id)) {
                        return undefined;
                    }
                    const note =
                        catalog.error ??
                        (catalog.source === 'reported' && catalog.models.length === 0 ? t('It lists no model.') : undefined);
                    return (
                        note && (
                            <div key={group.id} className="bk-setting-description bk-wrap" data-provider-note={group.name}>
                                {`${group.name}: ${note}`}
                            </div>
                        )
                    );
                })}
            </>
        );
    }

    /** `local`, `CLI`, `cloud` or `remote`, as an option of the picker says it. */
    protected destinationName(where: Destination): string {
        return where === 'local' ? t('local') : where === 'cli' ? t('CLI') : where === 'cloud' ? t('cloud') : t('remote');
    }

    protected renderShardModel(
        config: BrokConfig,
        data: ShardModelData,
        shard: ShardInfo,
        support: ShardModelSupport | undefined,
        list: ShardModelList | undefined,
        catalogs: ReadonlyMap<string, LlmCatalog>,
    ): React.ReactNode {
        const key = shardRoleKey(shard.name);
        const value = config.llm.roles?.[`shard:${shard.name}`] ?? '';
        const asks = support && !support.needs ? data.asks.get(shard.name) : undefined;
        const pickable = asks === true && !!list;
        const id = `bk-shard-model-${shard.name}`;
        const effective = value || config.llm.default;
        const provider = config.llm.providers?.[effective];
        const where = provider ? modelDestination(provider) : undefined;
        const catalog = provider ? catalogs.get(connectionKey(provider)) : undefined;
        const missing =
            provider &&
            where !== 'cli' &&
            catalog &&
            !catalog.error &&
            catalog.models.length > 0 &&
            !catalog.models.some((model) => sameModel(provider, model, provider.model));
        // The login state brok reports is of the CLI on PATH: one pinned to a path may differ.
        const loggedOut =
            where === 'cli' && !provider?.path && data.detected.some((d) => d.id === provider?.command && d.login === 'needed');
        const byDefault = config.llm.providers?.[config.llm.default];
        const defaultWhere = byDefault ? modelDestination(byDefault) : undefined;
        const recommended = list?.recommended;
        const filter = this.shardFilters.get(shard.name) ?? '';
        const total = list?.groups.reduce((sum, group) => sum + group.options.length, 0) ?? 0;
        const shown = filterShardModels(list?.groups ?? [], total > FILTER_ABOVE ? filter : '', value);
        const matches = shown.reduce((sum, group) => sum + group.options.length, 0);
        const optionText = (group: ShardModelGroup, option: ShardModelOption) => {
            const entry = option.pick.entry;
            // The entry's own name only when it says more than its provider's, or two entries hold the same model.
            const named =
                entry &&
                entry !== group.name &&
                (!entry.startsWith(`${group.name}-`) || group.options.some((o) => o !== option && o.pick.model === option.pick.model));
            const model = option.pick.model || t('its own default');
            return `${model} · ${group.name}${named ? ` (${entry})` : ''} · ${this.destinationName(option.where)}`;
        };
        return (
            <div key={shard.name} className="bk-setting" data-shard={shard.name}>
                <span className={`bk-setting-icon ${codicon('extensions')}`} aria-hidden="true" />
                <div className="bk-setting-text">
                    {pickable ? (
                        <label className="bk-setting-label" htmlFor={id}>
                            {shard.name}
                        </label>
                    ) : (
                        <span className="bk-setting-label">{shard.name}</span>
                    )}
                    <div className="bk-setting-description">{shard.description}</div>
                    {asks === false && (
                        <div className="bk-setting-description">
                            {shard.name === 'brok-agent'
                                ? t('It answers the questions, with the default model and the roles of AI Models.')
                                : t('It asks no model, so there is none to pick.')}
                        </div>
                    )}
                    {typeof asks === 'string' && <div className="bk-warn bk-wrap">{asks}</div>}
                    {value && (support?.needs || asks === false) && (
                        <div className="bk-warn bk-wrap">
                            {t('brok.yml names {0} for this shard, which has no effect here.', value)}{' '}
                            <button
                                type="button"
                                className="bk-link-button"
                                aria-label={t('Remove the model of {0}', shard.name)}
                                onClick={() => void this.unset(key)}
                            >
                                {t('Remove')}
                            </button>
                        </div>
                    )}
                    {pickable && provider && where !== 'local' && (
                        <div className="bk-setting-description bk-wrap" id={`${id}-note`}>
                            {where === 'cli'
                                ? t(
                                      'Its questions, and the code brok retrieves for them, go to the agent CLI {0} and its provider.',
                                      provider.command ?? effective,
                                  )
                                : where === 'cloud'
                                  ? t(
                                        '{0} is a cloud model: its questions, and the code brok retrieves for them, leave this machine.',
                                        provider.model,
                                    )
                                  : t(
                                        'Its questions, and the code brok retrieves for them, go to {0}, which is not this machine.',
                                        providerHost(provider),
                                    )}
                        </div>
                    )}
                    {pickable && catalog?.error && <div className="bk-warn bk-wrap">{`${effective}: ${catalog.error}`}</div>}
                    {pickable && missing && (
                        <div className="bk-warn bk-wrap">{t('{0} does not list the model {1}.', effective, provider.model)}</div>
                    )}
                    {pickable && loggedOut && (
                        <div className="bk-warn bk-wrap">{t('{0} is not logged in: use Log in… in AI Models.', effective)}</div>
                    )}
                    {/* Offered, never applied on its own: the shard keeps the default until the user says otherwise. */}
                    {pickable && list && !value && recommended && defaultWhere !== 'local' && (
                        <div className="bk-setting-description">
                            {t('The default model is not on this machine.')}{' '}
                            <button
                                type="button"
                                className="bk-link-button"
                                aria-label={t('Use {0} for {1}', recommended, shard.name)}
                                onClick={() => void this.pickShardModel(config, shard.name, recommended, list)}
                            >
                                {t('Use {0}', recommended)}
                            </button>
                        </div>
                    )}
                    {this.feedbackLine(key)}
                </div>
                {pickable && (
                    <div className="bk-setting-control bk-model-picker">
                        {total > FILTER_ABOVE && (
                            <>
                                <input
                                    className="theia-input bk-text"
                                    type="search"
                                    aria-label={t('Filter the models of {0}', shard.name)}
                                    placeholder={t('Filter models')}
                                    value={filter}
                                    onChange={(e) => {
                                        this.shardFilters.set(shard.name, e.currentTarget.value);
                                        this.update();
                                    }}
                                />
                                <div className="bk-setting-description" role="status">
                                    {filter.trim() ? t('Models listed: {0} of {1}', matches, total) : ''}
                                </div>
                            </>
                        )}
                        <select
                            id={id}
                            className="theia-select"
                            aria-describedby={provider && where !== 'local' ? `${id}-note` : undefined}
                            value={value}
                            disabled={this.busy.has(key)}
                            onChange={(e) => void this.pickShardModel(config, shard.name, e.currentTarget.value, list)}
                        >
                            <option value="">
                                {t(
                                    'Default ({0})',
                                    defaultWhere && defaultWhere !== 'local'
                                        ? `${config.llm.default} · ${this.destinationName(defaultWhere)}`
                                        : config.llm.default,
                                )}
                            </option>
                            {value && !config.llm.providers?.[value] && <option value={value}>{t('{0} (not configured)', value)}</option>}
                            {shown.map((group) => (
                                <optgroup
                                    key={group.id}
                                    label={
                                        group.detected
                                            ? t('{0}, not in AI Models yet', group.name)
                                            : `${group.name} · ${group.where === 'remote' ? (group.host ?? '') : this.destinationName(group.where)}`
                                    }
                                >
                                    {group.options.map((option) => (
                                        <option key={option.value} value={option.value}>
                                            {optionText(group, option)}
                                        </option>
                                    ))}
                                </optgroup>
                            ))}
                        </select>
                    </div>
                )}
            </div>
        );
    }

    /**
     * Saves the shard's model, adding its entry to AI Models when it has none. Anything that would send the
     * shard's questions off this machine is asked first, saying where they go.
     */
    protected async pickShardModel(config: BrokConfig, shard: string, value: string, list: ShardModelList): Promise<void> {
        const key = shardRoleKey(shard);
        const providers = config.llm.providers ?? {};
        const group = list.groups.find((g) => g.options.some((o) => o.value === value));
        const option = group?.options.find((o) => o.value === value);
        if (value && !option) {
            return;
        }
        // The picked model, or for Default the one the shard goes back to.
        const provider = option ? providers[option.pick.base] : providers[config.llm.default];
        const where = option?.where ?? (provider ? modelDestination(provider) : 'local');
        if (where !== 'local') {
            const model = (option ? option.pick.model : provider?.model) || t('its own default');
            let question: string;
            if (where === 'cli') {
                const cli = option?.addCli?.name ?? provider?.command ?? '';
                question = t(
                    'Use the agent CLI {0} for {1} (model: {2})? The questions of {1}, with the code brok retrieves for them, will go to {0} and its provider.',
                    cli,
                    shard,
                    model,
                );
            } else {
                const host = provider ? providerHost(provider) : '';
                question =
                    where === 'cloud'
                        ? t(
                              'Use {0} for {1}? It is a cloud model: the questions of {1}, with the code brok retrieves for them, will leave this machine through the server at {2}.',
                              model,
                              shard,
                              host,
                          )
                        : t(
                              'Use {0} for {1}? The questions of {1}, with the code brok retrieves for them, will go to {2}, which is not this machine.',
                              model,
                              shard,
                              host,
                          );
            }
            const adds = option && !option.pick.entry;
            if (adds) {
                question = `${question} ${t('brok adds the model to brok.yml and keeps {0} as the default model.', config.llm.default)}`;
            }
            if (!(await this.host.confirm(question, adds ? t('Add and Use') : t('Use this model')))) {
                return;
            }
        }
        if (option) {
            await this.change(key, () => this.host.rpc('setShardModel', shard, option.pick));
        } else {
            await this.unset(key);
        }
    }

    protected renderDiagnostics(): React.ReactNode {
        const state = this.host.state;
        if (state.kind !== 'ready') {
            return undefined;
        }
        // A hidden Diagnostics tab waits to be opened before it runs brok stats and doctor.
        if (!loadsDiagnostics(this.props.active)) {
            return undefined;
        }
        if (!this.stats && !this.statsError && !this.busy.has('stats')) {
            this.loadStats();
        }
        if (!this.checks && !this.checksError && !this.busy.has('doctor')) {
            this.loadChecks();
        }
        return (
            <>
                {this.renderActivity()}
                {this.renderHealth()}
                <section className="bk-settings-group">
                    <div className="bk-group-head">
                        <span className="bk-group-title">{t('Details')}</span>
                    </div>
                    <dl className="bk-props bk-props-wide">
                        <dt>brok</dt>
                        <dd className="bk-mono">
                            {state.info.version} · {state.info.path}
                        </dd>
                        <dt>{t('Backends')}</dt>
                        <dd>{(state.status.backends ?? []).join(', ') || '—'}</dd>
                        <dt>{t('Embeddings')}</dt>
                        <dd>
                            {state.status.embeddings?.enabled
                                ? `${state.status.embeddings.model} · ${state.status.embeddings.dimensions}d`
                                : t('Off')}
                        </dd>
                        {(state.status.index ?? []).map((p) => (
                            <React.Fragment key={`${p.tier}:${p.path}`}>
                                <dt>{p.tier === 'cold' ? t('Root') : p.path}</dt>
                                <dd>{t('{0} files · {1} chunks · {2}', p.files.toLocaleString(), p.chunks.toLocaleString(), p.backend)}</dd>
                            </React.Fragment>
                        ))}
                    </dl>
                </section>
                <div className="bk-buttons">
                    <button type="button" className="theia-button secondary" onClick={() => this.run('brokspace.showLogs')}>
                        {t('Show Logs')}
                    </button>
                    <button type="button" className="theia-button secondary" onClick={() => this.openConfigFile()}>
                        {t('Open brok.yml')}
                    </button>
                </div>
                {this.renderReport()}
            </>
        );
    }

    /** Local metrics (`brok stats`): latencies, failures and the latest errors. */
    protected renderActivity(): React.ReactNode {
        const stats = this.stats;
        const ms = (value?: number | null) => (value === undefined || value === null ? '—' : formatMs(value));
        const tile = (icon: string, label: string, value: string, detail: string, warn = false) => (
            <div className={`bk-tile bk-tile-static ${warn ? 'bk-tile-warn' : ''}`}>
                <span className={`bk-tile-icon ${codicon(icon)}`} aria-hidden="true" />
                <span className="bk-tile-label">{label}</span>
                <span className="bk-tile-value">{value}</span>
                <span className="bk-tile-detail" title={detail}>
                    {detail}
                </span>
            </div>
        );
        return (
            <section className="bk-settings-group">
                <div className="bk-group-head">
                    <span className="bk-group-title">{t('Activity')}</span>
                    <span className="bk-spacer" />
                    <div className="bk-choices" role="radiogroup" aria-label={t('Period')}>
                        {[1, 7, 30].map((days) => (
                            <button
                                type="button"
                                key={days}
                                role="radio"
                                aria-checked={this.statsDays === days}
                                className={`bk-choice ${this.statsDays === days ? 'bk-choice-on' : ''}`}
                                onClick={() => {
                                    this.statsDays = days;
                                    this.loadStats();
                                }}
                            >
                                {t('{0}d', days)}
                            </button>
                        ))}
                    </div>
                    {this.iconButton(this.busy.has('stats') ? 'loading codicon-modifier-spin' : 'refresh', t('Refresh'), () =>
                        this.loadStats(),
                    )}
                </div>
                {this.statsError && <div className="bk-error">{this.statsError}</div>}
                {!stats ? (
                    <div className="bk-muted">{t('Loading…')}</div>
                ) : stats.events === 0 ? (
                    <p className="bk-settings-note">
                        {t(
                            'Nothing recorded yet. Searches, answers and indexing show up here as you use Brokspace; metrics stay on this machine.',
                        )}
                    </p>
                ) : (
                    <>
                        <div className="bk-tiles bk-tiles-dense">
                            {tile(
                                'search',
                                t('Searches'),
                                stats.search.latency.count.toLocaleString(),
                                t('p50 {0} · p95 {1}', ms(stats.search.latency.p50_ms), ms(stats.search.latency.p95_ms)),
                            )}
                            {tile(
                                'comment-discussion',
                                t('Answers'),
                                stats.answers.latency.count.toLocaleString(),
                                t('p50 {0} · first words {1}', ms(stats.answers.latency.p50_ms), ms(stats.answers.first_token.p50_ms)),
                                stats.answers.failed > 0,
                            )}
                            {tile(
                                'database',
                                t('Indexing'),
                                stats.index.latency.count.toLocaleString(),
                                t('{0} files · p50 {1}', stats.index.files_indexed.toLocaleString(), ms(stats.index.latency.p50_ms)),
                            )}
                            {tile(
                                'error',
                                t('Errors'),
                                stats.errors.count.toLocaleString(),
                                stats.answers.failed > 0
                                    ? t('{0} answers failed', stats.answers.failed)
                                    : t('{0} searches found nothing', stats.search.empty),
                                stats.errors.count > 0,
                            )}
                        </div>
                        {stats.errors.recent.length > 0 && (
                            <ul className="bk-errors">
                                {stats.errors.recent.map((error) => (
                                    <li key={`${error.at}:${error.command}`} className="bk-error-row">
                                        <span className={`bk-error-icon ${codicon('error')}`} aria-hidden="true" />
                                        <span className="bk-error-text">
                                            <span className="bk-mono">brok {error.command}</span> ·{' '}
                                            <span className="bk-muted-inline">{error.at.slice(0, 16).replace('T', ' ')}</span>
                                            <span className="bk-error-message" title={error.message}>
                                                {error.message}
                                            </span>
                                        </span>
                                        <button
                                            type="button"
                                            className="bk-link-button"
                                            onClick={() =>
                                                this.prepareReport({
                                                    title: `brok ${error.command}: ${error.message.slice(0, 80)}`,
                                                    whatHappened: error.message,
                                                })
                                            }
                                        >
                                            {t('Report')}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </>
                )}
            </section>
        );
    }

    /** `brok doctor`: what works, what does not and the fix. */
    protected renderHealth(): React.ReactNode {
        const checks = this.checks;
        const icon = (status: DoctorCheck['status']) => (status === 'ok' ? 'pass' : status === 'warn' ? 'warning' : 'error');
        const failing = checks?.filter((check) => check.status !== 'ok') ?? [];
        return (
            <section className="bk-settings-group">
                <div className="bk-group-head">
                    <span className="bk-group-title">{t('Health')}</span>
                    {checks && (
                        <span className={`bk-badge ${failing.some((c) => c.status === 'fail') ? 'bk-badge-accent' : ''}`}>
                            {failing.length ? t('{0} to look at', failing.length) : t('all good')}
                        </span>
                    )}
                    <span className="bk-spacer" />
                    <button
                        type="button"
                        className="theia-button secondary bk-compact"
                        disabled={this.busy.has('doctor')}
                        onClick={() => this.loadChecks()}
                    >
                        {this.busy.has('doctor') ? t('Checking…') : t('Check again')}
                    </button>
                </div>
                {this.checksError && <div className="bk-error">{this.checksError}</div>}
                {!checks ? (
                    <div className="bk-muted">{t('Checking…')}</div>
                ) : (
                    <ul className="bk-checks">
                        {[...failing, ...checks.filter((check) => check.status === 'ok')].map((check) => (
                            <li key={`${check.name}:${check.status}:${check.detail}`} className={`bk-check-row bk-check-${check.status}`}>
                                <span
                                    className={`bk-check-icon ${codicon(icon(check.status))}`}
                                    role="img"
                                    aria-label={checkLabel(check.status)}
                                />
                                <span className="bk-check-name">{check.name}</span>
                                <span className="bk-check-detail">
                                    <span title={check.detail}>{check.detail}</span>
                                    {check.fix && (
                                        <code className="bk-check-fix" title={check.fix}>
                                            {check.fix}
                                        </code>
                                    )}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        );
    }

    /** The bug report form: what happened, then the prefilled issue with the diagnostics. */
    protected renderReport(): React.ReactNode {
        const draft = this.bug;
        const set = (patch: Partial<BugInput>) => {
            this.bug = { ...draft, ...patch };
            this.prepared = undefined;
            this.update();
        };
        const busy = this.busy.has('bug');
        const repos: [BugRepo, string][] = [
            ['brok', t('brok: setup, index, search, memory, links')],
            ['brok-agent', t('Answers, reviews, commit messages, Quick Skills')],
            ['vscode', t('Brokspace for VS Code')],
        ];
        return (
            <section id="bk-report" className="bk-report" aria-labelledby="bk-report-heading">
                <h2 id="bk-report-heading" className="bk-settings-subhead">
                    <span className={codicon('bug')} aria-hidden="true" /> {t('Report a bug')}
                </h2>
                <p className="bk-settings-note">
                    {t(
                        'Tell us what went wrong: the report comes with the diagnostics we need, secrets masked, and opens as a GitHub issue you review before sending.',
                    )}
                </p>
                <form
                    className="bk-settings-group bk-draft"
                    onSubmit={(e) => {
                        e.preventDefault();
                        this.prepareReport();
                    }}
                >
                    <label className="bk-field">
                        <span>{t('About')}</span>
                        <select
                            className="theia-select"
                            value={draft.repo}
                            onChange={(e) => set({ repo: e.currentTarget.value as BugRepo })}
                        >
                            {repos.map(([id, label]) => (
                                <option key={id} value={id}>
                                    {label}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="bk-field">
                        <span>{t('What went wrong, in one line')}</span>
                        <input
                            data-reveal="report-title"
                            className="theia-input"
                            value={draft.title}
                            placeholder={t('Review hangs on large diffs')}
                            onChange={(e) => set({ title: e.currentTarget.value })}
                        />
                    </label>
                    <label className="bk-field">
                        <span>{t('What happened')}</span>
                        <textarea
                            className="theia-input"
                            rows={3}
                            value={draft.whatHappened ?? ''}
                            onChange={(e) => set({ whatHappened: e.currentTarget.value })}
                        />
                    </label>
                    <label className="bk-field">
                        <span>{t('What you expected')}</span>
                        <textarea
                            className="theia-input"
                            rows={2}
                            value={draft.expected ?? ''}
                            onChange={(e) => set({ expected: e.currentTarget.value })}
                        />
                    </label>
                    <label className="bk-field">
                        <span>{t('Steps to reproduce (optional)')}</span>
                        <textarea
                            className="theia-input bk-mono"
                            rows={2}
                            value={draft.steps ?? ''}
                            onChange={(e) => set({ steps: e.currentTarget.value })}
                        />
                    </label>
                    <p className="bk-settings-note">
                        {t(
                            'The report adds versions, your OS, brok doctor, recent metrics, the end of the log and brok.yml. Secrets are masked and your home folder shows as ~. Nothing is sent until you submit the issue on GitHub.',
                        )}
                    </p>
                    <div className="bk-buttons">
                        <button type="submit" className="theia-button main" disabled={busy || !draft.title.trim()}>
                            {busy ? t('Preparing the report…') : t('Prepare the report')}
                        </button>
                    </div>
                </form>
                {this.prepared && (
                    <section className="bk-settings-group">
                        <div className="bk-group-head">
                            <span className={codicon('pass')} aria-hidden="true" />
                            <span className="bk-group-title">{t('Report ready')}</span>
                        </div>
                        <p className="bk-settings-note">
                            {t(
                                'Saved to {0}. Open the issue: the summary and the diagnostics are filled in. Attach the report file for the log and the configuration, then submit.',
                                this.prepared.file_shown ?? this.prepared.file,
                            )}
                        </p>
                        <div className="bk-buttons">
                            <button type="button" className="theia-button main" onClick={() => this.openIssue()}>
                                <span className={codicon('github')} aria-hidden="true" /> {t('Open the issue on GitHub')}
                            </button>
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() => this.prepared && this.host.openFile(this.prepared.file)}
                            >
                                {t('Open the report')}
                            </button>
                        </div>
                        <details className="bk-preview">
                            <summary>{t('Preview')}</summary>
                            <pre className="bk-mono">{this.prepared.report}</pre>
                        </details>
                    </section>
                )}
            </section>
        );
    }

    // ------------------------------------------------------------------ controls

    protected row(key: string, label: string, description: string, control: React.ReactNode, labelsControl = true): React.ReactNode {
        const feedback = this.feedback.get(key);
        return (
            <div className="bk-setting" key={key}>
                <div className="bk-setting-text">
                    {labelsControl ? (
                        <label className="bk-setting-label" htmlFor={`bk-${key}`}>
                            {label}
                        </label>
                    ) : (
                        // The control is text, not a field: a label would point at nothing.
                        <span className="bk-setting-label">{label}</span>
                    )}
                    {description && (
                        <div className="bk-setting-description" id={`bk-${key}-desc`}>
                            {description}
                        </div>
                    )}
                    {feedback && <div className={feedback.ok ? 'bk-saved' : 'bk-error'}>{feedback.text}</div>}
                </div>
                <div className="bk-setting-control">{control}</div>
            </div>
        );
    }

    protected toggle(key: string, value: boolean, label: string, description: string, disabled = false): React.ReactNode {
        return this.row(
            key,
            label,
            description,
            <input
                id={`bk-${key}`}
                type="checkbox"
                role="switch"
                aria-checked={value}
                className="bk-switch"
                checked={value}
                disabled={disabled || this.busy.has(key)}
                onChange={(e) => this.save(key, e.currentTarget.checked)}
            />,
        );
    }

    protected number(
        key: string,
        value: number,
        label: string,
        description: string,
        min: number,
        max: number,
        step: number,
    ): React.ReactNode {
        const commit = (input: HTMLInputElement) => {
            const next = Number(input.value);
            if (input.value !== '' && Number.isFinite(next) && next !== value) {
                this.save(key, Math.min(max, Math.max(min, next)));
            }
        };
        return this.row(
            key,
            label,
            description,
            <input
                id={`bk-${key}`}
                key={`${key}:${value}`}
                type="number"
                className="theia-input bk-number"
                defaultValue={value}
                min={min}
                max={max}
                step={step}
                onBlur={(e) => commit(e.currentTarget)}
                onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget)}
            />,
        );
    }

    protected text(key: string, value: string, label: string, description: string, placeholder = '', optional = false): React.ReactNode {
        const commit = (input: HTMLInputElement) => {
            const next = input.value.trim();
            if (next === value) {
                return;
            }
            if (!next && optional) {
                this.unset(key);
            } else if (next) {
                this.save(key, next);
            }
        };
        return this.row(
            key,
            label,
            description,
            <input
                id={`bk-${key}`}
                key={`${key}:${value}`}
                className="theia-input bk-text"
                defaultValue={value}
                placeholder={placeholder}
                spellCheck={false}
                onBlur={(e) => commit(e.currentTarget)}
                onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget)}
            />,
        );
    }

    protected list(key: string, values: string[], label: string, description: string): React.ReactNode {
        const commit = (area: HTMLTextAreaElement) => {
            const next = area.value
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean);
            if (next.join('\n') !== values.join('\n')) {
                this.save(key, next);
            }
        };
        return this.row(
            key,
            label,
            description,
            <textarea
                id={`bk-${key}`}
                key={`${key}:${values.join('|')}`}
                className="theia-input bk-textarea bk-mono"
                rows={Math.min(10, values.length + 1)}
                defaultValue={values.join('\n')}
                spellCheck={false}
                onBlur={(e) => commit(e.currentTarget)}
            />,
        );
    }

    protected select(
        key: string,
        value: string,
        options: [string, string][],
        label: string,
        description: string,
        onChange: (value: string) => void = (next) => void this.save(key, next),
    ): React.ReactNode {
        return this.row(
            key,
            label,
            description,
            <select
                id={`bk-${key}`}
                className="theia-select"
                value={value}
                disabled={this.busy.has(key)}
                onChange={(e) => onChange(e.currentTarget.value)}
            >
                {options.map(([id, text]) => (
                    <option key={id} value={id}>
                        {text}
                    </option>
                ))}
            </select>,
        );
    }

    /**
     * `llm.fallback`: a picker for none or one, which every brok reads, and the
     * names in order for a list written in brok.yml (brok#454), so that saving
     * never replaces a list with one of its names.
     */
    protected renderFallback(config: BrokConfig, choices: string[]): React.ReactNode {
        const key = 'llm.fallback';
        const names = fallbackList(config);
        const write = (next: string[]) => {
            const value = fallbackValue(next);
            void (value === undefined ? this.unset(key) : this.save(key, value));
        };
        if (names.length < 2) {
            const [only] = names;
            return this.select(
                key,
                only ?? '',
                withCurrent(
                    [['', t('None')], ...choices.map((n): [string, string] => [n, n])],
                    only,
                    t('{0} (not allowed here)', only ?? ''),
                ),
                t('Fallback'),
                t(
                    'Answers when the default is out of quota or rate limited, and with a newer brok-agent also when it cannot be reached or does not respond in time. Only models on this machine are listed.',
                ),
                (value) => write(value ? [value] : []),
            );
        }
        const busy = this.busy.has(key);
        const more = choices.filter((name) => !names.includes(name));
        return (
            <div className="bk-setting">
                <div className="bk-setting-text">
                    <span className="bk-setting-label" id={`bk-${key}-label`}>
                        {t('Fallback')}
                    </span>
                    <div className="bk-setting-description">
                        {t(
                            'Asked in this order when the model before is out of quota or rate limited, cannot be reached or does not respond in time. An older brok-agent uses only the first.',
                        )}
                    </div>
                    {this.feedbackLine(key)}
                </div>
                <div className="bk-setting-control bk-model-picker">
                    <ol className="bk-fallbacks" aria-labelledby={`bk-${key}-label`}>
                        {names.map((name, index) => (
                            <li key={name} data-fallback={name}>
                                <span className="bk-wrap">{choices.includes(name) ? name : t('{0} (not allowed here)', name)}</span>
                                <button
                                    type="button"
                                    id={`bk-${key}-up-${name}`}
                                    className={`bk-icon-button ${codicon('arrow-up')}`}
                                    title={t('Ask {0} earlier', name)}
                                    aria-label={t('Ask {0} earlier', name)}
                                    disabled={busy || index === 0}
                                    onClick={() => write(movedUp(names, index))}
                                />
                                <button
                                    type="button"
                                    className={`bk-icon-button ${codicon('close')}`}
                                    title={t('Remove {0} from the fallback', name)}
                                    aria-label={t('Remove {0} from the fallback', name)}
                                    disabled={busy}
                                    onClick={() => write(names.filter((other) => other !== name))}
                                />
                            </li>
                        ))}
                    </ol>
                    {more.length > 0 && (
                        <label className="bk-sr-only" htmlFor={`bk-${key}-add`}>
                            {t('Add a fallback')}
                        </label>
                    )}
                    {more.length > 0 && (
                        <select
                            id={`bk-${key}-add`}
                            className="theia-select"
                            value=""
                            disabled={busy}
                            onChange={(e) => e.currentTarget.value && write([...names, e.currentTarget.value])}
                        >
                            <option value="">{t('Add a fallback')}</option>
                            {more.map((name) => (
                                <option key={name} value={name}>
                                    {name}
                                </option>
                            ))}
                        </select>
                    )}
                </div>
            </div>
        );
    }

    protected feedbackLine(key: string): React.ReactNode {
        const feedback = this.feedback.get(key);
        return feedback && <div className={feedback.ok ? 'bk-saved' : 'bk-error'}>{feedback.text}</div>;
    }

    protected iconButton(icon: string, title: string, onClick: () => void): React.ReactNode {
        return (
            <button
                type="button"
                className={`bk-icon-button ${codicon(icon)}`}
                title={title}
                aria-label={title}
                onClick={(e) => {
                    e.stopPropagation();
                    onClick();
                }}
            />
        );
    }

    protected loadingConfig(): React.ReactNode {
        return <div className="bk-muted">{this.configError ? '' : t('Loading…')}</div>;
    }

    // ------------------------------------------------------------------ actions

    protected run(command: string, ...args: unknown[]): void {
        this.host.command(command, ...args);
    }

    protected async save(key: string, value: unknown): Promise<void> {
        await this.change(key, () => this.host.rpc('setConfig', key, value));
    }

    protected async unset(key: string): Promise<void> {
        await this.change(key, () => this.host.rpc('unsetConfig', key));
    }

    protected async change(key: string, apply: (root: string) => Promise<unknown>): Promise<void> {
        const root = this.host.root;
        if (!root) {
            return;
        }
        // Saving disables or replaces the control, which drops the keyboard focus.
        const focused = document.activeElement?.id;
        this.busy.add(key);
        this.update();
        try {
            await apply(root);
            this.feedback.set(key, { ok: true, text: t('Saved') });
            this.needsRestart = true;
            setTimeout(() => {
                if (this.feedback.get(key)?.ok) {
                    this.feedback.delete(key);
                    this.update();
                }
            }, 2500);
        } catch (error) {
            this.feedback.set(key, { ok: false, text: message(error) });
        } finally {
            this.busy.delete(key);
            await this.loadConfig();
            if (key.startsWith('llm.')) {
                // A model, its address or the default changed: an earlier check and model list no longer describe it.
                this.models.checks = undefined;
                void this.refreshCatalogs();
            }
            void this.host.rpc('refresh');
            if (focused) {
                this.focusIfLost(focused);
            }
        }
    }

    /** Focuses the element, unless the user has moved to another one meanwhile. */
    protected focusIfLost(id: string): void {
        requestAnimationFrame(() => {
            if (!document.activeElement || document.activeElement === document.body) {
                document.getElementById(id)?.focus();
            }
        });
    }

    protected async restart(): Promise<void> {
        this.needsRestart = false;
        this.update();
        await this.host.command('brokspace.restart');
    }

    protected async saveDraft(): Promise<void> {
        const draft = this.draft;
        this.busy.add('memory');
        this.update();
        try {
            await this.host.rpc('saveMemory', {
                title: draft.title,
                body: draft.body,
                kind: draft.kind,
                scope: draft.scope,
                tags: draft.tags
                    .split(',')
                    .map((tag) => tag.trim())
                    .filter(Boolean),
            });
            this.draft = emptyDraft();
            this.showDraft = false;
        } catch (error) {
            this.host.notify('error', message(error));
        } finally {
            this.busy.delete('memory');
            this.update();
        }
    }

    protected async forget(memory: Memory): Promise<void> {
        const forget = t('Forget');
        const answer = await this.host.confirm(t('Forget "{0}"?', memory.title), forget);
        if (answer) {
            await this.host.rpc('forgetMemory', memory).catch((error) => this.host.notify('error', message(error)));
        }
    }

    protected async chooseFolder(): Promise<void> {
        const target = await this.host.rpc<string | undefined>('chooseFolder');
        if (target) {
            this.linkDraft = retarget(this.linkDraft, target);
            this.update();
        }
    }

    protected async addLink(): Promise<void> {
        const root = this.host.root;
        const { open: _open, named: _named, ...link } = this.linkDraft;
        if (!root) {
            return;
        }
        this.busy.add('link');
        this.update();
        try {
            // Not added when the user declines in an isolated workspace: the form stays.
            if (await this.host.rpc<boolean>('addLink', { ...link, name: link.name.trim(), target: link.target.trim() })) {
                this.linkDraft = emptyLink();
                this.host.notify('info', t('Linked {0}. Questions and searches now include it.', link.name));
            }
        } catch (error) {
            this.host.notify('error', message(error));
        } finally {
            this.busy.delete('link');
            await this.host.rpc('refresh');
            this.update();
        }
    }

    protected async removeLink(link: LinkStatus): Promise<void> {
        const root = this.host.root;
        const unlink = t('Unlink');
        const answer = await this.host.confirm(
            t('Unlink {0}? Its folder is not touched; the copy and index Brokspace keeps for it are deleted.', link.name),
            unlink,
        );
        if (root && answer) {
            await this.host.rpc('removeLink', link.name).catch((error) => this.host.notify('error', message(error)));
            await this.host.rpc('refresh');
        }
    }

    protected async syncLinks(name?: string): Promise<void> {
        const root = this.host.root;
        if (!root) {
            return;
        }
        const key = name ? `sync:${name}` : 'sync';
        this.busy.add(key);
        this.update();
        try {
            const results = await this.host.rpc<{ name: string; error?: string }[]>('syncLinks', name ? [name] : []);
            const failed = results.filter((result) => result.error);
            if (failed.length) {
                this.host.notify('error', failed.map((result) => `${result.name}: ${result.error}`).join('\n'));
            } else {
                this.host.notify('info', t('Linked workspaces are up to date.'));
            }
        } catch (error) {
            this.host.notify('error', message(error));
        } finally {
            this.busy.delete(key);
            await this.host.rpc('refresh');
            this.update();
        }
    }

    /** Model lists and detected agent CLIs: asked once per visit of the section. */
    protected async loadModels(): Promise<void> {
        this.models.loading = true;
        void this.detectClis();
        await this.refreshCatalogs();
        this.models.loading = false;
        this.models.loaded = true;
        this.update();
    }

    /** What each configured model reports as its models; asked again after any change to a model. */
    protected async refreshCatalogs(): Promise<void> {
        try {
            this.models.catalogs = await this.host.rpc<LlmCatalog[]>('llmModels');
        } catch {
            // The fields keep working as plain text.
            this.models.catalogs = [];
        }
        this.update();
    }

    /**
     * Agent CLIs on PATH, then the ones at the path of each configured provider (a CLI that is not on PATH
     * would have no version or login state otherwise). With `path`, only the one at that path.
     */
    protected async detectClis(path?: string): Promise<void> {
        this.models.detectError = undefined;
        if (!path) {
            this.models.detected = undefined;
        }
        this.update();
        try {
            if (path) {
                const found = await this.host.rpc<DetectedCli[]>('detectClis', path);
                this.addElsewhere(path, found);
                if (!found.some((d) => insidePath(d.path, path))) {
                    this.feedback.set('cli', { ok: false, text: t('{0} is not an agent CLI brok knows.', path) });
                }
            } else {
                this.models.detected = await this.host.rpc<DetectedCli[]>('detectClis');
                const pinned = new Set(
                    Object.values(this.config?.llm.providers ?? {})
                        .map((p) => (providerKind(p) === 'cli' ? p.path : undefined))
                        .filter((p): p is string => !!p),
                );
                for (const where of pinned) {
                    this.addElsewhere(where, await this.host.rpc<DetectedCli[]>('detectClis', where));
                }
            }
        } catch (error) {
            if (!path) {
                this.models.detected = undefined;
            }
            this.models.detectError = detectFailure(error);
        }
        this.update();
    }

    /** Remembers the CLIs found at `path` (the detection also lists the ones on PATH: those are not repeated). */
    protected addElsewhere(path: string, found: DetectedCli[]): void {
        const here = found.filter((d) => insidePath(d.path, path));
        this.models.elsewhere = [...this.models.elsewhere.filter((d) => !here.some((h) => h.path === d.path)), ...here];
    }

    protected async findCli(): Promise<void> {
        const path = await this.host.rpc<string | undefined>('chooseCli');
        if (path) {
            this.feedback.delete('cli');
            this.models.chosen.add(path);
            await this.detectClis(path);
        }
    }

    protected async addCli(cli: DetectedCli, makeDefault: boolean): Promise<void> {
        const key = `cli:${cli.id}`;
        this.busy.add(key);
        this.update();
        // A CLI found on PATH is left to PATH, so an upgrade or a new Node version does not break it; one the user picked is pinned.
        const pinned = [...this.models.chosen].some((p) => insidePath(cli.path, p));
        try {
            await this.host.rpc('addCli', cli.id, pinned ? cli.path : undefined, makeDefault, this.models.pick.get(cli.id) ?? '');
            this.feedback.set('cli', { ok: true, text: t('Added {0}.', cli.name) });
            this.needsRestart = true;
        } catch (error) {
            this.feedback.set('cli', { ok: false, text: message(error) });
        } finally {
            this.busy.delete(key);
            this.models.checks = undefined;
            this.models.loaded = false;
            await this.loadConfig();
            void this.host.rpc('refresh');
        }
    }

    /** Check Connection: every configured model at once, each with its own status. */
    protected async checkConnections(): Promise<void> {
        this.models.checking = true;
        this.models.checks = undefined;
        this.models.checkError = undefined;
        this.update();
        try {
            this.models.checks = checksById(await this.host.rpc<LlmCheck[]>('llmCheck'));
        } catch (error) {
            this.models.checkError = message(error);
        }
        this.models.checking = false;
        this.update();
    }

    protected async addProvider(): Promise<void> {
        await this.host.command('brokspace.addProvider');
        await this.loadConfig();
        // A new model has no list yet, and an old result may not be about what is configured now.
        this.models.checks = undefined;
        await this.refreshCatalogs();
    }

    protected async loadStats(): Promise<void> {
        const root = this.host.root;
        if (!root) {
            return;
        }
        this.busy.add('stats');
        this.update();
        try {
            this.stats = await this.host.rpc<StatsSummary>('stats', this.statsDays);
            this.statsError = undefined;
        } catch (error) {
            this.statsError = message(error);
        } finally {
            this.busy.delete('stats');
            this.update();
        }
    }

    protected async loadChecks(): Promise<void> {
        this.busy.add('doctor');
        this.update();
        try {
            this.checks = await this.host.rpc<DoctorCheck[]>('doctor');
            this.checksError = undefined;
        } catch (error) {
            this.checksError = message(error);
        } finally {
            this.busy.delete('doctor');
            this.update();
        }
    }

    /** Builds the report (`brok bug --json`), with `bug` filled into the form first. */
    async prepareReport(bug?: Partial<BugInput>): Promise<void> {
        if (bug) {
            this.showSection('diagnostics', { bug });
        }
        if (!this.bug.title.trim()) {
            this.update();
            return;
        }
        this.busy.add('bug');
        this.update();
        try {
            this.prepared = await this.host.rpc<BugReport>('bugReport', this.bug);
        } catch (error) {
            this.host.notify('error', t('The report could not be prepared: {0}', message(error)));
        } finally {
            this.busy.delete('bug');
            this.update();
        }
    }

    protected openIssue(): void {
        if (this.prepared) {
            this.host.openExternal(this.prepared.url);
        }
    }

    protected openConfigFile(): void {
        const root = this.host.root;
        if (root) {
            this.host.openFile(`${root}/.brokspace/brok.yml`);
        }
    }
}

export function roleLabel(role: LlmRole): string {
    switch (role) {
        case 'primary':
            return t('Primary');
        case 'planner':
            return t('Planner');
        case 'reviewer':
            return t('Reviewer');
        case 'synthesizer':
            return t('Synthesizer');
    }
}

export function sectionTitle(section: SettingsSection): string {
    switch (section) {
        case 'overview':
            return t('Overview');
        case 'model':
            return t('AI Models');
        case 'search':
            return t('Search and index');
        case 'memory':
            return t('Memory');
        case 'links':
            return t('Linked workspaces');
        case 'agents':
            return t('Coding agents');
        case 'brokagents':
            return t('Brok Agents');
        case 'diagnostics':
            return t('Diagnostics');
        case 'report':
            return t('Report a bug');
    }
}

function sectionDescription(section: SettingsSection): string {
    switch (section) {
        case 'overview':
            return t('This workspace at a glance.');
        case 'model':
            return t('The model that writes the answers. Without one, Brokspace answers from the local index.');
        case 'search':
            return t('What gets indexed and how results are ranked.');
        case 'memory':
            return t(
                'What Brokspace remembers between sessions: private to you, shared with your team through git, or global to all your workspaces.',
            );
        case 'links':
            return t(
                'Other workspaces this one depends on, on this machine or as git repositories. Their code and memories are searched with yours.',
            );
        case 'agents':
            return t('Brokspace in the coding agents you already use.');
        case 'brokagents':
            return t('The agents Brokspace runs for you in the background: how many work at once, and when you hear about them.');
        case 'diagnostics':
            return t('How Brokspace performs on this machine, what failed lately and what to fix. Metrics stay local.');
        case 'report':
            return t(
                'Tell us what went wrong: the report comes with the diagnostics we need, secrets masked, and opens as a GitHub issue you review before sending.',
            );
    }
}

/** What the icon of a health check says. */
function checkLabel(status: DoctorCheck['status']): string {
    switch (status) {
        case 'ok':
            return t('OK');
        case 'warn':
            return t('Warning');
        default:
            return t('Failed');
    }
}

export function kindLabel(kind: Memory['kind']): string {
    switch (kind) {
        case 'note':
            return t('Note');
        case 'decision':
            return t('Decision');
        case 'fact':
            return t('Fact');
        case 'session':
            return t('Session');
        case 'handoff':
            return t('Handoff');
        case 'link':
            return t('Link');
    }
}

export function scopeLabel(scope: MemoryScope): string {
    switch (scope) {
        case 'private':
            return t('Private');
        case 'shared':
            return t('Shared');
        case 'global':
            return t('Global');
        default:
            // A note of an Obsidian vault.
            return knowledgeScope(scope);
    }
}

export function scopeDescription(scope: MemoryScope): string {
    switch (scope) {
        case 'private':
            return t('Private: only me, this workspace');
        case 'shared':
            return t('Shared: my team, through git');
        case 'global':
            return t('Global: me, every workspace');
    }
}

function emptyDraft(): { title: string; body: string; kind: MemoryKind; scope: MemoryScope; tags: string } {
    return { title: '', body: '', kind: 'note', scope: 'private', tags: '' };
}

/** The Link a Workspace form. `named` is set once the user types a name, so it stops following the target. */
type LinkDraft = LinkInput & { open: boolean; named: boolean };

function emptyLink(): LinkDraft {
    return { name: '', target: '', branch: '', description: '', memory: true, open: false, named: false };
}

function freshModels(): SettingsApp['models'] {
    return {
        loaded: false,
        loading: false,
        checking: false,
        filter: '',
        elsewhere: [],
        chosen: new Set(),
        custom: new Set(),
        pick: new Map(),
    };
}

/** The value of the model field's "Custom…" option: not a model name. */
const CUSTOM_MODEL = '__custom__';

/** `path` is the executable `dir`, or a file inside it (brok accepts a folder for `--path`). */
function insidePath(path: string, dir: string): boolean {
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
    return norm(path) === norm(dir) || norm(path).startsWith(`${norm(dir)}/`);
}

/** Options for a select, plus the configured value when it is not among them, so the page never shows another one. */
function withCurrent(options: [string, string][], value: string | undefined, label: string): [string, string][] {
    return value && !options.some(([id]) => id === value) ? [...options, [value, label]] : options;
}

/** An older brok has no `brok setup llm --detect`: say so instead of clap's usage text. */
function detectFailure(error: unknown): string {
    const text = message(error);
    return /unexpected argument|unrecognized subcommand|unknown option/.test(text)
        ? t('Detecting agent CLIs needs a newer brok, with `brok setup llm --detect`.')
        : text;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function agentStateText(state: AgentState): string {
    switch (state) {
        case 'connected':
            return t('Connected');
        case 'not-connected':
            return t('Not connected');
        case 'user-settings':
            return t('In user settings');
        case 'not-detected':
            return t('Not detected');
    }
}

/** The agent names brok uses; a custom agent keeps its id. */
function agentLabel(id: string): string {
    switch (id) {
        case 'claude':
            return 'Claude Code';
        case 'agents':
            return t('Other agents (.agents)');
        case 'cursor':
            return 'Cursor';
        case 'vscode':
            return 'VS Code / Copilot';
        case 'codex':
            return 'Codex';
        default:
            return id;
    }
}

function serverStatusText(status: string): string {
    switch (status) {
        case 'available':
            return t('Available');
        case 'missing':
            return t('Command not found');
        case 'unchecked':
            return t('Remote, not checked');
        case 'unparsed':
            return t('Could not read the file');
        default:
            return status;
    }
}

/** An older brok rejects `setup agents --status` and `mcp status`: say so instead of clap's usage text. */
function agentsFailure(error: unknown): string {
    const text = message(error);
    return /unexpected argument|unrecognized subcommand/.test(text)
        ? t('This needs a newer brok, with `brok setup agents --status`.')
        : text;
}
