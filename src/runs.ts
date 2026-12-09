// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { isAtLeast } from './core/brok';
import {
    type BusEvent,
    commandLineLimit,
    concurrencyOf,
    controlPayload,
    DEFAULT_CONCURRENCY,
    isActive,
    MIN_AGENT_VERSION,
    parseBusLine,
    type RunAction,
    type RunRecord,
    RunTable,
    startPayload,
    startProblem,
    stepText,
} from './core/runs';
import type { BrokspaceModel } from './model';
import { showErrorMessage, showInformationMessage } from './notify';

const t = vscode.l10n.t;
/** The first wait before looking for the bus again after it ended, and the longest. */
const RETRY_MS = [1500, 3000, 6000, 12000];
/** A run is announced within this long of being started, or brok-agent did not take it. */
const CLAIM_MS = 6000;
/** `brok bus tail` prints nothing while it waits: alive for this long counts as connected. */
const CONNECT_MS = 700;

/** What the New agent form asks for: the Quick Skills by name, in order. */
export interface AgentStart {
    name: string;
    prompt: string;
    skills: string[];
    provider?: string;
}

export type StepNotifications = 'off' | 'failures' | 'all';

/**
 * The runs of Brok Agents: follows the bus through `brok bus tail`, starts and
 * controls named runs through `brok bus emit`. brok is still the only way to
 * brok-agent: nothing here opens the bus or `.brokspace/` itself.
 */
export class AgentRuns implements vscode.Disposable {
    readonly table = new RunTable();
    protected readonly emitter = new vscode.EventEmitter<void>();
    readonly onDidChange = this.emitter.event;
    protected readonly disposables: vscode.Disposable[] = [this.emitter];

    protected watcher: { stop(): void } | undefined;
    protected watchedRoot: string | undefined;
    protected retryTimer: NodeJS.Timeout | undefined;
    protected connectTimer: NodeJS.Timeout | undefined;
    protected flushTimer: NodeJS.Timeout | undefined;
    protected attempts = 0;
    protected _connected = false;
    /** `agents.max_concurrent` as brok.yml says now. */
    protected _limit = DEFAULT_CONCURRENCY;
    /** What brok-agent enforces: brok.yml as it was when it started, because it reads the setting only then. */
    protected _applied: number | undefined;
    /** Runs already announced to the user, so that one failure is one message. */
    protected readonly notified = new Set<string>();

    constructor(protected readonly model: BrokspaceModel) {
        this.disposables.push(
            model.onDidChange(() => {
                this.follow();
                void this.loadLimit();
            }),
        );
        this.follow();
        void this.loadLimit();
    }

    dispose(): void {
        this.stopWatching();
        clearTimeout(this.flushTimer);
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
    }

    /**
     * How many named runs work at once; more wait in the queue. A change in Settings
     * counts once brok-agent has restarted, so the page never shows a limit it does not keep.
     */
    get limit(): number {
        return this._applied ?? this._limit;
    }

    protected async loadLimit(): Promise<number | undefined> {
        const root = this.model.ready ? this.model.root : undefined;
        if (!root) {
            return undefined;
        }
        try {
            const limit = concurrencyOf(await this.model.brok.config(root));
            if (limit !== this._limit) {
                this._limit = limit;
                this.changed();
            }
            return limit;
        } catch {
            // The default stays: the page says what it knows.
            return undefined;
        }
    }

    get connected(): boolean {
        return this._connected;
    }

    runs(): RunRecord[] {
        return this.table.all();
    }

    /** Why a run cannot be started now; `undefined` when it can. */
    unavailable(): string | undefined {
        const ready = this.model.ready;
        if (!ready) {
            return t('Set up Brokspace in this folder first.');
        }
        switch (ready.status.readiness?.agent.state) {
            case undefined:
            case 'ready':
                break;
            case 'stopped':
                return t('Brokspace is not running. Start it to run agents.');
            case 'starting':
                return t('Brokspace is starting. Try again in a moment.');
            case 'disabled':
                return t('brok-agent is turned off for this workspace.');
            case 'not_installed':
            case 'missing_program':
                return t('brok-agent is not installed. Run "brok init" to install it.');
            case 'incompatible':
                return t('This brok-agent is too old to run agents. Upgrade it with "brok upgrade".');
            default:
                return t('brok-agent is not connected. Restart Brokspace.');
        }
        if (ready.status.daemon?.running === false) {
            return t('Brokspace is not running. Start it to run agents.');
        }
        // Named runs came with brok-agent 0.10.0: an older one never answers `agent:run`.
        const agent = ready.status.shards?.find((shard) => shard.name === 'brok-agent');
        return agent && !isAtLeast(agent.version, MIN_AGENT_VERSION)
            ? t('This brok-agent is too old to run agents. Upgrade it with "brok upgrade".')
            : undefined;
    }

    /** Whether what is missing is only that brok is stopped, which the page can offer to start. */
    stopped(): boolean {
        const ready = this.model.ready;
        return !!ready && (ready.status.daemon?.running === false || ready.status.readiness?.agent.state === 'stopped');
    }

    /** Starts a named run and resolves once the agent announced it. */
    async start(request: AgentStart): Promise<string> {
        const skillNames = request.skills;
        const root = this.model.root;
        const why = this.unavailable();
        if (!root || why) {
            throw new Error(why ?? t('Open a folder first.'));
        }
        const problem = startProblem({
            name: request.name,
            prompt: request.prompt,
            skills: skillNames.map((name) => ({ name, instructions: '' })),
        });
        if (problem) {
            throw new Error(problemText(problem));
        }
        const brok = this.model.brok;
        const skills = await Promise.all(
            skillNames.map(async (name) => ({ name, instructions: await brok.skillInstructions(root, name) })),
        );
        const body = startPayload({ name: request.name, prompt: request.prompt, provider: request.provider, skills });
        if (body.length > commandLineLimit(process.platform)) {
            throw new Error(t('This agent is too long to start: use fewer or shorter Quick Skills, or a shorter question.'));
        }
        const name = request.name.trim();
        this.table.expect(name, skillNames.length ? skillNames : undefined, request.provider || undefined, Date.now());
        try {
            await brok.emit(root, 'agent:run', body);
        } catch (error) {
            this.table.unexpect(name);
            throw error;
        }
        const run = await this.claimed(name);
        if (!run) {
            this.table.unexpect(name);
            throw new Error(t('brok-agent did not take the run. It may not be running, or too many runs are waiting (the limit is 64).'));
        }
        return run.id;
    }

    protected async claimed(name: string): Promise<RunRecord | undefined> {
        const since = Date.now() - 2000;
        const deadline = Date.now() + CLAIM_MS;
        while (Date.now() < deadline) {
            const run = this.table
                .all()
                .find((candidate) => candidate.controllable && candidate.name === name && candidate.createdAt >= since);
            if (run) {
                return run;
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return undefined;
    }

    async control(action: RunAction, id: string): Promise<void> {
        const root = this.model.root;
        const run = this.table.get(id);
        if (!root || !run?.controllable) {
            throw new Error(t('Only an agent started in Brok Agents can be paused or stopped.'));
        }
        await this.model.brok.emit(root, 'agent:run', controlPayload(action, id));
    }

    clearEnded(): void {
        if (this.table.clearEnded()) {
            this.changed();
        }
    }

    // ------------------------------------------------------------------ the bus

    /** Watches the bus while brok is running in this workspace. */
    protected follow(): void {
        const ready = this.model.ready;
        const root = ready?.status.daemon?.running ? this.model.root : undefined;
        if (!root) {
            this.stopWatching();
            return;
        }
        if (this.watchedRoot !== root) {
            this.stopWatching();
        }
        if (!this.watcher && !this.retryTimer) {
            this.watch(root);
        }
    }

    protected watch(root: string): void {
        this.watchedRoot = root;
        const watcher = this.model.brok.watchRuns(
            root,
            (line) => this.take(line),
            () => {
                if (this.watcher !== watcher) {
                    return;
                }
                this.watcher = undefined;
                this.lost();
                const delay = RETRY_MS[Math.min(this.attempts++, RETRY_MS.length - 1)] ?? 12000;
                this.retryTimer = setTimeout(() => {
                    this.retryTimer = undefined;
                    this.follow();
                }, delay);
            },
        );
        this.watcher = watcher;
        this.connectTimer = setTimeout(() => {
            if (this.watcher === watcher && !this._connected) {
                this._connected = true;
                this.attempts = 0;
                this.changed();
                // brok is up, so brok-agent has read its settings: this is the limit it keeps.
                void this.loadLimit().then((limit) => {
                    if (this._connected && limit !== undefined && this.watcher === watcher) {
                        this._applied = limit;
                        this.changed();
                    }
                });
            }
        }, CONNECT_MS);
    }

    protected stopWatching(): void {
        clearTimeout(this.retryTimer);
        clearTimeout(this.connectTimer);
        this.retryTimer = undefined;
        const watcher = this.watcher;
        this.watcher = undefined;
        watcher?.stop();
        this.watchedRoot = undefined;
        this.lost();
    }

    /** The bus is gone: what ran in the agent ended with it. */
    protected lost(): void {
        const was = this._connected;
        this._connected = false;
        this._applied = undefined;
        if (this.table.connectionLost(Date.now()) || was) {
            this.changed();
        }
    }

    protected take(line: string): void {
        const event = parseBusLine(line);
        if (!event) {
            return;
        }
        const before = this.table.get(runIdOf(event));
        const wasState = before?.state;
        if (this.table.apply(event)) {
            this.notify(event, wasState);
            this.changed();
        }
    }

    protected changed(): void {
        // A burst of chunks is one redraw.
        if (this.flushTimer) {
            return;
        }
        this.flushTimer = setTimeout(() => {
            this.flushTimer = undefined;
            void vscode.commands.executeCommand(
                'setContext',
                'brokspace.activeRuns',
                this.table.all().filter((run) => isActive(run.state)).length,
            );
            this.emitter.fire();
        }, 80);
    }

    // ------------------------------------------------------------------ notifications

    protected notify(event: BusEvent, wasState: RunRecord['state'] | undefined): void {
        const setting = vscode.workspace.getConfiguration('brokspace').get<StepNotifications>('notifications.steps', 'failures');
        if (setting === 'off') {
            return;
        }
        const id = runIdOf(event);
        const run = this.table.get(id);
        // Only the agents started here: the Assistant's own answers are already in front of the user.
        if (!run?.controllable) {
            return;
        }
        const payload = (event.payload ?? {}) as { type?: string; step?: unknown };
        const open = t('Open Brok Agents');
        const show = (level: 'info' | 'error', text: string) => {
            const choice = level === 'error' ? showErrorMessage(text, open) : showInformationMessage(text, open);
            void choice.then((picked) => picked === open && vscode.commands.executeCommand('brokspace.openAgents', id));
        };
        if (payload.type === 'step') {
            const step = run.steps.find((known) => known.id === (payload as { id?: string }).id);
            if (setting === 'all' && step?.state === 'done') {
                show('info', t('{0}: {1} is done.', run.name, stepText(step, t)));
            }
            return;
        }
        if (run.state === wasState) {
            return;
        }
        if (run.state === 'failed' && !this.notified.has(id)) {
            this.notified.add(id);
            show('error', run.error ? t('{0} failed: {1}', run.name, run.error) : t('{0} failed.', run.name));
        } else if (run.state === 'done' && setting === 'all') {
            show('info', t('{0} finished.', run.name));
        } else if (run.state === 'paused' && run.error && !this.notified.has(`${id}:paused`)) {
            // A Quick Skill failed: the run waits for the user to resume or stop it.
            this.notified.add(`${id}:paused`);
            show('error', t('{0} is paused: {1}', run.name, run.error));
        }
    }
}

function runIdOf(event: BusEvent): string {
    const payload = (event.payload ?? {}) as { run?: { id?: string }; run_id?: string };
    return payload.run?.id ?? payload.run_id ?? event.correlation_id ?? '';
}

function problemText(problem: NonNullable<ReturnType<typeof startProblem>>): string {
    switch (problem) {
        case 'name-empty':
            return t('Give the agent a name.');
        case 'name-long':
            return t('The name has at most 80 characters.');
        case 'name-control':
            return t('The name cannot contain control characters.');
        case 'prompt-empty':
            return t('Write what the agent should do.');
        case 'prompt-long':
            return t('The question has at most 16,000 characters.');
        case 'skills-many':
            return t('An agent follows at most 16 Quick Skills.');
    }
}
