// Brokspace for VS Code. SPDX-License-Identifier: MIT

// Coding Agents settings: agent connections, Quick Skill export destinations and
// per-shard models, from brok's JSON output only. No `vscode` imports here:
// the settings webview bundles this file too.

import { cliNameTaken, isAgentCli, isLocal, providerKind, recommendedDefault } from './models';
import type { AgentStatus, BrokConfig, DetectedCli, ExportEvent, ExportSummary, LlmProvider, ShardInfo, ShardManifest } from './protocol';
import { compareVersions } from './whatsnew';

/** The agents brok knows, with the folder each reads Quick Skills from when `skills.export` leaves it out. */
export const BUILTIN_DESTINATIONS: readonly { id: string; dir: string }[] = [
    { id: 'claude', dir: '.claude/skills' },
    { id: 'agents', dir: '.agents/skills' },
    { id: 'cursor', dir: '.agents/skills' },
    { id: 'vscode', dir: '.agents/skills' },
    { id: 'codex', dir: '.agents/skills' },
];

/** How an agent row reads. */
export type AgentState = 'connected' | 'not-connected' | 'user-settings' | 'not-detected';

export function agentState(agent: AgentStatus): AgentState {
    if (agent.connected === true) {
        return 'connected';
    }
    if (agent.connected === null) {
        return 'user-settings';
    }
    return agent.detected ? 'not-connected' : 'not-detected';
}

/** One export destination as the settings page lists it. */
export interface Destination {
    id: string;
    dir: string;
    /** `skills.export` names it; Reset removes that entry. */
    custom: boolean;
    /** Not one of brok's agents: it exists only through `skills.export`. */
    added: boolean;
}

export function destinations(config: Record<string, string> | undefined): Destination[] {
    const map = config ?? {};
    const list: Destination[] = BUILTIN_DESTINATIONS.map(({ id, dir }) => ({
        id,
        dir: map[id] ?? dir,
        custom: id in map,
        added: false,
    }));
    for (const [id, dir] of Object.entries(map).sort(([a], [b]) => a.localeCompare(b))) {
        if (!BUILTIN_DESTINATIONS.some((b) => b.id === id)) {
            list.push({ id, dir, custom: true, added: true });
        }
    }
    return list;
}

/** brok's rule for a custom agent id: lowercase letters, digits and dashes. */
export function validAgentId(id: string): boolean {
    return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) && id.length <= 64;
}

/** The folder to store for `picked`: relative to the workspace when inside it, so the repository can share it. */
export function destinationValue(root: string, picked: string): string {
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
    const base = norm(root);
    const dir = norm(picked);
    if (dir === base) {
        return '.';
    }
    return dir.startsWith(`${base}/`) ? dir.slice(base.length + 1) : dir;
}

export function parseExportLine(line: string): ExportEvent | undefined {
    try {
        const event = JSON.parse(line) as ExportEvent;
        return event && (event.type === 'progress' || event.type === 'summary') ? event : undefined;
    } catch {
        return undefined;
    }
}

/** An export under way, or finished. */
export interface ExportState {
    running: boolean;
    /** 0 to 1. */
    done: number;
    current?: { agent: string; skill: string };
    summaries: ExportSummary[];
    /** Why the export could not run at all. */
    error?: string;
}

export function startExport(): ExportState {
    return { running: true, done: 0, summaries: [] };
}

export function applyExport(state: ExportState, event: ExportEvent): ExportState {
    if (event.type === 'progress') {
        const total = Math.max(event.total, 1);
        return { ...state, done: Math.min(event.index / total, 1), current: { agent: event.agent, skill: event.skill } };
    }
    const { type: _type, ...summary } = event;
    return { ...state, summaries: [...state.summaries, summary] };
}

/** A folder outside the workspace that brok will not write to before the user agrees. */
export function needsOutsideConsent(summaries: ExportSummary[]): boolean {
    return summaries.some((s) => s.errors.some((e) => e.skill === null && /--allow-outside/.test(e.error)));
}

/** The `llm.roles` key of a shard's model (brok-agent#122). */
export function shardRoleKey(shard: string): string {
    return `llm.roles.shard:${shard}`;
}

/** The last brok-agent that ignores `llm.roles` `shard:<name>` (brok's `AGENT_IGNORES_SHARD_ROLES`). */
export const AGENT_IGNORES_SHARD_ROLES = '0.10.0';

/**
 * Whether the schema brok prints (`brok config schema`) accepts `shard:<name>`
 * roles. brok has no flag for it, and 0.21 has no `config schema` at all.
 */
export function schemaTakesShardRoles(schema: unknown): boolean {
    const description = (schema as { $defs?: { LlmConfig?: { properties?: { roles?: { description?: unknown } } } } } | undefined)?.$defs
        ?.LlmConfig?.properties?.roles?.description;
    return typeof description === 'string' && description.includes('shard:<name>');
}

/** What a model per shard still needs here; `needs` is absent when brok and brok-agent both have it. */
export type ShardModelSupport = { needs?: undefined } | { needs: 'brok' } | { needs: 'agent'; installed?: string };

/**
 * brok stores the role and brok-agent applies it: an agent up to 0.10.0 gets
 * the setting and ignores it, so nothing is offered then either.
 */
export function shardModelSupport(brokTakesRoles: boolean, shards: readonly ShardInfo[]): ShardModelSupport {
    if (!brokTakesRoles) {
        return { needs: 'brok' };
    }
    const installed = shards.find((shard) => shard.name === 'brok-agent')?.version;
    return installed && compareVersions(installed, AGENT_IGNORES_SHARD_ROLES) > 0 ? {} : { needs: 'agent', installed };
}

/**
 * Whether the shard can ask brok-agent a question: its manifest publishes
 * `agent:ask` or `agent:run` (a pattern ending in `*` is a prefix). A model
 * named for any other shard has no effect.
 */
export function shardAsks(manifest: Pick<ShardManifest, 'publishes_to'>): boolean {
    const patterns = Array.isArray(manifest.publishes_to) ? manifest.publishes_to : [];
    return ['agent:ask', 'agent:run'].some((topic) =>
        patterns.some((p) => typeof p === 'string' && (p.endsWith('*') ? topic.startsWith(p.slice(0, -1)) : p === topic)),
    );
}

/** One model of AI Models in a shard's picker: where its questions go. */
export interface ShardModelChoice {
    name: string;
    where: 'local' | 'cli' | 'remote';
}

export interface ShardModelChoices {
    /** The models of AI Models, the local one to recommend first. */
    configured: ShardModelChoice[];
    /** Agent CLIs brok detects that are not in AI Models yet: picking one adds it first. */
    addable: DetectedCli[];
    /** Ollama when configured, otherwise the first local model. */
    recommended?: string;
}

/** Where the questions answered by the provider go. */
export function modelDestination(provider: LlmProvider): ShardModelChoice['where'] {
    return providerKind(provider) === 'cli' ? 'cli' : isLocal(provider) ? 'local' : 'remote';
}

export function shardModelChoices(config: BrokConfig, detected: readonly DetectedCli[]): ShardModelChoices {
    const providers = config.llm.providers ?? {};
    const recommended = recommendedDefault(providers);
    const configured = Object.entries(providers)
        .map(([name, provider]) => ({ name, where: modelDestination(provider) }))
        .sort((a, b) => Number(b.name === recommended) - Number(a.name === recommended) || a.name.localeCompare(b.name));
    const commands = new Set(
        Object.values(providers)
            .filter((p) => providerKind(p) === 'cli')
            .map((p) => p.command),
    );
    // Adding one keeps the current default. With no default to keep, brok would make the CLI the default.
    const addable = Object.hasOwn(providers, config.llm.default)
        ? detected.filter((cli) => isAgentCli(cli.id) && !commands.has(cli.id) && !cliNameTaken(config, cli.id))
        : [];
    return { configured, addable, recommended };
}
