// Brokspace for VS Code. SPDX-License-Identifier: MIT

// Coding Agents settings: agent connections, Quick Skill export destinations and
// per-shard models, from brok's JSON output only. No `vscode` imports here:
// the settings webview bundles this file too.

import type { AgentStatus, ExportEvent, ExportSummary } from './protocol';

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

/** brok refused `llm.roles.shard:<name>`: it is older than per-shard models. */
export function shardRolesUnsupported(error: string): boolean {
    return /is not a role/.test(error);
}
