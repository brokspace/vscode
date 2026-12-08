// Brokspace for VS Code. SPDX-License-Identifier: MIT

// AI Models settings: CLI-based and API-based providers, their model lists,
// the connection check and the default, from brok's JSON output only
// (`brok llm models|check --json`, `brok setup llm --detect --json`). No
// `vscode` imports here: the settings webview bundles this file too.

import type { BrokConfig, LlmCatalog, LlmCheck, LlmProvider, StatusLlm } from './protocol';

/** The roles `llm.roles` accepts (brok ADR 0022). */
export const LLM_ROLES = ['primary', 'planner', 'reviewer', 'synthesizer'] as const;
export type LlmRole = (typeof LLM_ROLES)[number];

/** How brok reaches a provider: an agent CLI it starts, or an OpenAI-compatible API. */
export function providerKind(provider: LlmProvider): 'cli' | 'api' {
    return provider.kind === 'cli' ? 'cli' : 'api';
}

/**
 * `brok setup llm --cli` names the provider after the CLI: adding one would
 * replace whatever provider already has that name, an API one included.
 */
export function cliNameTaken(config: BrokConfig, command: string): boolean {
    return Object.hasOwn(config.llm.providers, command);
}

/**
 * A host on this machine: `localhost` or a loopback address. The rule of
 * brok's `runs_here` (`0.0.0.0` is not one); brok validates `llm.fallback`
 * with it.
 */
function isLoopbackHost(hostname: string): boolean {
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost' || host === '::1') {
        return true;
    }
    const octets = host.split('.');
    return octets.length === 4 && octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255) && Number(octets[0]) === 127;
}

/**
 * A provider on this machine: an API on a loopback address. Agent CLIs send
 * the question to their vendor, so they are never local.
 */
export function isLocal(provider: LlmProvider): boolean {
    if (providerKind(provider) === 'cli') {
        return false;
    }
    try {
        return isLoopbackHost(new URL(provider.base_url).hostname);
    } catch {
        return false;
    }
}

/**
 * What names the model that answers: its model name, or, for an agent CLI
 * that runs with its own default model (`brok status` reports an empty
 * `llm.model`), the provider. `undefined` when no model is set up (brok
 * reports no model at all), so the extension still tells an agent CLI from
 * "index only".
 */
export function llmName(llm: StatusLlm | undefined): string | undefined {
    if (!llm) {
        return undefined;
    }
    if (llm.model) {
        return llm.model;
    }
    return llm.model === '' && llm.provider && llm.provider !== 'none' ? llm.provider : undefined;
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

/** `llm.fallback` as brok.yml holds it, one name or several, as the names in order. */
export function fallbackList(config: BrokConfig): string[] {
    const written = config.llm.fallback;
    return (Array.isArray(written) ? written : [written]).filter((name): name is string => !!name);
}

/**
 * What to write back: nothing for no fallback, one name as a name (every brok
 * reads that), and a list only for several.
 */
export function fallbackValue(names: string[]): string | string[] | undefined {
    return names.length > 1 ? names : names[0];
}

/** `names` with the one at `index` asked one place earlier. */
export function movedUp(names: string[], index: number): string[] {
    const moved = [...names];
    if (index > 0 && index < moved.length) {
        moved.splice(index - 1, 0, ...moved.splice(index, 1));
    }
    return moved;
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
    // An agent CLI is only found, never started: its login stays unverified.
    return check.kind === 'cli' ? 'unverified' : 'ok';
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

/** Arguments of each agent CLI's own login command, after the program (the commands `brok setup llm --detect` reports). */
const CLI_LOGIN_ARGS: Record<(typeof AGENT_CLIS)[number], string[]> = { claude: [], codex: ['login'], gemini: [], qwen: [] };

export function isAgentCli(command: string | undefined): command is (typeof AGENT_CLIS)[number] {
    return !!command && (AGENT_CLIS as readonly string[]).includes(command);
}

/** What a terminal runs to log in to a configured agent CLI. */
export interface LoginCommand {
    /** The CLI's product name is the provider's; the terminal is named after the provider. */
    provider: string;
    /** The executable: the provider's `path`, or the bare command on PATH. */
    program: string;
    args: string[];
    /** The provider has a `path`: it may be a folder holding the CLI. */
    pinned: boolean;
}

/**
 * The login command of the configured provider `provider`, built from the
 * configuration and a fixed table, never from text a webview sent. `undefined`
 * when the name is not an agent CLI provider.
 */
export function loginCommand(config: BrokConfig, provider: string): LoginCommand | undefined {
    const entry = Object.hasOwn(config.llm.providers, provider) ? config.llm.providers[provider] : undefined;
    if (!entry || providerKind(entry) !== 'cli' || !isAgentCli(entry.command)) {
        return undefined;
    }
    return { provider, program: entry.path || entry.command, args: CLI_LOGIN_ARGS[entry.command], pinned: !!entry.path };
}

/**
 * Whether the host may hand `path` to brok as an agent CLI's location: one the
 * user picked in the file dialog, or one a provider already names. Anything
 * else came from a webview message alone.
 */
export function knownCliPath(path: string, chosen: ReadonlySet<string>, config: BrokConfig | undefined): boolean {
    return chosen.has(path) || Object.values(config?.llm.providers ?? {}).some((p) => providerKind(p) === 'cli' && p.path === path);
}
