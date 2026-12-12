// Brokspace for VS Code. SPDX-License-Identifier: MIT

// Reading a form, previewing it and writing it, with the safety the forms
// promise: brok has the last word (the preview runs brok's own commands on a
// copy of brok.yml), nothing is written when the file changed since the form was
// read, the previous content is kept for an undo, and a change that asks for
// approval says so (it never approves). The editor is behind `FormIo`, so this
// runs under `node:test` with a stand-in brok. No `vscode` imports.

import {
    type Applied,
    type Change,
    type ChangeView,
    type FormDescriptor,
    type FormLoad,
    fieldOfError,
    type Notes,
    type Preview,
    type Problem,
    plan,
    readValues,
    type Step,
    stepText,
    type Translate,
    unsupportedFields,
    type Values,
    validate,
} from './forms';
import { hashText, lineDiff, setIn, unsetIn } from './yaml-edit';

export interface RunResult {
    code: number;
    stdout: string;
    stderr: string;
}

/** The previous content of brok.yml, kept after a change so that it can be undone. */
export interface UndoRecord {
    /** What the form that wrote it is called. */
    title: string;
    before: string;
    /** The fingerprint of the file right after the write: an undo refuses when it changed since. */
    afterHash: string;
    at: string;
}

export interface FormIo {
    /** Runs brok in the workspace. Never throws: the exit code says how it went. */
    brok(args: string[]): Promise<RunResult>;
    /** The text of the workspace's brok.yml; empty when there is none. */
    readConfig(): Promise<string>;
    writeConfig(text: string): Promise<void>;
    /** Runs brok on a throwaway copy of `text`, as a workspace of its own, and removes it; gives the file as brok left it. */
    scratch(text: string, args: string[]): Promise<{ result: RunResult; text: string }>;
    loadUndo(): Promise<UndoRecord | undefined>;
    saveUndo(record: UndoRecord | undefined): Promise<void>;
    now(): Date;
}

/** What the person sees of a value: never more than the form held (no field holds a secret). */
function shown(value: unknown): string {
    if (value === undefined || value === '') {
        return '';
    }
    return Array.isArray(value) ? value.join(', ') : String(value);
}

function view(changed: Change[]): ChangeView[] {
    return changed.map((change) => ({ field: change.field.id, label: change.field.label, from: shown(change.from), to: shown(change.to) }));
}

/** Between the built-in store and a vector server nothing is rebuilt: the local index is complete either way. */
function needsRebuild(change: Change): boolean {
    if (!change.field.rebuild) {
        return false;
    }
    const builtIn = (value: unknown): boolean => value === undefined || value === 'auto' || value === 'arrow';
    const server = change.field.id === 'store' && (change.from === 'qdrant' || change.to === 'qdrant');
    return !(server && (builtIn(change.from) || builtIn(change.to)));
}

function notesOf(changed: Change[]): Notes {
    return { trust: changed.some((c) => c.field.needsTrust), rebuild: changed.some(needsRebuild) };
}

/** Parses `brok config get --json`, or `undefined` when it is not JSON. */
export function parseConfig(stdout: string): unknown {
    try {
        return JSON.parse(stdout);
    } catch {
        return undefined;
    }
}

export class FormService {
    constructor(
        private readonly io: FormIo,
        private readonly t: Translate,
    ) {}

    /** The values the file has now, which of them this brok knows, and whether there is something to undo. */
    async load(descriptor: FormDescriptor, config: unknown, schema: unknown): Promise<FormLoad> {
        const [text, undo] = await Promise.all([this.io.readConfig(), this.io.loadUndo()]);
        const hash = hashText(text);
        return {
            values: readValues(descriptor, config),
            hash,
            unsupported: unsupportedFields(descriptor, schema, config),
            undo: undo && undo.afterHash === hash ? { title: undo.title, at: undo.at } : undefined,
        };
    }

    /**
     * What saving would do: the form is checked, then brok's own commands run on a copy of brok.yml, so the diff is exact and
     * brok's objection comes before anything is written.
     */
    async preview(descriptor: FormDescriptor, config: unknown, next: Values, hash: string): Promise<Preview> {
        const current = readValues(descriptor, config);
        const problems = validate(descriptor, next, this.t, current);
        if (problems.length) {
            return { ok: false, problems };
        }
        const text = await this.io.readConfig();
        if (hashText(text) !== hash) {
            return { ok: false, problems: [], stale: true };
        }
        const { changes: changed, steps } = plan(descriptor, current, next);
        if (!changed.length) {
            return { ok: true, none: true, changes: [], commands: [], diff: [], notes: { trust: false, rebuild: false } };
        }
        const after = await this.rehearse(descriptor, text, steps);
        if (!after.ok) {
            return { ok: false, problems: after.problems, error: after.error };
        }
        return {
            ok: true,
            changes: view(changed),
            commands: steps.map(stepText),
            diff: lineDiff(text, after.text),
            notes: notesOf(changed),
        };
    }

    /** Runs the steps on a copy: the file as it would be, or what brok objected to. */
    private async rehearse(
        descriptor: FormDescriptor,
        text: string,
        steps: Step[],
    ): Promise<{ ok: true; text: string } | { ok: false; problems: Problem[]; error: string }> {
        let copy = text;
        for (const step of steps) {
            // Changes the user's settings, not brok.yml: shown, and run when the form is saved.
            if (step.kind === 'user') {
                continue;
            }
            if (step.kind === 'yaml') {
                try {
                    copy = step.value === undefined ? unsetIn(copy, step.path) : setIn(copy, step.path, step.value);
                } catch (error) {
                    return { ok: false, problems: [], error: error instanceof Error ? error.message : String(error) };
                }
                continue;
            }
            const run = await this.io.scratch(copy, step.args);
            if (run.result.code !== 0) {
                return this.refused(descriptor, run.result);
            }
            copy = run.text;
        }
        return { ok: true, text: copy };
    }

    private refused(descriptor: FormDescriptor, result: RunResult): { ok: false; problems: Problem[]; error: string } {
        const error = brokError(result);
        const field = fieldOfError(descriptor, error);
        return { ok: false, problems: field ? [{ field: field.id, message: error }] : [], error };
    }

    /**
     * Writes the form. Refuses when brok.yml is not the file the form was read from; keeps the previous content for an undo;
     * when brok refuses a step, puts the file back as it was.
     */
    async apply(descriptor: FormDescriptor, config: unknown, next: Values, hash: string): Promise<Applied> {
        const current = readValues(descriptor, config);
        const problems = validate(descriptor, next, this.t, current);
        if (problems.length) {
            return { ok: false, problems };
        }
        const before = await this.io.readConfig();
        if (hashText(before) !== hash) {
            return { ok: false, problems: [], stale: true };
        }
        const { changes: changed, steps } = plan(descriptor, current, next);
        if (!changed.length) {
            return { ok: true, diff: [], notes: { trust: false, rebuild: false }, commands: [] };
        }
        let text = before;
        for (const step of steps) {
            if (step.kind === 'yaml') {
                try {
                    text = step.value === undefined ? unsetIn(text, step.path) : setIn(text, step.path, step.value);
                    await this.io.writeConfig(text);
                } catch (error) {
                    await this.restore(before);
                    return { ok: false, problems: [], error: error instanceof Error ? error.message : String(error), restored: true };
                }
                continue;
            }
            const result = await this.io.brok(step.args);
            if (result.code !== 0) {
                await this.restore(before);
                return { ...this.refused(descriptor, result), restored: true };
            }
            text = await this.io.readConfig();
        }
        const after = await this.io.readConfig();
        await this.io.saveUndo({ title: descriptor.title, before, afterHash: hashText(after), at: this.io.now().toISOString() });
        return { ok: true, diff: lineDiff(before, after), notes: notesOf(changed), commands: steps.map(stepText) };
    }

    private async restore(before: string): Promise<void> {
        if ((await this.io.readConfig()) !== before) {
            await this.io.writeConfig(before);
        }
    }

    /** Puts the previous content back, unless the file changed since the form wrote it. */
    async undo(): Promise<{ ok: true } | { ok: false; reason: 'nothing' | 'changed' }> {
        const record = await this.io.loadUndo();
        if (!record) {
            return { ok: false, reason: 'nothing' };
        }
        const now = await this.io.readConfig();
        if (hashText(now) !== record.afterHash) {
            return { ok: false, reason: 'changed' };
        }
        await this.io.writeConfig(record.before);
        await this.io.saveUndo(undefined);
        return { ok: true };
    }
}

/** What brok said when it refused, without its prefix. */
export function brokError(result: RunResult): string {
    const text = (result.stderr || result.stdout).trim();
    const line =
        text
            .split(/\r?\n/)
            .reverse()
            .find((candidate) => /error|invalid|must|unknown|refus/i.test(candidate)) ??
        text.split(/\r?\n/).pop() ??
        '';
    return stripAnsi(line)
        .replace(/^error:\s*/i, '')
        .replace(/^invalid configuration:\s*/i, '')
        .trim()
        .slice(0, 400);
}

export function stripAnsi(text: string): string {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: this is the escape character of a terminal color
    return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

/** The text `brok trust` shows, or `undefined` when nothing waits for an approval. */
export function trustText(result: RunResult): string | undefined {
    if (result.code === 0) {
        return undefined;
    }
    const out = stripAnsi(result.stdout);
    const start = out.indexOf('This repository asks for');
    if (start < 0) {
        return undefined;
    }
    return out.slice(start).trim();
}
