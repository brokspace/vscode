// Brokspace for VS Code. SPDX-License-Identifier: MIT

// Brok Agents: the runs brok and brok-agent announce on the bus, kept as a
// table the views draw from, and the commands that start and control a named
// run. No `vscode` imports here: the Brok Agents page bundles this file too.

/** The states of a run, as brok-agent's `agent:run.event` reports them. */
export type RunState = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'stopped';

export const RUN_STATES: readonly RunState[] = ['running', 'queued', 'paused', 'done', 'failed', 'stopped'];

export type StepState = 'running' | 'done' | 'failed';

/** The runs that still have something to do. */
export function isActive(state: RunState): boolean {
    return state === 'queued' || state === 'running' || state === 'paused';
}

/** Bus topics the Brok Agents views read: run and step events, and the answers a named run streams. */
export const WATCH_TOPICS = ['agent:run.event', 'brok:run.event', 'agent:ask.chunk', 'agent:ask.done', 'agent:ask.error'];

/** Named runs of brok-agent: the only ones that can be paused and stopped. */
export const AGENT_RUN_TOPIC = 'agent:run.event';

/** What brok-agent accepts: a name of 1 to 80 characters, a question of at most 16,000, and 16 Quick Skills. */
export const MAX_NAME_CHARS = 80;
export const MAX_PROMPT_CHARS = 16_000;
export const MAX_SKILLS = 16;
/** Most the table keeps: older runs that ended are dropped first. */
const MAX_RUNS = 200;
const MAX_LOG = 120;
const MAX_ANSWER_CHARS = 64_000;
const MAX_ORPHANS = 50;

/** The first brok-agent with named runs (`agent:run`). */
export const MIN_AGENT_VERSION = '0.10.0';

/** The default of `agents.max_concurrent` in brok-agent. */
export const DEFAULT_CONCURRENCY = 2;
/** The most the settings page offers; brok-agent reads 0 as 1 and has no upper limit. */
export const MAX_CONCURRENCY = 16;

export interface StepRecord {
    id: string;
    kind: string;
    /** English text from brok; the pages show their own, chosen by `id`. */
    label: string;
    skill?: string;
    state: StepState;
    durationMs?: number;
    detail?: string;
}

export type LogEntry =
    | { at: number; type: 'run'; event: string }
    | { at: number; type: 'step'; id: string; label: string; skill?: string; state: StepState; durationMs?: number; detail?: string }
    /** Contact with brok was lost while the run was active. */
    | { at: number; type: 'lost' };

export interface RunRecord {
    id: string;
    name: string;
    state: RunState;
    createdAt: number;
    startedAt?: number;
    endedAt?: number;
    error?: string;
    /** Who announced it: `brok-agent` for a named run, `operator` for an answer of the brok CLI. */
    source: string;
    /** A named run of brok-agent can be paused, resumed and stopped; the CLI's answers cannot. */
    controllable: boolean;
    steps: StepRecord[];
    /** The Quick Skills this run was started with, in order; the steps are known as they happen. */
    plan?: string[];
    log: LogEntry[];
    answer: string;
    answerTruncated?: boolean;
    provider?: string;
    model?: string;
    /** The provider asked for, when the run was started here. */
    requested?: string;
    usage?: { input: number; output: number };
    sources?: number;
    /** Order in which runs were first seen, to keep lists stable. */
    seq: number;
}

/** One line of `brok bus tail --json`. */
export interface BusEvent {
    topic: string;
    source: string;
    timestamp_ms: number;
    correlation_id?: string;
    payload: unknown;
}

/** `undefined` for anything that is not an event of the bus. */
export function parseBusLine(line: string): BusEvent | undefined {
    try {
        const event = JSON.parse(line) as Partial<BusEvent> | null;
        if (event && typeof event === 'object' && typeof event.topic === 'string' && typeof event.timestamp_ms === 'number') {
            return { ...event, source: typeof event.source === 'string' ? event.source : '' } as BusEvent;
        }
    } catch {
        // A stray line.
    }
    return undefined;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

const STATES = new Set<string>(RUN_STATES);
const STEP_STATES = new Set<string>(['running', 'done', 'failed']);

/** A run the user asked to start from here: what the table cannot learn from events. */
interface Expected {
    name: string;
    plan?: string[];
    requested?: string;
    at: number;
}

/** What the views draw from: every run the bus announced since the table was opened. */
export class RunTable {
    protected readonly byId = new Map<string, RunRecord>();
    protected readonly orphans = new Map<string, string>();
    protected readonly expected: Expected[] = [];
    protected seq = 0;
    /** Counts every change, so a view knows whether to draw again. */
    version = 0;

    /** Notes a run the user started: its name matches the first announced run of that name. */
    expect(name: string, plan: string[] | undefined, requested: string | undefined, at: number): void {
        this.expected.push({ name, plan, requested, at });
        while (this.expected.length > 20) {
            this.expected.shift();
        }
    }

    /** Forgets a start that was never announced. */
    unexpect(name: string): void {
        const index = this.expected.findIndex((entry) => entry.name === name);
        if (index >= 0) {
            this.expected.splice(index, 1);
        }
    }

    get(id: string): RunRecord | undefined {
        return this.byId.get(id);
    }

    all(): RunRecord[] {
        return sortRuns([...this.byId.values()]);
    }

    /** Takes an event; says whether the table changed. */
    apply(event: BusEvent): boolean {
        const changed = this.take(event);
        if (changed) {
            this.version++;
        }
        return changed;
    }

    protected take(event: BusEvent): boolean {
        switch (event.topic) {
            case 'agent:run.event':
            case 'brok:run.event':
                return this.takeRunEvent(event);
            case 'agent:ask.chunk':
                return this.takeChunk(event);
            case 'agent:ask.done':
                return this.takeDone(event);
            default:
                return false;
        }
    }

    protected takeRunEvent(event: BusEvent): boolean {
        const payload = record(event.payload);
        if (payload?.type === 'run') {
            return this.takeRun(event, payload);
        }
        if (payload?.type === 'step') {
            return this.takeStep(event, payload);
        }
        return false;
    }

    protected takeRun(event: BusEvent, payload: Record<string, unknown>): boolean {
        const info = record(payload.run);
        const id = text(info?.id);
        const name = text(info?.name);
        const state = text(info?.state);
        if (!info || !id || !name || !state || !STATES.has(state)) {
            return false;
        }
        const at = event.timestamp_ms;
        const controllable = event.topic === AGENT_RUN_TOPIC;
        let run = this.byId.get(id);
        if (!run) {
            run = {
                id,
                name,
                state: state as RunState,
                createdAt: num(info.created_at_ms) ?? at,
                source: event.source,
                controllable,
                steps: [],
                log: [],
                answer: this.orphans.get(id) ?? '',
                seq: this.seq++,
            };
            this.orphans.delete(id);
            if (controllable) {
                const index = this.expected.findIndex((entry) => entry.name === name);
                if (index >= 0) {
                    const [match] = this.expected.splice(index, 1);
                    run.plan = match?.plan;
                    run.requested = match?.requested;
                }
            }
            this.byId.set(id, run);
            this.trim();
        }
        run.name = name;
        run.state = state as RunState;
        run.startedAt = num(info.started_at_ms) ?? run.startedAt;
        run.endedAt = num(info.ended_at_ms) ?? (isActive(run.state) ? undefined : run.endedAt);
        run.error = text(info.error);
        const step = stepOf(info.step);
        if (step && !run.steps.some((known) => known.id === step.id)) {
            run.steps.push(step);
        }
        pushLog(run, { at, type: 'run', event: text(payload.event) ?? state });
        return true;
    }

    protected takeStep(event: BusEvent, payload: Record<string, unknown>): boolean {
        const run = this.byId.get(text(payload.run_id) ?? '');
        const step = stepOf(payload);
        if (!run || !step) {
            return false;
        }
        const index = run.steps.findIndex((known) => known.id === step.id);
        if (index >= 0) {
            run.steps[index] = step;
        } else {
            run.steps.push(step);
        }
        pushLog(run, {
            at: event.timestamp_ms,
            type: 'step',
            id: step.id,
            label: step.label,
            skill: step.skill,
            state: step.state,
            durationMs: step.durationMs,
            detail: step.detail,
        });
        return true;
    }

    /** The answer of a named run streams on `agent:ask.chunk`, with the run's id as correlation id. */
    protected takeChunk(event: BusEvent): boolean {
        const chunk = text(record(event.payload)?.text);
        const id = event.correlation_id;
        if (!chunk || !id) {
            return false;
        }
        const run = this.byId.get(id);
        if (!run) {
            // The chunk can overtake the run's first event.
            if (this.orphans.size < MAX_ORPHANS || this.orphans.has(id)) {
                this.orphans.set(id, ((this.orphans.get(id) ?? '') + chunk).slice(0, MAX_ANSWER_CHARS));
            }
            return false;
        }
        if (run.answer.length + chunk.length > MAX_ANSWER_CHARS) {
            run.answer = (run.answer + chunk).slice(0, MAX_ANSWER_CHARS);
            run.answerTruncated = true;
        } else {
            run.answer += chunk;
        }
        return true;
    }

    protected takeDone(event: BusEvent): boolean {
        const payload = record(event.payload);
        const run = this.byId.get(event.correlation_id ?? '');
        if (!run || !payload) {
            return false;
        }
        run.provider = text(payload.provider) ?? run.provider;
        run.model = text(payload.model) ?? run.model;
        const sources = payload.sources;
        run.sources = Array.isArray(sources) ? sources.length : run.sources;
        const usage = record(payload.usage);
        const input = num(usage?.input_tokens);
        const output = num(usage?.output_tokens);
        if (input !== undefined && output !== undefined) {
            run.usage = { input, output };
        }
        return true;
    }

    /** The bus connection ended: a named run lives in the agent, which ends with it. */
    connectionLost(at: number): boolean {
        let changed = false;
        for (const run of this.byId.values()) {
            if (run.controllable && isActive(run.state)) {
                run.state = 'stopped';
                run.endedAt = at;
                pushLog(run, { at, type: 'lost' });
                changed = true;
            }
        }
        if (changed) {
            this.version++;
        }
        return changed;
    }

    /** Drops the runs that ended; returns how many. */
    clearEnded(): number {
        let removed = 0;
        for (const [id, run] of this.byId) {
            if (!isActive(run.state)) {
                this.byId.delete(id);
                removed++;
            }
        }
        if (removed) {
            this.version++;
        }
        return removed;
    }

    protected trim(): void {
        if (this.byId.size <= MAX_RUNS) {
            return;
        }
        const ended = [...this.byId.values()].filter((run) => !isActive(run.state)).sort((a, b) => a.seq - b.seq);
        for (const run of ended.slice(0, this.byId.size - MAX_RUNS)) {
            this.byId.delete(run.id);
        }
    }
}

function stepOf(value: unknown): StepRecord | undefined {
    const step = record(value);
    const id = text(step?.id);
    const state = text(step?.state);
    if (!step || !id || !state || !STEP_STATES.has(state)) {
        return undefined;
    }
    return {
        id,
        kind: text(step.kind) ?? 'read',
        label: text(step.label) ?? id,
        skill: text(step.skill),
        state: state as StepState,
        durationMs: num(step.duration_ms),
        detail: text(step.detail),
    };
}

function pushLog(run: RunRecord, entry: LogEntry): void {
    run.log.push(entry);
    if (run.log.length > MAX_LOG) {
        run.log.splice(0, run.log.length - MAX_LOG);
    }
}

const ORDER: Record<RunState, number> = { running: 0, paused: 1, queued: 2, done: 3, failed: 3, stopped: 3 };

/** Running first, then paused and queued, then what ended, newest first. */
export function sortRuns(runs: RunRecord[]): RunRecord[] {
    return [...runs].sort((a, b) => {
        const byState = ORDER[a.state] - ORDER[b.state];
        if (byState) {
            return byState;
        }
        if (isActive(a.state)) {
            return a.createdAt - b.createdAt || a.seq - b.seq;
        }
        return (b.endedAt ?? b.createdAt) - (a.endedAt ?? a.createdAt) || b.seq - a.seq;
    });
}

export type RunFilter = RunState | 'all';

export function filterRuns(runs: RunRecord[], filter: RunFilter): RunRecord[] {
    return filter === 'all' ? runs : runs.filter((run) => run.state === filter);
}

export function countByState(runs: RunRecord[]): Record<RunFilter, number> {
    const counts: Record<RunFilter, number> = { all: runs.length, running: 0, queued: 0, paused: 0, done: 0, failed: 0, stopped: 0 };
    for (const run of runs) {
        counts[run.state]++;
    }
    return counts;
}

/** 1 for the run that gets the next free place; undefined for a run that is not waiting. */
export function queuePosition(runs: RunRecord[], run: RunRecord): number | undefined {
    if (run.state !== 'queued') {
        return undefined;
    }
    const waiting = runs.filter((other) => other.state === 'queued' && other.controllable === run.controllable);
    waiting.sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq);
    return waiting.findIndex((other) => other.id === run.id) + 1;
}

/** Steps done and steps expected. An answer takes two steps (search, model); a Quick Skill sequence takes one each. */
export function progress(run: RunRecord): { done: number; total: number } {
    const known = run.plan?.length ? run.plan.length : 2;
    const total = Math.max(known, run.steps.length);
    const done = run.state === 'done' ? total : run.steps.filter((step) => step.state === 'done').length;
    return { done: Math.min(done, total), total };
}

/** How long the run has worked, or waited when queued; `undefined` when it has not begun. */
export function elapsedMs(run: Pick<RunRecord, 'state' | 'createdAt' | 'startedAt' | 'endedAt'>, now: number): number | undefined {
    if (run.state === 'queued') {
        return Math.max(0, now - run.createdAt);
    }
    if (run.startedAt === undefined) {
        return undefined;
    }
    return Math.max(0, (run.endedAt ?? now) - run.startedAt);
}

/** `850 ms`, `4.2 s`, `1 min 12 s`, `2 h 5 min`: units that read the same in every language. */
export function formatDuration(ms: number): string {
    if (ms < 1000) {
        return `${Math.round(ms)} ms`;
    }
    const seconds = ms / 1000;
    if (seconds < 10) {
        return `${seconds.toFixed(1)} s`;
    }
    if (seconds < 60) {
        return `${Math.round(seconds)} s`;
    }
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) {
        return `${minutes} min ${Math.round(seconds % 60)} s`;
    }
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

// ---------------------------------------------------------------- commands

export type RunAction = 'pause' | 'resume' | 'stop';

/** A Quick Skill as brok-agent takes it in `start`: the client reads the skill, the agent reads no file. */
export interface SkillInvocation {
    name: string;
    instructions: string;
}

export interface StartRequest {
    name: string;
    prompt: string;
    skills: SkillInvocation[];
    /** An entry of `llm.providers`; empty for the default model. */
    provider?: string;
    /** Passages of the index to read, when not brok-agent's own setting. */
    contextChunks?: number;
}

/** Why a name or request cannot start, in the words of brok-agent's own checks; `undefined` when it can. */
export type StartProblem = 'name-empty' | 'name-long' | 'name-control' | 'prompt-empty' | 'prompt-long' | 'skills-many';

export function startProblem(request: Pick<StartRequest, 'name' | 'prompt' | 'skills'>): StartProblem | undefined {
    const name = request.name.trim();
    if (!name) {
        return 'name-empty';
    }
    if ([...name].length > MAX_NAME_CHARS) {
        return 'name-long';
    }
    // biome-ignore lint/suspicious/noControlCharactersInRegex: what brok-agent refuses
    if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) {
        return 'name-control';
    }
    if (!request.prompt.trim()) {
        return 'prompt-empty';
    }
    if ([...request.prompt].length > MAX_PROMPT_CHARS) {
        return 'prompt-long';
    }
    if (request.skills.length > MAX_SKILLS) {
        return 'skills-many';
    }
    return undefined;
}

/** The payload of `agent:run` that starts a run. */
export function startPayload(request: StartRequest): string {
    const ask: Record<string, unknown> = { prompt: request.prompt.trim() };
    if (request.provider) {
        ask.provider = request.provider;
    }
    if (request.contextChunks !== undefined) {
        ask.context_chunks = request.contextChunks;
    }
    const payload: Record<string, unknown> = { action: 'start', name: request.name.trim(), ask };
    if (request.skills.length) {
        payload.skills = request.skills.map(({ name, instructions }) => ({ name, instructions }));
    }
    return JSON.stringify(payload);
}

/** The payload of `agent:run` that pauses, resumes or stops a run. */
export function controlPayload(action: RunAction, id: string): string {
    return JSON.stringify({ action, id });
}

/** `brok bus emit` takes the payload as one argument: the longest a command line allows (Windows is the strictest). */
export function commandLineLimit(platform: string): number {
    return platform === 'win32' ? 28_000 : 120_000;
}

/** A name for a run that has none: the Quick Skills it follows, or the first words of the question. */
export function suggestName(prompt: string, skills: string[]): string {
    const base = skills.length ? skills.join(' + ') : prompt.trim().replace(/\s+/g, ' ');
    const chars = [...base];
    return chars.length > 40 ? `${chars.slice(0, 39).join('').trimEnd()}…` : base;
}

/** What `brok skill show` prints: a line naming the skill, then the instructions. */
export function skillBody(output: string): string {
    const lines = output.replace(/\r\n/g, '\n').split('\n');
    return lines.slice(1).join('\n').trim();
}

// ---------------------------------------------------------------- words

/** `vscode.l10n.t` in the extension, `t` of the webview in the page. */
export type Translate = (text: string, ...args: (string | number)[]) => string;

export function stateText(state: RunState, t: Translate): string {
    switch (state) {
        case 'queued':
            return t('Queued');
        case 'running':
            return t('Running');
        case 'paused':
            return t('Paused');
        case 'done':
            return t('Done');
        case 'failed':
            return t('Failed');
        case 'stopped':
            return t('Stopped');
    }
}

/** A step in the user's language, chosen by its id: brok's `label` is English and only the fallback. */
export function stepText(step: Pick<StepRecord, 'id' | 'label' | 'skill'>, t: Translate): string {
    if (step.id === 'search') {
        return t('Search the workspace index');
    }
    if (step.id === 'model') {
        return t('Ask the model');
    }
    if (step.skill || /^skill-\d+$/.test(step.id)) {
        return t('Quick Skill {0}', step.skill ?? step.id);
    }
    return step.label;
}

export function stepStateText(state: StepState, t: Translate): string {
    switch (state) {
        case 'running':
            return t('Running');
        case 'done':
            return t('Done');
        case 'failed':
            return t('Failed');
    }
}

/** One line of a run's log. */
export function logText(entry: LogEntry, t: Translate): string {
    switch (entry.type) {
        case 'lost':
            return t('Lost contact with Brokspace');
        case 'step':
            return t('{0}: {1}', stepText(entry, t), stepStateText(entry.state, t));
        case 'run':
            switch (entry.event) {
                case 'queued':
                    return t('Queued');
                case 'started':
                    return t('Started');
                case 'paused':
                    return t('Paused');
                case 'resumed':
                    return t('Resumed');
                case 'finished':
                    return t('Finished');
                case 'failed':
                    return t('Failed');
                case 'stopped':
                    return t('Stopped');
                default:
                    return entry.event;
            }
    }
}

/** Where a run came from, for the detail view. */
export function sourceText(run: Pick<RunRecord, 'controllable' | 'source'>, t: Translate): string {
    return run.controllable ? t('brok-agent (named run)') : t('brok (an answer of the Assistant or the command line)');
}

// ---------------------------------------------------------------- settings

/** Where brok.yml keeps how many named runs work at once. */
export const CONCURRENCY_KEY = 'shards.brok-agent.settings.agents.max_concurrent';

/** `agents.max_concurrent` of a configuration as `brok config get --json` prints it; brok-agent reads 0 as 1. */
export function concurrencyOf(config: unknown): number {
    const shards = record(record(config)?.shards);
    const value = num(record(record(record(shards?.['brok-agent'])?.settings)?.agents)?.max_concurrent);
    return value === undefined ? DEFAULT_CONCURRENCY : Math.max(1, Math.floor(value));
}

/** A whole number from 1 to the most the page offers, or `undefined`. */
export function validConcurrency(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_CONCURRENCY ? value : undefined;
}

// ---------------------------------------------------------------- timeline

/** One row of the timeline: a step that happened, or one still to come. */
export interface TimelineStep {
    id: string;
    label: string;
    skill?: string;
    state: StepState | 'pending';
    durationMs?: number;
    detail?: string;
}

/**
 * The steps of a run in order: the ones that happened, and the ones the run is going
 * to take (the Quick Skills it was started with, or search and model) until they do.
 */
export function timeline(run: Pick<RunRecord, 'plan' | 'steps'>): TimelineStep[] {
    const planned: TimelineStep[] = run.plan?.length
        ? run.plan.map((skill, index) => ({ id: `skill-${index + 1}`, label: skill, skill, state: 'pending' as const }))
        : [
              { id: 'search', label: 'search', state: 'pending' as const },
              { id: 'model', label: 'model', state: 'pending' as const },
          ];
    const rows: TimelineStep[] = planned.map((step) => run.steps.find((known) => known.id === step.id) ?? step);
    for (const step of run.steps) {
        if (!rows.some((row) => row.id === step.id)) {
            rows.push(step);
        }
    }
    return rows;
}
