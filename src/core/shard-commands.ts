// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * `#shard` in the message box: runs a Quick Skill an installed shard ships,
 * like `/skill`, on a model chosen for that run. Shards react to events and
 * brok has no command that runs one, so what can be run is their skills. What
 * is listed comes from `brok skill list --json` (the skill brok would run for
 * a name, so a workspace skill that overrides a shard's is not listed under the
 * shard) and `brok config`. No Node or VS Code imports: the webviews bundle it.
 */

import { providerKind } from './models';
import type { BrokConfig, SkillInfo } from './protocol';
import { type Destination, modelDestination, providerHost } from './shard-models';

/** The shard that ships with brok and answers questions: it is not something to run. */
export const SYSTEM_SHARD = 'brok-agent';

/** The first brok that starts an agent CLI in an empty folder, outside the repository, with its tools off. */
export const SAFE_CLI_BROK_VERSION = '0.23.0';

export interface RunnableShard {
    name: string;
    description: string;
    skills: { name: string; description: string }[];
}

/** A model a run can be given: an entry of `llm.providers`. */
export interface RunAgent {
    name: string;
    model: string;
    /** Where what is sent goes. */
    where: Destination;
    /** The server of an API, or the program of an agent CLI. */
    target: string;
    /** An agent CLI with a brok that does not keep it away from the repository. */
    blocked?: boolean;
}

export interface ShardCatalog {
    shards: RunnableShard[];
    agents: RunAgent[];
    /** `llm.default`, when it names one of `agents`. */
    defaultAgent?: string;
}

/**
 * The installed, enabled shards that ship at least one Quick Skill, with
 * those skills; never brok's own system shard.
 */
export function runnableShards(
    skills: readonly SkillInfo[],
    config: Pick<BrokConfig, 'shards'> | undefined,
    installed: readonly { name: string; description: string; state: string; source?: string | null }[] = [],
): RunnableShard[] {
    const settings = config?.shards ?? {};
    const found = new Map<string, RunnableShard>();
    for (const skill of skills) {
        const name = /^shard:(.+)$/.exec(skill.source)?.[1];
        const shard = installed.find((item) => item.name === name);
        if (!name || name === SYSTEM_SHARD || shard?.source === 'builtin' || settings[name]?.enabled === false) {
            continue;
        }
        let entry = found.get(name);
        if (!entry) {
            entry = { name, description: shard?.description ?? '', skills: [] };
            found.set(name, entry);
        }
        entry.skills.push({ name: skill.name, description: skill.description });
    }
    return [...found.values()]
        .map((shard) => ({ ...shard, skills: shard.skills.sort((a, b) => a.name.localeCompare(b.name)) }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** The providers of `llm.providers`, the default first. `safeClis` is false for a brok before `SAFE_CLI_BROK_VERSION`. */
export function runAgents(config: BrokConfig, safeClis: boolean): RunAgent[] {
    const first = config.llm.default;
    return Object.entries(config.llm.providers ?? {})
        .sort(([a], [b]) => Number(b === first) - Number(a === first) || a.localeCompare(b))
        .map(([name, provider]) => {
            const cli = providerKind(provider) === 'cli';
            return {
                name,
                model: provider.model ?? '',
                where: modelDestination(provider),
                target: cli ? (provider.command ?? name) : providerHost(provider),
                blocked: cli && !safeClis ? true : undefined,
            };
        });
}

export type ShardCommand =
    | { kind: 'run'; shard: RunnableShard; skill: string; input: string }
    /** The shard ships several skills and none was named. */
    | { kind: 'choose'; shard: RunnableShard }
    | { kind: 'unknown-skill'; shard: RunnableShard; word: string };

/** A message that may name a shard: `#` and a letter at once. A heading (`# Title`) and `#12` are not it. */
export function mayNameShard(text: string): boolean {
    return /^\s*#[a-z]/.test(text);
}

/**
 * `#shard task`, `#shard/skill task`. Only the exact name of a shard in
 * `shards` makes a command: any other text starting with `#` is sent as
 * written, and so is `\#shard`.
 */
export function parseShardCommand(text: string, shards: readonly RunnableShard[]): ShardCommand | undefined {
    const match = /^#([a-z][a-z0-9-]*)(\/[^\s]*)?(?:\s+([\s\S]*))?$/.exec(text.trim());
    const shard = match && shards.find((item) => item.name === match[1]);
    if (!match || !shard) {
        return undefined;
    }
    const word = match[2]?.slice(1);
    const input = (match[3] ?? '').trim();
    if (word) {
        return shard.skills.some((skill) => skill.name === word)
            ? { kind: 'run', shard, skill: word, input }
            : { kind: 'unknown-skill', shard, word };
    }
    const only = shard.skills.length === 1 ? shard.skills[0] : undefined;
    return only && match[2] === undefined ? { kind: 'run', shard, skill: only.name, input } : { kind: 'choose', shard };
}

export interface ShardSuggestion {
    insert: string;
    /** More is typed after `insert`. */
    args: boolean;
    label: string;
    /** The skill's description, or the shard's. */
    description: string;
    /** For a shard with several skills: how many. */
    count?: number;
}

/** Why the popup suggests nothing for a `#` draft, or what to type next. */
export type ShardNote = 'loading' | 'failed' | 'none-installed' | 'no-shard' | 'no-skill' | 'pick-skill' | 'task';

/**
 * What the popup shows for a draft that starts with `#`: shards while the name
 * is typed, then the skills of the shard. `catalog` is `undefined` while it has
 * not arrived. Nothing for ordinary text.
 */
export function shardPopup(
    draft: string,
    catalog: Pick<ShardCatalog, 'shards'> | undefined,
    failed: boolean,
): { entries: ShardSuggestion[]; note?: ShardNote } {
    const nothing = { entries: [] };
    // `#`, `#na`, `#name/sk` and `#name ` followed by anything, on one line.
    const match = /^#(?:([a-z][a-z0-9-]*)(\/[a-z0-9-]*)?)?(\s[^\n]*)?$/i.exec(draft);
    if (!match || (!match[1] && match[3] !== undefined)) {
        return nothing;
    }
    const [, name = '', slash, rest] = match;
    const typingName = slash === undefined && rest === undefined;
    if (!catalog) {
        return typingName || slash !== undefined ? { entries: [], note: failed ? 'failed' : 'loading' } : nothing;
    }
    if (typingName) {
        const entries = catalog.shards
            .filter((shard) => shard.name.startsWith(name.toLowerCase()))
            .map((shard) => {
                const several = shard.skills.length > 1;
                return {
                    insert: several ? `#${shard.name}/` : `#${shard.name} `,
                    args: true,
                    label: `#${shard.name}`,
                    description: (several ? shard.description : shard.skills[0]?.description) ?? '',
                    count: several ? shard.skills.length : undefined,
                };
            });
        if (entries.length) {
            return { entries };
        }
        return { entries, note: catalog.shards.length ? 'no-shard' : 'none-installed' };
    }
    const shard = catalog.shards.find((item) => item.name === name);
    if (!shard) {
        return nothing;
    }
    const skills = (prefix: string) =>
        shard.skills
            .filter((skill) => skill.name.startsWith(prefix))
            .map((skill) => ({
                insert: `#${shard.name}/${skill.name} `,
                args: true,
                label: `#${shard.name}/${skill.name}`,
                description: skill.description,
            }));
    if (rest === undefined) {
        const word = (slash ?? '').slice(1);
        const entries = skills(word);
        return entries.length ? { entries } : { entries, note: 'no-skill' };
    }
    const named = slash !== undefined && shard.skills.some((skill) => `/${skill.name}` === slash);
    const single = slash === undefined && shard.skills.length === 1;
    if (named || single) {
        return rest.trim() ? nothing : { entries: [], note: 'task' };
    }
    if (slash !== undefined) {
        return { entries: [], note: 'no-skill' };
    }
    return rest.trim() ? { entries: [], note: 'pick-skill' } : { entries: skills('') };
}
