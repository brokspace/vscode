// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * The Assistant and Brok Agents: what the chat knows about the named runs of
 * brok-agent, drawn from the table of runs the Brok Agents view keeps (there is
 * no second one), and the commands it takes (`/agent`, `/agents`). Pure logic,
 * no `vscode` imports: the chat page bundles this file too.
 *
 * Nothing here talks to a model. A run reaches a model only through `@agents`,
 * which the user attaches like any other context (visible as a chip, bounded,
 * with secrets hidden).
 */

import { type ContextItem, makeItem } from './context';
import {
    elapsedMs,
    formatDuration,
    isActive,
    MAX_SKILLS,
    progress,
    queuePosition,
    type RunRecord,
    type RunState,
    type StepRecord,
    sortRuns,
    stateText,
    stepText,
    type Translate,
} from './runs';

/** Runs the chat keeps in view: all that are active, and the most recent that ended. */
const MAX_ENDED = 8;
/** What a step may say about itself in the chat. */
const MAX_DETAIL = 300;
/** The result of a run, as the chat shows and attaches it. */
export const MAX_RESULT_CHARS = 4_000;
const MAX_CONTEXT_RESULT_CHARS = 1_500;
/** The strip names this many runs and says how many more there are. */
export const STRIP_ROWS = 3;

/** What the chat needs to know about one named run: the table's record without the log and the answer. */
export interface RunBrief {
    id: string;
    name: string;
    state: RunState;
    createdAt: number;
    startedAt?: number;
    endedAt?: number;
    error?: string;
    steps: StepRecord[];
    plan?: string[];
    provider?: string;
    model?: string;
    /** 1 for the run that gets the next free place. */
    position?: number;
    /** Steps done and expected. */
    done: number;
    total: number;
    /** There is an answer to fetch (`agentResult`). */
    hasAnswer: boolean;
}

/** The chat's view of Brok Agents. */
export interface AssistantAgents {
    runs: RunBrief[];
    /** `agents.max_concurrent` as brok-agent keeps it. */
    limit: number;
    /** Following the bus. */
    connected: boolean;
    /** Why no agent can start now; absent when one can. */
    unavailable?: string;
    /** `unavailable` is only that brok is stopped: the chat offers to start it. */
    canStart?: boolean;
}

/** An empty view: until the extension says more. */
export const NO_AGENTS: AssistantAgents = { runs: [], limit: 2, connected: false };

/** The named runs the chat tells about. The answers of the Assistant itself are already in its conversation. */
export function named(runs: RunRecord[]): RunRecord[] {
    return sortRuns(runs.filter((run) => run.controllable));
}

/** The runs to keep in view, in order: running first, then what waits, then what ended (newest first). */
export function visible(runs: RunRecord[]): RunRecord[] {
    const all = named(runs);
    const ended = all.filter((run) => !isActive(run.state)).slice(0, MAX_ENDED);
    return [...all.filter((run) => isActive(run.state)), ...ended];
}

export function briefOf(run: RunRecord, all: RunRecord[]): RunBrief {
    const { done, total } = progress(run);
    return {
        id: run.id,
        name: run.name,
        state: run.state,
        createdAt: run.createdAt,
        startedAt: run.startedAt,
        endedAt: run.endedAt,
        error: run.error,
        steps: run.steps.map((step) => ({ ...step, detail: step.detail?.slice(0, MAX_DETAIL) })),
        plan: run.plan,
        provider: run.provider,
        model: run.model,
        position: queuePosition(all, run),
        done,
        total,
        hasAnswer: run.answer.length > 0,
    };
}

export function assistantAgents(runs: RunRecord[], rest: Omit<AssistantAgents, 'runs'>): AssistantAgents {
    return { runs: visible(runs).map((run) => briefOf(run, runs)), ...rest };
}

/** The runs that still have something to do. */
export function activeBriefs(runs: RunBrief[]): RunBrief[] {
    return runs.filter((run) => isActive(run.state));
}

/** The step a run is at: the one running, or else the last that happened; `undefined` before the first. */
export function currentStep(run: Pick<RunBrief, 'steps'>): StepRecord | undefined {
    return [...run.steps].reverse().find((step) => step.state === 'running') ?? run.steps.at(-1);
}

/** The result of a run, as far as the chat shows it. */
export function boundedResult(answer: string): { text: string; truncated: boolean } {
    return answer.length > MAX_RESULT_CHARS
        ? { text: `${answer.slice(0, MAX_RESULT_CHARS).trimEnd()}…`, truncated: true }
        : { text: answer, truncated: false };
}

// ---------------------------------------------------------------- words

/** `2 running · 1 queued · 1 paused`: only what there is, in a fixed order. */
export function summaryText(runs: Pick<RunBrief, 'state'>[], t: Translate): string {
    const count = (state: RunState) => runs.filter((run) => run.state === state).length;
    const parts: string[] = [];
    if (count('running')) {
        parts.push(t('{0} running', count('running')));
    }
    if (count('queued')) {
        parts.push(t('{0} queued', count('queued')));
    }
    if (count('paused')) {
        parts.push(t('{0} paused', count('paused')));
    }
    return parts.join(' · ');
}

/** What a run is doing now, in a few words: its place in the queue, or its current step. */
export function doingText(run: RunBrief, t: Translate): string {
    if (run.state === 'queued') {
        return run.position === undefined ? stateText('queued', t) : t('Queued, #{0} in the queue', run.position);
    }
    const step = currentStep(run);
    const at = step ? stepText(step, t) : undefined;
    if (run.state === 'paused') {
        return at ? t('Paused at {0}', at) : stateText('paused', t);
    }
    if (run.state === 'running') {
        return at ? t('{0} (step {1} of {2})', at, Math.min(run.done + 1, run.total), run.total) : stateText('running', t);
    }
    return stateText(run.state, t);
}

/** One announcement for a screen reader: a run that began, paused, resumed or ended. */
export interface Announcement {
    id: string;
    text: string;
    /** What matters most is said first: 0 needs the person (a failure, a pause because of one), 4 is routine. */
    rank: number;
}

/** What a screen reader gets at most in one announcement. */
const MAX_SPOKEN = 3;

/**
 * The announcements of one burst as one text: each run says only its latest change
 * (one that started and was paused in the same moment is paused), what needs the person
 * comes first, and past three the rest is counted.
 */
export function speak(list: Announcement[], t: Translate): string {
    const latest = new Map<string, Announcement>();
    for (const entry of list) {
        latest.set(entry.id, entry);
    }
    const sorted = [...latest.values()].sort((a, b) => a.rank - b.rank);
    const shown = sorted
        .slice(0, MAX_SPOKEN)
        .map((entry) => entry.text)
        .join('. ');
    return sorted.length > MAX_SPOKEN ? t('{0}, and {1} more changes', shown, sorted.length - MAX_SPOKEN) : shown;
}

/**
 * What changed between two views that is worth saying aloud: a run started,
 * was paused or resumed, finished, failed or was stopped. Steps are not
 * announced (a sequence would speak every few seconds), and a run seen for
 * the first time that already ended is not either.
 */
export function announcements(before: RunBrief[] | undefined, after: RunBrief[], t: Translate): Announcement[] {
    if (!before) {
        return [];
    }
    const known = new Map(before.map((run) => [run.id, run.state]));
    const said: Announcement[] = [];
    for (const run of after) {
        const was = known.get(run.id);
        if (was === run.state) {
            continue;
        }
        if (was === undefined && !isActive(run.state)) {
            continue;
        }
        const [text, rank] = ((): [string, number] => {
            switch (run.state) {
                case 'queued':
                    return [t('{0} is waiting in the queue', run.name), 4];
                case 'running':
                    return [was === 'paused' ? t('{0} resumed', run.name) : t('{0} started', run.name), 3];
                case 'paused':
                    return run.error ? [t('{0} paused: {1}', run.name, run.error), 0] : [t('{0} paused', run.name), 1];
                case 'done':
                    return [t('{0} finished', run.name), 2];
                case 'failed':
                    return [run.error ? t('{0} failed: {1}', run.name, run.error) : t('{0} failed', run.name), 0];
                case 'stopped':
                    return [t('{0} stopped', run.name), 2];
            }
        })();
        said.push({ id: run.id, text, rank });
    }
    return said;
}

/** Elapsed time of a run, or `undefined` when it has not begun. */
export function elapsedText(run: RunBrief, now: number): string | undefined {
    const ms = elapsedMs(run, now);
    return ms === undefined ? undefined : formatDuration(ms);
}

// ---------------------------------------------------------------- commands

export type AgentCommand =
    /** `/agents [name]`: show the runs, or the ones named like this. */
    | { kind: 'list'; filter: string }
    /** `/agent [+skill ...] <task>`: start a run. */
    | { kind: 'start'; skills: string[]; task: string };

/** A Quick Skill after `/agent`: `+name`. */
const SKILL_WORD = /^\+([A-Za-z0-9][A-Za-z0-9._-]*)$/;

/** `/agent` and `/agents`; `undefined` for anything else. */
export function parseAgentCommand(text: string): AgentCommand | undefined {
    const match = /^\/(agents?)(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!match) {
        return undefined;
    }
    const rest = (match[2] ?? '').trim();
    if (match[1]?.toLowerCase() === 'agents') {
        return { kind: 'list', filter: rest };
    }
    const skills: string[] = [];
    let task = rest;
    for (;;) {
        const word = /^(\S+)(?:\s+([\s\S]*))?$/.exec(task);
        const skill = word && SKILL_WORD.exec(word[1] as string)?.[1];
        if (!word || !skill) {
            break;
        }
        if (!skills.includes(skill)) {
            skills.push(skill);
        }
        task = (word[2] ?? '').trim();
    }
    return { kind: 'start', skills, task };
}

/** Why `/agent` cannot start a run as typed; `undefined` when it can. */
export type AgentUsage = 'no-task' | 'many-skills';

export function agentUsage(command: Extract<AgentCommand, { kind: 'start' }>): AgentUsage | undefined {
    if (!command.task.trim()) {
        return 'no-task';
    }
    return command.skills.length > MAX_SKILLS ? 'many-skills' : undefined;
}

/** A name that no active run has: `name`, then `name (2)`, `name (3)`... within the 80 characters brok-agent allows. */
export function uniqueName(name: string, taken: string[], max = 80): string {
    const used = new Set(taken);
    const fit = (base: string, suffix: string) => `${[...base].slice(0, max - [...suffix].length).join('')}${suffix}`;
    let candidate = fit(name, '');
    for (let n = 2; used.has(candidate); n++) {
        candidate = fit(name, ` (${n})`);
    }
    return candidate;
}

/** Runs whose name contains `filter`, case and accents aside; every run for an empty filter. */
export function matchRuns<T extends { name: string }>(runs: T[], filter: string): T[] {
    const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const wanted = fold(filter.trim());
    return wanted ? runs.filter((run) => fold(run.name).includes(wanted)) : runs;
}

// ---------------------------------------------------------------- context

/**
 * What `@agents` attaches: the named runs, their state, steps and the start of their
 * results, as plain text. It is context like a file: the user chooses it, sees the
 * chip and can remove it; secrets are hidden and the size is bounded.
 */
export function agentsContext(
    runs: RunRecord[],
    t: Translate,
    now = Date.now(),
): { label: string; text: string; count: number } | undefined {
    const shown = visible(runs);
    if (!shown.length) {
        return undefined;
    }
    const blocks = shown.map((run) => {
        const brief = briefOf(run, runs);
        const lines = [`## ${run.name}`, `${t('State')}: ${stateText(run.state, t)}`];
        const elapsed = elapsedText(brief, now);
        lines.push(`${t('Steps')}: ${t('{0} of {1}', brief.done, brief.total)}${elapsed ? ` (${elapsed})` : ''}`);
        for (const step of run.steps) {
            const time = step.durationMs === undefined ? '' : `, ${formatDuration(step.durationMs)}`;
            lines.push(`- ${stepText(step, t)}: ${step.state}${time}${step.detail ? `: ${step.detail.slice(0, MAX_DETAIL)}` : ''}`);
        }
        if (run.error) {
            lines.push(`${t('Error')}: ${run.error}`);
        }
        if (run.answer) {
            const answer = run.answer.length > MAX_CONTEXT_RESULT_CHARS ? `${run.answer.slice(0, MAX_CONTEXT_RESULT_CHARS)}…` : run.answer;
            lines.push(`${t('Result')}:\n${answer}`);
        }
        return lines.join('\n');
    });
    return { label: t('Brok Agents: {0}', shown.length), text: blocks.join('\n\n'), count: shown.length };
}

/** The `@agents` item: bounded and with secrets hidden, like every attached context. */
export function agentsItem(id: string, runs: RunRecord[], t: Translate): ContextItem | undefined {
    const context = agentsContext(runs, t);
    return context && makeItem(id, 'agents', context.label, context.text);
}
