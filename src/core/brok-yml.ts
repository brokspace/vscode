// Brokspace for VS Code. SPDX-License-Identifier: MIT

// What `brok.yml` needs beyond its JSON Schema: values only this file or this
// machine knows (provider names, models, shards), and references the schema
// cannot check. No `vscode` imports: unit-tested with `node:test`.

import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { AGENT_CLIS, isLocal, LLM_ROLES, providerKind } from './models';
import type { LlmProvider } from './protocol';

/** Where the cursor is in a `brok.yml`. */
export interface Cursor {
    /** The keys down to the value being typed, or, for a key, to the map it goes in. List items add nothing. */
    path: string[];
    at: 'key' | 'value';
    /** Columns of the word being typed on its line: what a completion replaces. */
    start: number;
    end: number;
    /** What the list or the map around the cursor already holds, without the word being typed. */
    taken: string[];
}

interface Line {
    indent: number;
    /** Column after the indent and any `- `. */
    column: number;
    dashed: boolean;
    key?: string;
    /** What follows `key:` or the `- `, without a comment. */
    value: string;
}

function parseLine(text: string): Line | undefined {
    const [, spaces = '', dashes = '', rest = ''] = /^( *)((?:-(?: +|$))*)(.*)$/.exec(text) ?? [];
    const content = withoutComment(rest).trimEnd();
    if (!content && !dashes) {
        return undefined;
    }
    const pair = /^(.*?):(?:\s+|$)(.*)$/.exec(content);
    const isKey = pair && !/^[[{]/.test(content);
    return {
        indent: spaces.length,
        column: spaces.length + dashes.length,
        dashed: dashes.length > 0,
        key: isKey ? unquote(pair[1] ?? '') : undefined,
        value: isKey ? (pair[2] ?? '') : content,
    };
}

/** Where a `#` starts a comment: after a space or at the start, and not inside quotes. */
function commentStart(text: string): number {
    let quote = '';
    for (let i = 0; i < text.length; i++) {
        const c = text[i] as string;
        if (quote) {
            quote = c === quote ? '' : quote;
        } else if ((c === '"' || c === "'") && /(^|[\s[{,:])$/.test(text.slice(0, i))) {
            quote = c;
        } else if (c === '#' && (i === 0 || /\s/.test(text[i - 1] as string))) {
            return i;
        }
    }
    return -1;
}

function withoutComment(text: string): string {
    const at = commentStart(text);
    return at < 0 ? text : text.slice(0, at);
}

function unquote(text: string): string {
    return text.trim().replace(/^(["'])(.*)\1$/, '$2');
}

/** The keys above an entry at `column` (a list item when `dashed`), outermost first; `undefined` inside block text. */
function parents(lines: string[], from: number, column: number, dashed: boolean): string[] | undefined {
    const path: string[] = [];
    let depth = column;
    let item = dashed;
    for (let i = from - 1; i >= 0 && (depth > 0 || item); i--) {
        const line = parseLine(lines[i] as string);
        if (!line) {
            continue;
        }
        // A list may sit at the same column as its key.
        const above = item ? line.column <= depth && !(line.dashed && line.indent >= depth) : line.column < depth;
        if (!above) {
            continue;
        }
        if (line.key !== undefined && /^[|>]/.test(line.value)) {
            return undefined;
        }
        if (line.key !== undefined && !line.value) {
            path.unshift(line.key);
            depth = line.dashed ? line.indent : line.column;
            item = line.dashed;
        }
    }
    return path;
}

/** The items of a block list, or the keys of a map, around `index`. */
function around(lines: string[], index: number, column: number, list: boolean): string[] {
    const found: string[] = [];
    for (const step of [-1, 1]) {
        for (let i = index + step; i >= 0 && i < lines.length; i += step) {
            const line = parseLine(lines[i] as string);
            if (!line) {
                continue;
            }
            if (list) {
                if (!line.dashed || line.column !== column) {
                    break;
                }
                found.push(unquote(line.value));
            } else if (line.column < column) {
                break;
            } else if (line.column === column && line.key !== undefined) {
                found.push(line.key);
            }
        }
    }
    return found;
}

/** The word under the cursor within `text`, bounded by the characters of `stop`. */
function word(text: string, column: number, stop: RegExp): [number, number] {
    let start = column;
    while (start > 0 && !stop.test(text[start - 1] as string)) {
        start--;
    }
    let end = column;
    while (end < text.length && !stop.test(text[end] as string)) {
        end++;
    }
    return [start, end];
}

export function cursorAt(lines: string[], index: number, column: number): Cursor | undefined {
    const text = lines[index] ?? '';
    const comment = commentStart(text);
    if (comment >= 0 && column > comment) {
        return undefined;
    }
    const before = text.slice(0, column);
    const [, spaces = '', dashes = '', typed = ''] = /^( *)((?:-(?: +|$))*)(.*)$/.exec(before) ?? [];
    const col = spaces.length + dashes.length;
    const dashed = dashes.length > 0;
    const above = parents(lines, index, col, dashed);
    if (!above) {
        return undefined;
    }
    const pair = /^([^[{]*?):\s+(.*)$/.exec(typed);
    if (pair) {
        const key = unquote(pair[1] ?? '');
        const value = pair[2] ?? '';
        const path = [...above, key];
        if (value.startsWith('{')) {
            const segment = value.slice(Math.max(value.lastIndexOf('{'), value.lastIndexOf(',')) + 1);
            const inner = /^\s*([^:]+):\s+(.*)$/.exec(segment);
            const [start, end] = word(text, column, /[\s{},]/);
            return inner && !/\S\s/.test(inner[2] ?? '')
                ? { path: [...path, unquote(inner[1] ?? '')], at: 'value', start, end, taken: [] }
                : undefined;
        }
        if (value.startsWith('[')) {
            const [start, end] = word(text, column, /[\s[\],]/);
            const open = before.lastIndexOf('[');
            const close = text.indexOf(']', open);
            if (close >= 0 && column > close) {
                return undefined;
            }
            const rest = `${text.slice(open + 1, start)},${text.slice(end, close < 0 ? undefined : close)}`;
            return { path, at: 'value', start, end, taken: rest.split(',').map(unquote).filter(Boolean) };
        }
        // One word, which may be followed by a comment.
        if (/\S\s/.test(value)) {
            return undefined;
        }
        const [start, end] = word(text, column, /\s/);
        return { path, at: 'value', start, end, taken: [] };
    }
    // `key:` with no space yet: a value inserted here would not be YAML.
    if (/:$/.test(typed) || /\S\s/.test(typed) || /^[[{]/.test(typed)) {
        return undefined;
    }
    const [start, end] = word(text, column, /[\s:]/);
    if (dashed) {
        return { path: above, at: 'value', start, end, taken: around(lines, index, col, true) };
    }
    return { path: above, at: 'key', start, end, taken: around(lines, index, col, false) };
}

/** The providers of this text, as far as it can be read: it is often half typed. */
export function providersIn(text: string): Record<string, LlmProvider> {
    const providers: Record<string, LlmProvider> = {};
    try {
        const config = parseDocument(text, { uniqueKeys: false }).toJS() as { llm?: { providers?: unknown } } | null;
        const entries = config?.llm?.providers;
        for (const [name, value] of Object.entries(typeof entries === 'object' && entries ? entries : {})) {
            const entry = (typeof value === 'object' && value ? value : {}) as Record<string, unknown>;
            const field = (key: string): string => (typeof entry[key] === 'string' ? (entry[key] as string) : '');
            providers[name] = {
                kind: field('kind') === 'cli' ? 'cli' : undefined,
                base_url: field('base_url'),
                model: field('model'),
                command: field('command') || undefined,
            };
        }
    } catch {
        // Nothing to offer from a text that cannot be read.
    }
    return providers;
}

export interface Suggestion {
    value: string;
    /** What it is, for the line beside it. */
    source: 'provider' | 'local' | 'cli' | 'model' | 'shard' | 'role' | 'schema';
}

/** The provider whose `model` is being typed. */
export function modelOf(cursor: Cursor): string | undefined {
    const [llm, providers, name, key] = cursor.path;
    return cursor.at === 'value' && cursor.path.length === 4 && llm === 'llm' && providers === 'providers' && key === 'model'
        ? name
        : undefined;
}

/** Values and keys the JSON Schema cannot list: provider names, agent CLIs, roles and installed shards. */
export function suggestions(cursor: Cursor, text: string, shards: string[]): Suggestion[] {
    const path = cursor.path.join('.');
    const free = (values: string[], source: Suggestion['source']): Suggestion[] =>
        values.filter((value) => !cursor.taken.includes(value)).map((value) => ({ value, source }));
    if (cursor.at === 'key') {
        if (path === 'shards') {
            return free(shards, 'shard');
        }
        return path === 'llm.roles' ? free([...LLM_ROLES], 'role') : [];
    }
    if (path === 'llm.default' || /^llm\.roles\.[^.]+$/.test(path)) {
        return free(Object.keys(providersIn(text)), 'provider');
    }
    if (path === 'llm.fallback') {
        const local = Object.entries(providersIn(text)).filter(([, provider]) => isLocal(provider));
        return free(
            local.map(([name]) => name),
            'local',
        );
    }
    const [llm, providers, , key] = cursor.path;
    if (cursor.path.length === 4 && llm === 'llm' && providers === 'providers' && key === 'command') {
        return free([...AGENT_CLIS], 'cli');
    }
    return [];
}

type Schema = {
    $ref?: string;
    $defs?: Record<string, Schema>;
    type?: string | string[];
    const?: unknown;
    enum?: unknown[];
    oneOf?: Schema[];
    anyOf?: Schema[];
    properties?: Record<string, Schema>;
    additionalProperties?: Schema | boolean;
    items?: Schema;
};

/**
 * The fixed values the schema allows at the cursor (enums and booleans), for
 * an editor without a YAML extension, which would offer them itself.
 */
export function schemaValues(cursor: Cursor, schema: object): Suggestion[] {
    if (cursor.at !== 'value') {
        return [];
    }
    const root = schema as Schema;
    /** Every shape a node can take, through references, alternatives and list items. */
    const shapes = (node: Schema): Schema[] => {
        if (node.$ref) {
            const target = root.$defs?.[node.$ref.replace('#/$defs/', '')];
            return target ? shapes(target) : [];
        }
        const alternatives = node.oneOf ?? node.anyOf;
        if (alternatives) {
            return alternatives.flatMap(shapes);
        }
        return node.items ? [node, ...shapes(node.items)] : [node];
    };
    let nodes = shapes(root);
    for (const key of cursor.path) {
        nodes = nodes.flatMap((node) => {
            const next = node.properties?.[key] ?? (typeof node.additionalProperties === 'object' ? node.additionalProperties : undefined);
            return next ? shapes(next) : [];
        });
    }
    const values = nodes.flatMap((node) => {
        const fixed = node.enum ?? (node.const === undefined ? [] : [node.const]);
        const boolean = [node.type].flat().includes('boolean') ? ['true', 'false'] : [];
        return [...fixed.map(String), ...boolean];
    });
    return [...new Set(values)].filter((value) => !cursor.taken.includes(value)).map((value) => ({ value, source: 'schema' }));
}

/** A value as YAML text: quoted when a plain scalar would read as something else. */
export function yamlScalar(value: string): string {
    return /^[A-Za-z0-9_./][A-Za-z0-9_.:/@+-]*$/.test(value) && !value.endsWith(':') ? value : JSON.stringify(value);
}

export type ProblemCode =
    | 'default-unknown'
    | 'fallback-unknown'
    | 'fallback-remote'
    | 'fallback-repeated'
    | 'role-unknown'
    | 'role-provider-unknown';

export interface ConfigProblem {
    code: ProblemCode;
    args: string[];
    /** Offsets in the text. */
    start: number;
    end: number;
}

/**
 * The references brok refuses and the schema cannot check. Nothing for a text
 * that is not YAML (the editor says that), or that leaves `llm.providers` to
 * brok's default.
 */
export function configProblems(text: string): ConfigProblem[] {
    const document = parseDocument(text);
    const map = document.errors.length ? undefined : document.getIn(['llm', 'providers']);
    if (!isMap(map) || !map.items.length) {
        return [];
    }
    const providers = providersIn(text);
    const problems: ConfigProblem[] = [];
    const add = (code: ProblemCode, node: unknown, ...args: string[]): void => {
        const range = isScalar(node) ? node.range : undefined;
        if (range) {
            problems.push({ code, args, start: range[0], end: range[1] });
        }
    };
    const name = (node: unknown): string | undefined => (isScalar(node) && typeof node.value === 'string' ? node.value : undefined);
    const listed = (value: string): boolean => Object.hasOwn(providers, value);

    const byDefault = document.getIn(['llm', 'default'], true);
    const chosen = name(byDefault);
    if (chosen !== undefined && !listed(chosen)) {
        add('default-unknown', byDefault, chosen);
    }

    const fallback = document.getIn(['llm', 'fallback'], true);
    const seen = new Set<string>();
    for (const node of isSeq(fallback) ? fallback.items : [fallback]) {
        const value = name(node);
        if (value === undefined) {
            continue;
        }
        const provider = providers[value];
        if (seen.has(value)) {
            add('fallback-repeated', node, value);
        } else if (!listed(value) || !provider) {
            add('fallback-unknown', node, value);
        } else if (providerKind(provider) === 'cli' || !isLocal(provider)) {
            add('fallback-remote', node, value);
        }
        seen.add(value);
    }

    const roles = document.getIn(['llm', 'roles']);
    for (const { key, value } of isMap(roles) ? roles.items : []) {
        const role = name(key) ?? '';
        const target = name(value);
        // `shard:<name>` is left to brok: whether it takes it depends on its version.
        if (!role.startsWith('shard:') && !(LLM_ROLES as readonly string[]).includes(role)) {
            add('role-unknown', key, role, LLM_ROLES.join(', '));
        } else if (target !== undefined && !listed(target)) {
            add('role-provider-unknown', value, role, target);
        }
    }
    return problems;
}
