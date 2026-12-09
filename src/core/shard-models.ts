// Brokspace for VS Code. SPDX-License-Identifier: MIT

// The model list of a shard's picker (Settings > Coding agents > Shards):
// every model of every provider, from `brok llm models --json` and
// `brok setup llm --detect --json`. A model with no entry in `llm.providers`
// gets one when it is picked, as a copy of its provider's connection. No
// `vscode` or Node imports here: the settings webview bundles this file too.

import { cliNameTaken, isAgentCli, isLocal, providerKind, recommendedDefault, validProviderName } from './models';
import type { BrokConfig, DetectedCli, LlmCatalog, LlmProvider } from './protocol';

/**
 * Where the questions answered by a model go. `cloud`: a model that a server
 * on this machine runs elsewhere (Ollama's `-cloud` models).
 */
export type Destination = 'local' | 'cli' | 'cloud' | 'remote';

export function modelDestination(provider: LlmProvider, model: string = provider.model): Destination {
    if (providerKind(provider) === 'cli') {
        return 'cli';
    }
    if (!isLocal(provider)) {
        return 'remote';
    }
    return /[:-]cloud$/i.test(model ?? '') ? 'cloud' : 'local';
}

/** The host of an API provider, as a confirmation names it. */
export function providerHost(provider: LlmProvider): string {
    try {
        return new URL(provider.base_url).host || provider.base_url;
    } catch {
        return provider.base_url;
    }
}

/**
 * Everything of a provider that decides where a question goes and with which
 * credentials: entries that share it are one provider with several models, and
 * `brok trust` approves them together.
 */
export function connectionKey(provider: LlmProvider): string {
    return JSON.stringify(
        providerKind(provider) === 'cli'
            ? ['cli', provider.command ?? '', provider.path ?? '', provider.args ?? []]
            : ['api', provider.base_url ?? '', provider.api_key_env ?? '', provider.api_key_secret ?? ''],
    );
}

/** Two spellings of one model: a CLI's `default` is no model, a server's `:latest` is implied. */
export function sameModel(provider: LlmProvider, a: string, b: string): boolean {
    const plain = (model: string) =>
        providerKind(provider) === 'cli' ? (model === 'default' ? '' : model) : model.replace(/:latest$/, '');
    return plain(a ?? '') === plain(b ?? '');
}

/** A server lists these beside its chat models, and none of them answers a question. */
function answersQuestions(model: string): boolean {
    return !/embed|rerank/i.test(model);
}

/** A part of a provider name: what `llm.providers.<name>` and `config set` take. */
function slug(text: string): string {
    return text.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '');
}

/** A new provider name for `model`, never one that is taken. */
export function newProviderName(providers: Record<string, LlmProvider>, stem: string, model: string): string {
    const wanted = [slug(stem) || 'model', slug(model || 'default')].filter(Boolean).join('-');
    for (let n = 1; ; n++) {
        const suffix = n === 1 ? '' : `-${n}`;
        const name = `${wanted.slice(0, 64 - suffix.length).replace(/-+$/, '')}${suffix}`;
        if (validProviderName(name) && !Object.hasOwn(providers, name)) {
            return name;
        }
    }
}

/** What the user picked, as the page showed it. */
export interface ShardModelPick {
    /** The entry of `llm.providers` that holds the model, when there is one. */
    entry?: string;
    /** The entry whose connection a new one copies; the CLI's id for one not added yet. */
    base: string;
    /** `connectionKey` of `base` as the page showed it; empty for a CLI not added yet. */
    connection: string;
    model: string;
}

export interface ShardModelOption {
    /** The `<option>` value: the entry's name, or `+…` for a model with no entry. */
    value: string;
    pick: ShardModelPick;
    where: Destination;
    /** An agent CLI brok detects that is not in AI Models: picking one adds it first. */
    addCli?: DetectedCli;
}

/** The models of one provider. */
export interface ShardModelGroup {
    /** `connectionKey`, or `+cli:<id>` for a CLI not added yet. */
    id: string;
    /** The entry its list is read through and new entries copy; the CLI's product name when not added yet. */
    name: string;
    /** Where its connection goes. */
    where: Exclude<Destination, 'cloud'>;
    /** `where: remote` and `local`: the server. */
    host?: string;
    /** `where: cli`: the program brok runs. */
    command?: string;
    detected?: DetectedCli;
    options: ShardModelOption[];
}

export interface ShardModelList {
    groups: ShardModelGroup[];
    /** Ollama when configured, otherwise the first model on this machine. */
    recommended?: string;
}

const NEW = '+';

function newOption(base: string, connection: string, model: string, where: Destination): ShardModelOption {
    return { value: `${NEW}${JSON.stringify([base, model])}`, pick: { base, connection, model }, where };
}

/** The entries of `llm.providers`, grouped by connection, each group with the entry it is read through. */
export function providerConnections(config: BrokConfig): { id: string; base: string; entries: string[] }[] {
    const byKey = new Map<string, string[]>();
    for (const [name, provider] of Object.entries(config.llm.providers ?? {})) {
        const key = connectionKey(provider);
        byKey.set(key, [...(byKey.get(key) ?? []), name]);
    }
    return [...byKey].map(([id, names]) => {
        const entries = names.sort((a, b) => a.localeCompare(b));
        // The default, else the shortest name: `ollama` rather than a model added from it.
        const base = entries.includes(config.llm.default)
            ? config.llm.default
            : [...entries].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
        return { id, base, entries };
    });
}

/**
 * Every model the picker offers. `catalogs` holds what `brok llm models` said
 * per connection: a provider with an error (unreachable, no key, waiting for
 * `brok trust`) or not read yet offers only the entries it already has.
 */
export function shardModelList(
    config: BrokConfig,
    catalogs: ReadonlyMap<string, LlmCatalog>,
    detected: readonly DetectedCli[],
): ShardModelList {
    const providers = config.llm.providers ?? {};
    const recommended = recommendedDefault(
        Object.fromEntries(Object.entries(providers).filter(([, p]) => modelDestination(p) === 'local')),
    );

    const groups = providerConnections(config).map(({ id, base, entries }): ShardModelGroup => {
        const provider = providers[base];
        const cli = providerKind(provider) === 'cli';
        const options: ShardModelOption[] = entries.map((name) => ({
            value: name,
            pick: { entry: name, base: name, connection: id, model: providers[name].model ?? '' },
            where: modelDestination(providers[name]),
        }));
        const catalog = catalogs.get(id);
        if (catalog && !catalog.error) {
            for (const model of cli ? ['', ...catalog.models] : catalog.models) {
                // A CLI takes the name as an argument: one that reads as an option is not a model.
                const offered = cli ? !model.startsWith('-') : model !== '' && answersQuestions(model);
                if (offered && !options.some((o) => sameModel(provider, o.pick.model, model))) {
                    options.push(newOption(base, id, model, modelDestination(provider, model)));
                }
            }
        }
        return {
            id,
            name: base,
            where: cli ? 'cli' : isLocal(provider) ? 'local' : 'remote',
            ...(cli ? { command: provider.command } : { host: providerHost(provider) }),
            options,
        };
    });
    const rank = { local: 0, cli: 1, remote: 2 };
    const first = (group: ShardModelGroup) => Number(group.options.some((o) => o.value === recommended));
    groups.sort((a, b) => first(b) - first(a) || rank[a.where] - rank[b.where] || a.name.localeCompare(b.name));

    // Adding one keeps the current default. With no default to keep, brok would make the CLI the default.
    const commands = new Set(
        Object.values(providers)
            .filter((p) => providerKind(p) === 'cli')
            .map((p) => p.command),
    );
    if (Object.hasOwn(providers, config.llm.default)) {
        for (const cli of detected) {
            if (isAgentCli(cli.id) && !commands.has(cli.id) && !cliNameTaken(config, cli.id)) {
                groups.push({
                    id: `${NEW}cli:${cli.id}`,
                    name: cli.name,
                    where: 'cli',
                    command: cli.id,
                    detected: cli,
                    options: ['', ...(cli.models ?? []).filter(Boolean)].map((model) => ({
                        ...newOption(cli.id, '', model, 'cli'),
                        addCli: cli,
                    })),
                });
            }
        }
    }
    return { groups, recommended };
}

/** The options whose model, entry or provider contains `query`; `keep` stays whatever the query is. */
export function filterShardModels(groups: readonly ShardModelGroup[], query: string, keep: string): ShardModelGroup[] {
    const q = query.trim().toLowerCase();
    if (!q) {
        return [...groups];
    }
    return groups
        .map((group) => ({
            ...group,
            options: group.options.filter(
                (o) => o.value === keep || [o.pick.model, o.pick.base, group.name].some((s) => s.toLowerCase().includes(q)),
            ),
        }))
        .filter((group) => group.options.length > 0);
}

/**
 * What to write for a pick, from `brok.yml` as it is now: the entry to name
 * for the shard and, when there is none yet, the one to add. An existing entry
 * is never changed. `undefined` when `brok.yml` no longer matches what the
 * page showed.
 */
export function planShardModel(config: BrokConfig, pick: ShardModelPick): { name: string; add?: LlmProvider } | undefined {
    const providers = config.llm.providers ?? {};
    const base = Object.hasOwn(providers, pick.base) ? providers[pick.base] : undefined;
    if (!base || connectionKey(base) !== pick.connection) {
        return undefined;
    }
    if (pick.entry) {
        return sameModel(base, base.model ?? '', pick.model) ? { name: pick.entry } : undefined;
    }
    const existing = Object.keys(providers).find(
        (name) => connectionKey(providers[name]) === pick.connection && sameModel(base, providers[name].model ?? '', pick.model),
    );
    if (existing) {
        return { name: existing };
    }
    // The connection and its sampling settings; the prompt budget was of the other model.
    const { max_input_tokens: _budget, ...connection } = base;
    const stem = providerKind(base) === 'cli' ? (base.command ?? pick.base) : pick.base;
    return { name: newProviderName(providers, stem, pick.model), add: { ...connection, model: pick.model } };
}
