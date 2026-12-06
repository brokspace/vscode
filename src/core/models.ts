// Brokspace for VS Code. SPDX-License-Identifier: MIT

// AI Models settings: CLI-based and API-based providers, their model lists,
// the connection check and the default, from brok's JSON output only
// (`brok llm models|check --json`, `brok setup llm --detect --json`). No
// `vscode` imports here: the settings webview bundles this file too.

import type { BrokConfig, LlmCatalog, LlmCheck, LlmProvider } from './protocol';

/** The roles `llm.roles` accepts (brok ADR 0022). */
export const LLM_ROLES = ['primary', 'planner', 'reviewer', 'synthesizer'] as const;
export type LlmRole = (typeof LLM_ROLES)[number];

/** How brok reaches a provider: an agent CLI it starts, or an OpenAI-compatible API. */
export function providerKind(provider: LlmProvider): 'cli' | 'api' {
    return provider.kind === 'cli' ? 'cli' : 'api';
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

/**
 * A provider on this machine: an API on a loopback address. Agent CLIs send
 * the question to their vendor, so they are never local.
 */
export function isLocal(provider: LlmProvider): boolean {
    if (providerKind(provider) === 'cli') {
        return false;
    }
    try {
        return LOCAL_HOSTS.has(new URL(provider.base_url).hostname);
    } catch {
        return false;
    }
}

/** Provider names, the default first, then by name. */
export function sortedProviders(config: BrokConfig): [string, LlmProvider][] {
    const first = config.llm.default;
    return Object.entries(config.llm.providers).sort(([a], [b]) => Number(b === first) - Number(a === first) || a.localeCompare(b));
}

/**
 * The provider to suggest as the default: Ollama when configured, otherwise
 * the first local one. `undefined` when no local provider is configured.
 */
export function recommendedDefault(providers: Record<string, LlmProvider>): string | undefined {
    const local = Object.entries(providers)
        .filter(([, p]) => isLocal(p))
        .map(([name]) => name)
        .sort();
    return local.includes('ollama') ? 'ollama' : local[0];
}

/** Filters the default-model picker: a name, its model or its kind contains `query`. */
export function filterProviders(providers: [string, LlmProvider][], query: string): [string, LlmProvider][] {
    const q = query.trim().toLowerCase();
    if (!q) {
        return providers;
    }
    return providers.filter(([name, p]) => [name, p.model, p.command ?? '', providerKind(p)].some((s) => s.toLowerCase().includes(q)));
}

/** Fallbacks stay on this machine: only local providers, never the default itself. */
export function fallbackChoices(config: BrokConfig): string[] {
    return Object.entries(config.llm.providers)
        .filter(([name, p]) => name !== config.llm.default && isLocal(p))
        .map(([name]) => name)
        .sort();
}

/** Model names for the list of a provider: what it reported, then the configured one, no duplicates. */
export function modelChoices(catalog: LlmCatalog | undefined, configured: string): string[] {
    const names = [...(catalog?.models ?? [])];
    if (configured && !names.includes(configured)) {
        names.unshift(configured);
    }
    return [...new Set(names.filter(Boolean))];
}

/** How a row of the connection check reads. */
export type CheckState = 'ok' | 'unverified' | 'failed';

export function checkState(check: LlmCheck): CheckState {
    if (!check.ok) {
        return 'failed';
    }
    return check.note ? 'unverified' : 'ok';
}

/** The check results by provider id. */
export function checksById(checks: LlmCheck[]): Map<string, LlmCheck> {
    return new Map(checks.map((c) => [c.id, c]));
}

/** The agent CLIs `brok setup llm --cli` accepts. */
export const AGENT_CLIS = ['claude', 'codex', 'gemini', 'qwen'] as const;

/** A valid provider name for `llm.providers`. */
export function validProviderName(name: string): boolean {
    return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name) && name.length <= 64;
}
