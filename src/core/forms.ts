// Brokspace for VS Code. SPDX-License-Identifier: MIT

// The form engine behind Settings > Integrations and the search store: an
// integration is a plain description (fields with a type, a label, help, a
// default and a rule), and this turns it into values, problems, changes and the
// commands that write them. A description is data (JSON-able), so a connector
// shard's manifest can contribute one later without code. No `vscode` or Node
// imports: the webviews bundle it and `node:test` runs it.

import { checkEnvName, type EnvState } from './envname';
import type { StoreStatus } from './search-store';
import type { SyncOutcome, SyncStatus } from './sync';

/** `vscode.l10n.t`, or its stand-in in a test: the English text is the key. */
export type Translate = (text: string, ...args: (string | number)[]) => string;

export type Value = string | number | boolean | string[];
/** The value of each field, by field id. A text field that is empty is not set. */
export type Values = Record<string, Value | undefined>;

export type FieldKind =
    | 'text'
    /** A file or a folder; the form offers a picker. */
    | 'path'
    | 'choice'
    | 'boolean'
    | 'number'
    | 'list'
    /** The NAME of an environment variable that holds a secret. Never the secret. */
    | 'env'
    /** Always written with this value, never shown. */
    | 'const';

export interface Choice {
    value: string;
    label: string;
    help?: string;
    /** Not offered unless it is the current value (this brok or machine cannot use it). */
    disabled?: string;
}

/** When a field is shown or required: a test of other fields. */
export type Condition = { field: string; in: (string | boolean)[] } | { not: Condition } | { all: Condition[] } | { any: Condition[] };

export type Format = 'http-url' | 'https-url' | 'server-url' | 'relative-folder' | 'path';

/**
 * A field whose value is not a key of brok.yml. `store-server`: the vector server this machine connected the workspace
 * to (`brok store connect`), kept in the user's configuration and read from `brok status --json`, never from the file.
 */
export type Virtual = 'store-server';

export interface Field {
    /** Unique in the form. */
    id: string;
    /** The dotted key of `brok.yml`; for a `virtual` field, `store_server.<name>` in the values the editor adds. */
    key: string;
    virtual?: Virtual;
    kind: FieldKind;
    label: string;
    help?: string;
    placeholder?: string;
    group?: string;
    required?: boolean;
    requiredWhen?: Condition;
    visibleWhen?: Condition;
    /** What brok uses when the key is not set. */
    default?: Value;
    /** `choice`: the values this description knows, with their words. A newer brok may list more. */
    choices?: Choice[];
    /** `const`: what is always written. */
    value?: Value;
    /** `env`: the variable is not chosen here (a shard reads it); it is only shown. */
    fixedEnv?: string;
    format?: Format;
    /** `path`: what the picker chooses. */
    pick?: 'folder' | 'file';
    pattern?: { regex: string; message: string };
    /** `number`. */
    min?: number;
    max?: number;
    /** `number`: also allowed, with this minimum otherwise (0 turns something off, a value below 60 is not allowed). */
    zeroOr?: number;
    /** A change asks for `brok trust` again. */
    needsTrust?: boolean;
    /** A change is picked up by a rebuild of the index. */
    rebuild?: boolean;
    /** `list`: one pattern for each item. */
    itemPattern?: { regex: string; message: string };
}

export interface Note {
    text: string;
    kind: 'info' | 'warning';
    when?: Condition;
}

export interface Group {
    id: string;
    label: string;
}

/** A named piece of the page the description does not draw itself (the sync buttons, the vault check). */
export type Widget = 'vault-check' | 'sync' | 'store-status' | 'shard-needed';

export interface FormDescriptor {
    id: string;
    title: string;
    summary: string;
    /** A codicon name. */
    icon: string;
    /** `integrations`: a card in the side bar; `settings`: a section of the Settings page. */
    area: 'integrations' | 'settings';
    groups?: Group[];
    fields: Field[];
    /** How the changes are written: a name of `writers`. */
    writer: string;
    /** When the integration counts as set up. */
    configuredWhen?: Condition;
    notes?: Note[];
    widgets?: Widget[];
    /** The shard this form configures: it must be installed for the form to do anything. */
    shard?: { name: string; source: string };
    /** Where the same thing is configured elsewhere: shown as a link, not duplicated. */
    see?: { label: string; command: string; args?: unknown[] };
}

// ---------------------------------------------------------------- the registry

/** The descriptions. Whoever adds an integration registers one; a connector shard's will come from its manifest. */
export class FormRegistry {
    private readonly entries = new Map<string, FormDescriptor>();

    register(descriptor: FormDescriptor): void {
        const problem = describeProblem(descriptor);
        if (problem) {
            throw new Error(`integration ${descriptor.id}: ${problem}`);
        }
        this.entries.set(descriptor.id, descriptor);
    }

    unregister(id: string): void {
        this.entries.delete(id);
    }

    get(id: string): FormDescriptor | undefined {
        return this.entries.get(id);
    }

    all(area?: FormDescriptor['area']): FormDescriptor[] {
        return [...this.entries.values()].filter((descriptor) => !area || descriptor.area === area);
    }
}

const KINDS: FieldKind[] = ['text', 'path', 'choice', 'boolean', 'number', 'list', 'env', 'const'];

/** What is wrong with a description, or `undefined`. Run on every registration: a manifest is not trusted. */
export function describeProblem(descriptor: FormDescriptor): string | undefined {
    if (!/^[a-z][a-z0-9-]*$/.test(descriptor.id)) {
        return 'the id must be lowercase letters, digits and dashes';
    }
    const ids = new Set<string>();
    for (const field of descriptor.fields) {
        if (ids.has(field.id)) {
            return `field ${field.id} is repeated`;
        }
        ids.add(field.id);
        if (!KINDS.includes(field.kind)) {
            return `field ${field.id} has an unknown type`;
        }
        if (!/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(field.key) || /(^|\.)\.\.?(\.|$)/.test(field.key)) {
            return `field ${field.id} has an invalid key`;
        }
        if (field.kind === 'choice' && !field.choices?.length) {
            return `field ${field.id} offers no choices`;
        }
        if (field.kind === 'const' && field.value === undefined) {
            return `field ${field.id} has no value`;
        }
        for (const pattern of [field.pattern, field.itemPattern]) {
            if (pattern) {
                try {
                    new RegExp(pattern.regex);
                } catch {
                    return `field ${field.id} has an invalid pattern`;
                }
            }
        }
    }
    const conditions = (c: Condition | undefined): string[] =>
        !c ? [] : 'field' in c ? [c.field] : 'not' in c ? conditions(c.not) : ('all' in c ? c.all : c.any).flatMap(conditions);
    const used = [
        ...descriptor.fields.flatMap((field) => [...conditions(field.visibleWhen), ...conditions(field.requiredWhen)]),
        ...conditions(descriptor.configuredWhen),
        ...(descriptor.notes ?? []).flatMap((note) => conditions(note.when)),
    ];
    const unknown = used.find((id) => !ids.has(id));
    if (unknown) {
        return `a condition names ${unknown}, which is not a field`;
    }
    if (!(descriptor.writer in writers)) {
        return `the writer ${descriptor.writer} does not exist`;
    }
    return undefined;
}

// ---------------------------------------------------------------- conditions and values

export function matches(condition: Condition | undefined, values: Values): boolean {
    if (!condition) {
        return true;
    }
    if ('field' in condition) {
        // A field with nothing in it counts as the empty text.
        const value = values[condition.field] ?? '';
        return !Array.isArray(value) && (condition.in as (string | number | boolean)[]).includes(value);
    }
    if ('not' in condition) {
        return !matches(condition.not, values);
    }
    if ('all' in condition) {
        return condition.all.every((inner) => matches(inner, values));
    }
    return condition.any.some((inner) => matches(inner, values));
}

export function isVisible(field: Field, values: Values): boolean {
    return field.kind !== 'const' && matches(field.visibleWhen, values);
}

export function isRequired(field: Field, values: Values): boolean {
    return !!field.required || (field.requiredWhen !== undefined && matches(field.requiredWhen, values));
}

/** The value at a dotted key of `brok config get --json`. */
export function valueAt(config: unknown, key: string): unknown {
    let node = config;
    for (const part of key.split('.')) {
        node = node && typeof node === 'object' && !Array.isArray(node) ? (node as Record<string, unknown>)[part] : undefined;
    }
    return node;
}

function asValue(field: Field, raw: unknown): Value | undefined {
    switch (field.kind) {
        case 'boolean':
            return typeof raw === 'boolean' ? raw : undefined;
        case 'number':
            return typeof raw === 'number' ? raw : undefined;
        case 'list':
            return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : undefined;
        default:
            return typeof raw === 'string' ? raw : undefined;
    }
}

/** The values the file says now, as brok reports them (its defaults included). */
export function readValues(descriptor: FormDescriptor, config: unknown): Values {
    const values: Values = {};
    for (const field of descriptor.fields) {
        values[field.id] = asValue(field, valueAt(config, field.key)) ?? field.default ?? (field.kind === 'list' ? [] : undefined);
    }
    return values;
}

/** Whether `value` is nothing: the key is not set. */
function isEmpty(value: Value | undefined): boolean {
    return value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
}

function same(a: Value | undefined, b: Value | undefined): boolean {
    if (isEmpty(a) && isEmpty(b)) {
        return true;
    }
    return Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((item, index) => item === b[index]) : a === b;
}

/** What the form means: the text trimmed, the lists without blank items, a field that is not shown at its default. */
export function normalize(descriptor: FormDescriptor, values: Values): Values {
    const out: Values = {};
    for (const field of descriptor.fields) {
        let value = field.kind === 'const' ? field.value : values[field.id];
        if (typeof value === 'string') {
            value = value.trim();
        }
        if (Array.isArray(value)) {
            value = value.map((item) => item.trim()).filter(Boolean);
        }
        out[field.id] = value;
    }
    // A field that is hidden by another one does not keep a value of its own: it goes back to what brok does by default.
    for (const field of descriptor.fields) {
        if (!isVisible(field, out) && field.kind !== 'const' && !field.fixedEnv && !field.virtual) {
            out[field.id] = field.default ?? (field.kind === 'list' ? [] : undefined);
        }
    }
    return out;
}

// ---------------------------------------------------------------- validation

export interface Problem {
    field: string;
    message: string;
}

/** Matches text that holds a control character (a line break, an escape): none belongs in a setting. */
const CONTROL = {
    test(text: string): boolean {
        return [...text].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
    },
};

function formatProblem(field: Field, text: string, t: Translate): string | undefined {
    if (CONTROL.test(text)) {
        return t('Remove the line breaks and control characters.');
    }
    switch (field.format) {
        case 'http-url':
        case 'https-url': {
            const match = /^(https?):\/\/([^/?#\s]+)(?:[/?#]\S*)?$/i.exec(text);
            if (!match || (field.format === 'https-url' && match[1]?.toLowerCase() !== 'https')) {
                return field.format === 'https-url'
                    ? t('Use an address that starts with https://.')
                    : t('Use an address that starts with http:// or https://.');
            }
            if ((match[2] ?? '').includes('@')) {
                return t('Leave a user name or password out of the address: keys are never stored in brok.yml.');
            }
            return undefined;
        }
        case 'server-url': {
            const match = /^(https?):\/\/(\[[^\]]+\]|[^/?#\s:@]+)(?::\d+)?(?:[/]\S*)?$/i.exec(text);
            if (!match || /[?#]/.test(text) || /@/.test(text.split('/')[2] ?? '')) {
                return /@/.test(text.split('/')[2] ?? '')
                    ? t('Leave a user name or password out of the address: keys are never stored in brok.yml.')
                    : t('Use an address like https://host:6333, with no query.');
            }
            const host = (match[2] ?? '').toLowerCase();
            const here = host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
            if (match[1]?.toLowerCase() === 'http' && !here) {
                return t('Use https:// for a server on another machine. http:// is only for localhost.');
            }
            return undefined;
        }
        case 'relative-folder':
            if (
                /^[/\\~]|^[A-Za-z]:|\\/.test(text) ||
                text.split('/').some((part) => part === '..' || part === '.' || part.startsWith('.'))
            ) {
                return t('Use a folder inside the vault: no "..", no absolute path and no hidden folder.');
            }
            return undefined;
        case 'path':
            return undefined;
    }
    return undefined;
}

/** What is wrong with the form, field by field. Text never repeats a value: it may be a key pasted by mistake. */
export function validate(descriptor: FormDescriptor, raw: Values, t: Translate, current?: Values): Problem[] {
    const values = normalize(descriptor, raw);
    const problems: Problem[] = [];
    const add = (field: Field, message: string): void => void problems.push({ field: field.id, message });
    for (const field of descriptor.fields) {
        if (!isVisible(field, values) || field.fixedEnv) {
            continue;
        }
        const value = values[field.id];
        if (isEmpty(value)) {
            if (isRequired(field, values)) {
                add(field, t('This is required.'));
            }
            continue;
        }
        switch (field.kind) {
            case 'env': {
                const problem = checkEnvName(String(value));
                if (problem === 'looks-like-secret') {
                    add(
                        field,
                        t(
                            'This looks like a key, not the name of a variable. Keys are never stored: type the name of the environment variable that holds it, such as AWS_ACCESS_KEY_ID.',
                        ),
                    );
                } else if (problem) {
                    add(field, t('Use the name of an environment variable: letters, digits and underscores, not starting with a digit.'));
                }
                break;
            }
            case 'choice': {
                const allowed = field.choices?.map((choice) => choice.value) ?? [];
                const picked = field.choices?.find((choice) => choice.value === String(value));
                if (!allowed.includes(String(value))) {
                    add(field, t('Pick one of the choices.'));
                } else if (picked?.disabled && current?.[field.id] !== value) {
                    add(field, picked.disabled);
                }
                break;
            }
            case 'number': {
                const number = Number(value);
                const allowedZero = field.zeroOr !== undefined && number === 0;
                if (!Number.isFinite(number) || !Number.isInteger(number)) {
                    add(field, t('Use a whole number.'));
                } else if (!allowedZero && field.zeroOr !== undefined && number < field.zeroOr) {
                    add(field, t('Use 0 or at least {0}.', field.zeroOr));
                } else if (!allowedZero && field.min !== undefined && number < field.min) {
                    add(field, t('Use at least {0}.', field.min));
                } else if (field.max !== undefined && number > field.max) {
                    add(field, t('Use at most {0}.', field.max));
                }
                break;
            }
            case 'list': {
                const items = value as string[];
                const bad = items.find(
                    (item) => CONTROL.test(item) || (field.itemPattern && !new RegExp(field.itemPattern.regex).test(item)),
                );
                if (bad !== undefined) {
                    add(field, field.itemPattern?.message ?? t('Remove the line breaks and control characters.'));
                }
                break;
            }
            case 'text':
            case 'path': {
                const text = String(value);
                const problem = formatProblem(field, text, t);
                if (problem) {
                    add(field, problem);
                } else if (field.pattern && !new RegExp(field.pattern.regex).test(text)) {
                    add(field, field.pattern.message);
                }
                break;
            }
        }
    }
    return problems;
}

// ---------------------------------------------------------------- changes

export interface Change {
    field: Field;
    /** `undefined`: the key is not set. */
    from: Value | undefined;
    to: Value | undefined;
}

/** The fields whose value differs from what the file says now. */
export function changes(descriptor: FormDescriptor, current: Values, next: Values): Change[] {
    const target = normalize(descriptor, next);
    const result: Change[] = [];
    for (const field of descriptor.fields) {
        if (field.fixedEnv) {
            continue;
        }
        const from = current[field.id];
        const to = target[field.id];
        if (!same(from, to)) {
            result.push({ field, from, to: isEmpty(to) ? undefined : to });
        }
    }
    return result;
}

// ---------------------------------------------------------------- what the brok of this machine knows

/** What `brok config schema` says about one key. */
export interface SchemaNode {
    found: boolean;
    /** The values the key takes, when they are fixed. */
    values?: string[];
}

type JsonSchema = {
    $ref?: string;
    $defs?: Record<string, JsonSchema>;
    type?: string | string[];
    const?: unknown;
    enum?: unknown[];
    oneOf?: JsonSchema[];
    anyOf?: JsonSchema[];
    properties?: Record<string, JsonSchema>;
    additionalProperties?: JsonSchema | boolean;
};

/** Where `key` is in a JSON Schema of `brok.yml`, and what it allows. A key under free-form settings is found. */
export function schemaNode(schema: unknown, key: string): SchemaNode {
    const root = schema as JsonSchema;
    const shapes = (node: JsonSchema): JsonSchema[] => {
        if (node.$ref) {
            const target = root.$defs?.[node.$ref.replace('#/$defs/', '')];
            return target ? shapes(target) : [];
        }
        const alternatives = node.oneOf ?? node.anyOf;
        return alternatives ? alternatives.flatMap(shapes) : [node];
    };
    let nodes = shapes(root);
    for (const part of key.split('.')) {
        const next: JsonSchema[] = [];
        let free = false;
        for (const node of nodes) {
            if (node.properties?.[part]) {
                next.push(...shapes(node.properties[part] as JsonSchema));
            } else if (node.additionalProperties && typeof node.additionalProperties === 'object') {
                next.push(...shapes(node.additionalProperties));
            } else if (isFreeForm(node)) {
                free = true;
            }
        }
        if (free) {
            return { found: true };
        }
        nodes = next;
    }
    if (!nodes.length) {
        return { found: false };
    }
    const values = nodes.flatMap((node) =>
        (node.enum ?? (node.const === undefined ? [] : [node.const])).filter((v): v is string => typeof v === 'string'),
    );
    return { found: true, values: values.length ? [...new Set(values)] : undefined };
}

/** A node that takes any keys: no properties and no type, or an object that does not forbid more. */
function isFreeForm(node: JsonSchema): boolean {
    if (node.properties || node.enum || node.const !== undefined || node.additionalProperties === false) {
        return false;
    }
    const types = [node.type].flat().filter(Boolean);
    return types.length === 0 || types.includes('object');
}

/** The ids of the fields this brok does not have a key for. Without its schema, a section the file has is trusted. */
export function unsupportedFields(descriptor: FormDescriptor, schema: unknown, config: unknown): string[] {
    return descriptor.fields
        .filter((field) => {
            if (field.kind === 'const' || field.fixedEnv) {
                return false;
            }
            // Not in brok.yml: this brok has it when it reported it (brok status --json).
            if (field.virtual) {
                return valueAt(config, field.key.split('.')[0] ?? '') === undefined;
            }
            if (schema) {
                return !schemaNode(schema, field.key).found;
            }
            // Without its schema, a brok that has the section is taken to have its keys: it refuses the one it lacks.
            const section = field.key.split('.')[0] ?? '';
            return section !== 'shards' && valueAt(config, section) === undefined;
        })
        .map((field) => field.id);
}

/**
 * The choices of a field as this brok knows them: the words of the description for the values the schema lists, the bare
 * value for one a newer brok added, nothing for one this brok lacks.
 */
export function choicesFor(field: Field, schema: unknown): Choice[] {
    const known = field.choices ?? [];
    const listed = schema ? schemaNode(schema, field.key).values : undefined;
    if (!listed) {
        return known;
    }
    const fromSchema = listed.map((value): Choice => known.find((choice) => choice.value === value) ?? { value, label: value });
    return fromSchema;
}

// ---------------------------------------------------------------- writing

/** What is run to write a change: a brok command, or, where it has none, a comment-preserving edit of the file. */
export type Step =
    | { kind: 'brok'; args: string[] }
    /** A brok command that changes the user's settings on this machine, not brok.yml: shown in the preview, run only when saving. */
    | { kind: 'user'; args: string[] }
    | { kind: 'yaml'; path: string[]; value?: unknown };

export interface WriteContext {
    descriptor: FormDescriptor;
    changes: Change[];
    /** The values as the form will have them. */
    next: Values;
    current: Values;
}

export type Writer = (context: WriteContext) => Step[];

/** `brok config set` for each key, `brok config unset` for one that is cleared. The value is JSON, which is YAML. */
export function configSteps(changed: Change[]): Step[] {
    return changed.map(({ field, to }): Step => {
        if (to === undefined) {
            return { kind: 'brok', args: ['config', 'unset', '--', field.key] };
        }
        return { kind: 'brok', args: ['config', 'set', '--', field.key, JSON.stringify(to)] };
    });
}

const SYNC_STORES = ['s3', 'r2', 'minio'];
const SYNC_DEFAULT_ENV: Record<string, string> = { access_key_env: 'AWS_ACCESS_KEY_ID', secret_key_env: 'AWS_SECRET_ACCESS_KEY' };

/**
 * Index sync: `brok setup sync` writes the backend and the bucket together (it also resets the variable names, so they
 * are set again after it); a change of the variable names alone is a `brok config set`.
 */
function syncSteps({ changes: changed, next }: WriteContext): Step[] {
    const text = (id: string): string => String(next[id] ?? '');
    const backend = text('backend');
    const coordinates = ['backend', 'bucket', 'prefix', 'region', 'endpoint', 'workspace'];
    const steps: Step[] = [];
    const rewrites = changed.some((change) => coordinates.includes(change.field.id));
    if (rewrites) {
        const args = ['setup', 'sync', `--backend=${backend}`];
        if (SYNC_STORES.includes(backend)) {
            for (const [flag, id] of [
                ['bucket', 'bucket'],
                ['prefix', 'prefix'],
                ['region', 'region'],
                ['endpoint', 'endpoint'],
                ['workspace-name', 'workspace'],
            ] as const) {
                if (text(id)) {
                    args.push(`--${flag}=${text(id)}`);
                }
            }
        }
        steps.push({ kind: 'brok', args });
    }
    if (SYNC_STORES.includes(backend)) {
        const envs = changed.filter((change) => change.field.id.endsWith('_env'));
        const wanted = new Set(envs.map((change) => change.field.id));
        if (rewrites) {
            // `setup sync` put the defaults back: whatever is not the default is written again.
            for (const id of ['access_key_env', 'secret_key_env']) {
                if (text(id) && text(id) !== SYNC_DEFAULT_ENV[id]) {
                    wanted.add(id);
                }
            }
            if (text('session_token_env')) {
                wanted.add('session_token_env');
            }
        }
        for (const id of wanted) {
            const field = changed.find((change) => change.field.id === id)?.field;
            const key = field?.key ?? `sync.remote.${id}`;
            const value = text(id);
            steps.push(
                value
                    ? { kind: 'brok', args: ['config', 'set', '--', key, JSON.stringify(value)] }
                    : { kind: 'brok', args: ['config', 'unset', '--', key] },
            );
        }
    }
    return steps;
}

/**
 * The search store: `brok store connect` first when the server is new or changed (it sends nothing), then `brok config set`
 * for the keys of brok.yml. The server is connected only while the store is `qdrant`; choosing another store leaves the
 * connection as it is, so that choosing `qdrant` again does not ask for it twice.
 */
function storeSteps({ changes: changed, next, current }: WriteContext): Step[] {
    const steps: Step[] = [];
    const text = (id: string): string => String(next[id] ?? '').trim();
    if (text('store') === 'qdrant') {
        const server = changed.some((change) => change.field.virtual);
        const unconnected = !String(current.server_url ?? '').trim();
        if (server || unconnected) {
            const args = ['store', 'connect', '--yes'];
            if (text('server_key_env')) {
                args.push(`--api-key-env=${text('server_key_env')}`);
            }
            steps.push({ kind: 'user', args: [...args, '--', text('server_url')] });
        }
    }
    return [...steps, ...configSteps(changed.filter((change) => !change.field.virtual))];
}

/** Named writers. A description names one; a connector shard's uses `config`. */
export const writers: Record<string, Writer> = {
    config: ({ changes: changed }) => configSteps(changed),
    sync: syncSteps,
    'search-store': storeSteps,
};

/** The commands that write `next`, in the order of the form. */
export function plan(descriptor: FormDescriptor, current: Values, next: Values): { changes: Change[]; steps: Step[] } {
    const target = normalize(descriptor, next);
    const changed = changes(descriptor, current, target);
    const write = writers[descriptor.writer];
    return { changes: changed, steps: changed.length && write ? write({ descriptor, changes: changed, next: target, current }) : [] };
}

/** A step as the person would type it. Values hold no secrets (the fields that could were checked). */
export function stepText(step: Step): string {
    if (step.kind === 'yaml') {
        return `${step.path.join('.')}: ${step.value === undefined ? '(removed)' : JSON.stringify(step.value)}`;
    }
    if (step.args[0] === 'config' && step.args[1] === 'set') {
        // The value is JSON already: a person types it just so.
        return `brok config set ${step.args[3]} ${step.args[4]}`;
    }
    return `brok ${step.args
        .filter((arg) => arg !== '--')
        .map((arg) => (/^[\w./:@=,-]+$/.test(arg) ? arg : JSON.stringify(arg)))
        .join(' ')}`;
}

/** Which field a brok error is about: the one whose key it names, longest key first. */
export function fieldOfError(descriptor: FormDescriptor, error: string): Field | undefined {
    return [...descriptor.fields]
        .filter((field) => field.kind !== 'const')
        .sort((a, b) => b.key.length - a.key.length)
        .find((field) => error.includes(field.key));
}

// ---------------------------------------------------------------- what travels between the editor and the page

export interface DiffLine {
    kind: 'same' | 'add' | 'remove' | 'gap';
    text: string;
}

/** What a form shows when it opens. */
export interface FormLoad {
    values: Values;
    /** The fingerprint of brok.yml this was read from. */
    hash: string;
    /** Field ids this brok has no key for. */
    unsupported: string[];
    undo?: { title: string; at: string };
}

export interface Notes {
    /** A change asks for `brok trust` again. */
    trust: boolean;
    /** A change is picked up by a rebuild of the index. */
    rebuild: boolean;
}

export type Preview =
    | { ok: true; none?: boolean; changes: ChangeView[]; commands: string[]; diff: DiffLine[]; notes: Notes }
    | { ok: false; problems: Problem[]; stale?: boolean; error?: string };

export interface ChangeView {
    field: string;
    label: string;
    from: string;
    to: string;
}

export type Applied =
    | { ok: true; diff: DiffLine[]; notes: Notes; commands: string[] }
    | { ok: false; problems: Problem[]; stale?: boolean; error?: string; restored?: boolean };

export type CardState = 'unsupported' | 'not-set-up' | 'configured' | 'attention';

export interface Card {
    id: string;
    title: string;
    summary: string;
    icon: string;
    state: CardState;
    /** Why: what needs attention, or which brok has it. */
    detail?: string;
}

export interface VaultCheck {
    exists: boolean;
    folder: boolean;
    obsidian: boolean;
    writable: boolean;
}

export type SyncAction = 'status' | 'push-dry' | 'pull-dry' | 'push' | 'pull' | 'cancel';

export type SyncResult =
    | { ok: true; kind: 'status'; status: SyncStatus; push: boolean; pull: boolean }
    | { ok: true; kind: 'dry'; direction: 'push' | 'pull'; outcome: SyncOutcome }
    | { ok: true; kind: 'done'; direction: 'push' | 'pull'; text: string }
    | { ok: false; kind: string; message: string };

/** What `forms.load` answers. */
export interface LoadResult {
    descriptor: FormDescriptor;
    load: FormLoad;
    /** For each variable a form names: whether the environment of the editor has it. */
    env: Record<string, EnvState>;
    brokVersion: string;
    /** What `brok trust` would ask, when something waits. */
    trust?: string;
    shardInstalled: boolean;
    store?: StoreStatus;
    syncSupported?: boolean;
    running: boolean;
}

/** What `forms.apply` answers: the write, and what the person has to do next. */
export type ApplyResult = Applied & { trust?: string; running?: boolean };
