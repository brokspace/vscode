// Brokspace for VS Code. SPDX-License-Identifier: MIT

// A comment-preserving edit of `brok.yml`, for what brok has no command for
// (the writer of last resort; `brok config set` and `brok setup ...` come
// first), and the diff the forms show before anything is written. No `vscode`
// imports: unit-tested with `node:test`.

import * as crypto from 'node:crypto';
import { type Document, isMap, isScalar, parseDocument } from 'yaml';
import type { DiffLine } from './forms';

export class YamlError extends Error {}

function read(text: string): Document {
    const document = parseDocument(text);
    if (document.errors.length) {
        throw new YamlError(document.errors[0]?.message ?? 'not YAML');
    }
    return document;
}

/** The text of a document, with long lines left as they were. */
function write(document: Document): string {
    return document.toString({ lineWidth: 0 });
}

/** What the file says at `path`, as plain data. */
export function getIn(text: string, path: string[]): unknown {
    let node: unknown = read(text).toJS();
    for (const key of path) {
        node = node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined;
    }
    return node;
}

/** Makes every key of `path` before the last a map, also where the file has `key:` with nothing after it. */
function ensureParents(document: Document, path: string[]): void {
    for (let depth = 1; depth < path.length; depth++) {
        const at = path.slice(0, depth);
        const node = document.getIn(at, true);
        if (node === undefined || (isScalar(node) && node.value === null)) {
            document.setIn(at, document.createNode({}));
        } else if (!isMap(node)) {
            throw new YamlError(`${at.join('.')} is not a section`);
        }
    }
}

/** `text` with `value` at `path`. Comments, key order and everything else stay. */
export function setIn(text: string, path: string[], value: unknown): string {
    const document = read(text);
    ensureParents(document, path);
    document.setIn(path, value);
    return write(document);
}

/** `text` without the key at `path`, and without the sections that held nothing else. */
export function unsetIn(text: string, path: string[]): string {
    const document = read(text);
    if (!document.hasIn(path)) {
        return text;
    }
    document.deleteIn(path);
    for (let depth = path.length - 1; depth >= 1; depth--) {
        const parent = document.getIn(path.slice(0, depth), true);
        if (isMap(parent) && parent.items.length === 0) {
            document.deleteIn(path.slice(0, depth));
        } else {
            break;
        }
    }
    return write(document);
}

/** A fingerprint of the file as it is on disk: to tell that it changed meanwhile. */
export function hashText(text: string): string {
    return crypto.createHash('sha256').update(text).digest('hex');
}

/** Past this many lines the diff is not worth computing: the whole file is shown as replaced. */
const DIFF_LIMIT = 4000;

/** Lines that changed, each hunk with `context` lines around it; `gap` stands for lines left out. */
export function lineDiff(before: string, after: string, context = 2): DiffLine[] {
    if (before === after) {
        return [];
    }
    const a = before.split('\n');
    const b = after.split('\n');
    const all: DiffLine[] = [];
    if (a.length > DIFF_LIMIT || b.length > DIFF_LIMIT) {
        all.push(...a.map((text): DiffLine => ({ kind: 'remove', text })), ...b.map((text): DiffLine => ({ kind: 'add', text })));
    } else {
        // Longest common subsequence of lines, from the end.
        const lengths: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
        for (let i = a.length - 1; i >= 0; i--) {
            for (let j = b.length - 1; j >= 0; j--) {
                (lengths[i] as number[])[j] =
                    a[i] === b[j]
                        ? ((lengths[i + 1] as number[])[j + 1] as number) + 1
                        : Math.max((lengths[i + 1] as number[])[j] as number, (lengths[i] as number[])[j + 1] as number);
            }
        }
        let i = 0;
        let j = 0;
        while (i < a.length && j < b.length) {
            if (a[i] === b[j]) {
                all.push({ kind: 'same', text: a[i] as string });
                i++;
                j++;
            } else if (((lengths[i + 1] as number[])[j] as number) >= ((lengths[i] as number[])[j + 1] as number)) {
                all.push({ kind: 'remove', text: a[i++] as string });
            } else {
                all.push({ kind: 'add', text: b[j++] as string });
            }
        }
        while (i < a.length) {
            all.push({ kind: 'remove', text: a[i++] as string });
        }
        while (j < b.length) {
            all.push({ kind: 'add', text: b[j++] as string });
        }
    }
    const keep = new Array<boolean>(all.length).fill(false);
    for (const [index, line] of all.entries()) {
        if (line.kind !== 'same') {
            for (let k = Math.max(0, index - context); k <= Math.min(all.length - 1, index + context); k++) {
                keep[k] = true;
            }
        }
    }
    const shown: DiffLine[] = [];
    for (const [index, line] of all.entries()) {
        if (keep[index]) {
            shown.push(line);
        } else if (shown[shown.length - 1]?.kind !== 'gap') {
            shown.push({ kind: 'gap', text: '' });
        }
    }
    return shown;
}
