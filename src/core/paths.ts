// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The file behind a search hit or a source: paths are relative to the
 * workspace root (`src/a.ts`, `../checkout/src/b.ts` for a linked
 * workspace) or absolute (global memories).
 */
export function resolveHitPath(root: string, hitPath: string): string {
    if (/^([A-Za-z]:[\\/]|[\\/])/.test(hitPath)) {
        return path.normalize(hitPath);
    }
    return path.resolve(root, hitPath);
}

const outside = (relative: string): boolean =>
    !relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);

/**
 * The file of a path that came with a repository or an agent (evidence, a
 * pack item), only when it stays inside the workspace: no absolute path, no
 * `..` out, no link that leads out and nothing under `.git`. `undefined`
 * otherwise, and when there is no such file.
 */
export function workspaceFile(root: string, relative: unknown): string | undefined {
    if (typeof relative !== 'string' || !relative || relative.includes('\0') || /^([A-Za-z]:|[\\/])/.test(relative)) {
        return undefined;
    }
    const file = path.resolve(root, relative);
    if (outside(path.relative(root, file))) {
        return undefined;
    }
    try {
        const real = path.relative(fs.realpathSync(root), fs.realpathSync(file));
        if (outside(real) || real.split(path.sep).includes('.git') || !fs.statSync(file).isFile()) {
            return undefined;
        }
    } catch {
        return undefined;
    }
    return file;
}
