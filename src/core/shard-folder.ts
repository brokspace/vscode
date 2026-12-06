// Brokspace for VS Code. SPDX-License-Identifier: MIT

/** The folder a shard is installed from: read before anything is installed or run. No `vscode` imports here. */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { cleanManifest, isGitSource, type ShardPreview } from './shards';

/** A `shard.json` is a few lines; a bigger file is not read (the extension host reads it synchronously). */
const MAX_MANIFEST_BYTES = 256 * 1024;

/** A typed path as an absolute one: `~` is the home folder, a relative path starts at the workspace. */
export function resolveSource(root: string, input: string): string {
    const text = input.trim();
    if (!text || isGitSource(text)) {
        return text;
    }
    const home = text === '~' || text.startsWith('~/') || text.startsWith(`~${path.sep}`) ? os.homedir() + text.slice(1) : text;
    return path.resolve(root || process.cwd(), home);
}

/**
 * Reads the `shard.json` of the folder a shard would be installed from, so the
 * tab can list what it asks for before anything is installed or run.
 */
export function previewShard(root: string, input: string): ShardPreview {
    const source = resolveSource(root, input);
    if (!source) {
        return { ok: false, source, reason: 'empty' };
    }
    if (isGitSource(source)) {
        return { ok: false, source, reason: 'not-a-folder' };
    }
    try {
        if (!fs.statSync(source).isDirectory()) {
            return { ok: false, source, reason: 'not-a-folder' };
        }
    } catch {
        return { ok: false, source, reason: 'not-a-folder' };
    }
    let text: string;
    try {
        const file = path.join(source, 'shard.json');
        const size = fs.statSync(file).size;
        if (size > MAX_MANIFEST_BYTES) {
            return { ok: false, source, reason: 'invalid' };
        }
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return { ok: false, source, reason: 'no-manifest' };
    }
    try {
        const manifest = cleanManifest(JSON.parse(text));
        return manifest ? { ok: true, source, manifest } : { ok: false, source, reason: 'invalid' };
    } catch {
        return { ok: false, source, reason: 'invalid' };
    }
}
