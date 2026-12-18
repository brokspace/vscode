// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * Engineering knowledge as brok reports it (evidence, decisions, review,
 * Context Packs): the arguments of its commands and what is shown before a
 * confirmation. brok decides what is stale, moved or missing; nothing here
 * does. Memory, decision and pack text come from repositories and agents, so
 * it is only ever written out as plain text.
 */

import type { ContextPack, InstalledPocket, Memory, Signal } from './protocol';

type Translate = (text: string, ...args: (string | number)[]) => string;

/** What the installed brok can do: the commands are newer than brok 0.23.0, which has none of them. */
export interface Features {
    decisions: boolean;
    review: boolean;
    pack: boolean;
}

export const NO_FEATURES: Features = { decisions: false, review: false, pack: false };

export const MEMORY_SCOPES = ['private', 'shared', 'global', 'obsidian'];

/** The most characters of a task passed to `brok pack`. */
export const MAX_TASK_CHARS = 2000;

/**
 * An id or a reference that may go to brok as an argument: never one that
 * reads as an option, or that carries control characters.
 */
export function safeRef(value: unknown): string {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused.
    if (typeof value !== 'string' || !value || value.length > 400 || value.startsWith('-') || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new Error(`refusing the id ${JSON.stringify(value)?.slice(0, 80)}`);
    }
    return value;
}

export function safeScope(value: unknown): string {
    if (typeof value !== 'string' || !MEMORY_SCOPES.includes(value)) {
        throw new Error(`unknown memory scope ${JSON.stringify(value)?.slice(0, 40)}`);
    }
    return value;
}

export function showArgs(scope: string, id: string): string[] {
    return ['memory', 'show', '--json', `--scope=${safeScope(scope)}`, '--', safeRef(id)];
}

export function confirmArgs(scope: string, id: string): string[] {
    return ['memory', 'confirm', '--yes', '--json', `--scope=${safeScope(scope)}`, '--', safeRef(id)];
}

/** Only the kinds of signal that were shown are dismissed. */
export function dismissArgs(scope: string, id: string, kinds: string[]): string[] {
    if (!kinds.length) {
        throw new Error('nothing to dismiss');
    }
    const signals = kinds.map((kind) => `--signal=${safeRef(kind)}`);
    return ['memory', 'dismiss', '--yes', `--scope=${safeScope(scope)}`, ...signals, '--', safeRef(id)];
}

export function decisionListArgs(query: string): string[] {
    const words = query.trim().slice(0, MAX_TASK_CHARS);
    return words ? ['memory', 'decisions', 'search', '--json', '-n', '50', '--', words] : ['memory', 'decisions', 'list', '--json'];
}

export function decisionShowArgs(ref: string): string[] {
    return ['memory', 'decisions', 'show', '--json', '--', safeRef(ref)];
}

export function packArgs(task: string, maxBytes: number, engine?: PackEngine): string[] {
    return [
        'pack',
        '--json',
        `--max-bytes=${maxBytes}`,
        ...(engine ? [`--engine=${engine}`] : []),
        '--',
        task.trim().slice(0, MAX_TASK_CHARS),
    ];
}

/** How `brok pack` picks code: `lexical` (words and names) or `graph` (also imports, tests, co-changes). */
export type PackEngine = 'lexical' | 'graph';

/** A brok older than `brok pack --engine` refuses the option: the caller then falls back to the default pack. */
export function engineUnsupported(error: unknown): boolean {
    const text = error instanceof Error ? error.message : String(error);
    return /unexpected argument '--engine|unrecognized option.*--engine|invalid value .* for '--engine/.test(text);
}

/** The pockets of `brok shard list --json` (schema 1): every installed pocket, active or not, with why and its sources. */
export function readShardPockets(stdout: string): InstalledPocket[] {
    const list = JSON.parse(stdout) as { schema?: number; shards?: { name?: string; pockets?: unknown[] }[] };
    if (list?.schema !== 1 || !Array.isArray(list.shards)) {
        throw new Error('brok shard list printed a list this version of the extension cannot read');
    }
    const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : []);
    return list.shards.flatMap((shard) =>
        (shard.pockets ?? []).flatMap((raw) => {
            const pocket = raw as { name?: unknown; active?: unknown; reasons?: unknown; sources?: unknown };
            if (typeof shard.name !== 'string' || typeof pocket.name !== 'string') {
                return [];
            }
            return [
                {
                    name: `${shard.name}/${pocket.name}`,
                    active: pocket.active === true,
                    reasons: strings(pocket.reasons),
                    sources: strings(pocket.sources),
                },
            ];
        }),
    );
}

/** A pack this extension understands: `schema` changes when a field is removed or changes meaning. */
export function readPack(stdout: string): ContextPack {
    const pack = JSON.parse(stdout) as ContextPack;
    if (pack?.schema !== 1 || typeof pack.text !== 'string' || !pack.text.trim()) {
        throw new Error('brok pack printed a pack this version of the extension cannot read');
    }
    return pack;
}

/** `brok memory dismiss` never removes what superseded a memory or what its file states. */
export function dismissible(signals: Signal[] | undefined): string[] {
    return [...new Set((signals ?? []).map((signal) => signal.kind).filter((kind) => kind !== 'superseded' && kind !== 'marked'))];
}

/** Whether confirming says something: an agent's suggestion, or a memory brok asks the person to look at. */
export function confirmable(memory: { kind?: string; standing?: string; status?: string; signals?: Signal[] }): boolean {
    return (
        memory.kind !== 'session' &&
        (memory.standing === 'suggestion' ||
            memory.status === 'needs-review' ||
            memory.status === 'stale' ||
            dismissible(memory.signals).length > 0)
    );
}

/**
 * Everything about a memory that a confirmation or a dismissal covers. Read
 * again just before the call: when it differs from what was shown, nothing
 * is done.
 */
export function snapshot(memory: Memory): string {
    return JSON.stringify([
        memory.id,
        memory.scope,
        memory.path,
        memory.title,
        memory.kind,
        memory.tags,
        memory.body,
        memory.updated,
        memory.standing,
        memory.status,
        memory.supersedes ?? [],
        memory.superseded_by ?? [],
        memory.relates_to ?? [],
        (memory.evidence ?? []).map((e) => [e.type, e.target, e.fingerprint, e.state, e.path, e.changed]),
        (memory.signals ?? []).map((s) => [s.kind, s.status, s.reason, s.evidence]),
        memory.warnings ?? [],
    ]);
}

/** One line of untrusted text: it cannot start a line of its own and pass for ours. */
export function oneLine(text: unknown): string {
    return String(text ?? '')
        .replace(/[\s\u2028\u2029]+/g, ' ')
        .trim();
}

/** What a person reads before confirming: plain text, with the memory's own words on lines that start with `>`. */
export function confirmationText(memory: Memory, t: Translate): string {
    const lines = [
        t('You are about to confirm this memory: that it still holds.'),
        t('Read it, then answer the question at the top of the window. Closing it confirms nothing.'),
        '',
        `${t('Title')}: ${oneLine(memory.title)}`,
        `${t('Kind')}: ${oneLine(memory.kind)}`,
        `${t('Scope')}: ${oneLine(memory.scope)}`,
        `${t('Standing')}: ${oneLine(memory.standing)}`,
        `${t('Status')}: ${oneLine(memory.status)}`,
        `${t('File')}: ${oneLine(memory.path)}`,
    ];
    if (memory.scope === 'shared') {
        lines.push('', t('This memory is shared: confirming edits its file, and your team sees that in the diff.'));
    }
    const section = (title: string, entries: string[]) => {
        if (entries.length) {
            lines.push('', title, ...entries.map((entry) => `  - ${entry}`));
        }
    };
    section(
        t('Why it is up for review'),
        (memory.signals ?? []).map((s) => oneLine(s.evidence ? `${s.reason} (${s.evidence})` : s.reason)),
    );
    section(
        t('What it is about (confirming accepts what changed)'),
        (memory.evidence ?? []).map((e) => {
            const found = [e.state, e.changed ? t('changed') : undefined, e.state === 'moved' ? e.path : undefined, e.detail]
                .filter(Boolean)
                .join(', ');
            return oneLine(`${e.type}:${e.target}${found ? ` [${found}]` : ''}`);
        }),
    );
    section(t('Replaces (confirming this memory retires them)'), (memory.supersedes ?? []).map(oneLine));
    section(t('Replaced by'), (memory.superseded_by ?? []).map(oneLine));
    section(t('Problems in the file'), (memory.warnings ?? []).map(oneLine));
    // An editor stops drawing a very long line: none is left long enough to hide its end.
    const body = (memory.body ?? '').split(/\r\n|[\r\n\u2028\u2029]/).flatMap((line) => line.match(/.{1,500}/gu) ?? ['']);
    lines.push('', t('Text of the memory'), ...body.map((line) => `> ${line}`), '');
    return lines.join('\n');
}

/**
 * Text for a notification, which VS Code reads `[label](link)` in as a link,
 * commands included: broken apart, so brok's or a repository's words never
 * become a button.
 */
export function notificationText(text: unknown): string {
    return oneLine(text).replace(/\]\(/g, '] (').slice(0, 600);
}
