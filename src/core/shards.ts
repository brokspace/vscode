// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * The Shard Hub tab, local part: the shards installed in this workspace, what
 * each one is allowed to do, and the folder a new one is installed from.
 * brok does the work (`brok status --json`, `brok shard info|install|remove`,
 * `brok config set shards.<name>.enabled`); this module only shapes what the
 * tab shows. Nothing here goes to the network. No `vscode` or Node imports here:
 * the webview bundles it (the folder it reads is `shard-folder.ts`).
 */

import type { ShardInfo, ShardManifest } from './protocol';

/** The shard that ships with brok: it is never removed. */
export function isBuiltin(shard: Pick<ShardInfo, 'source'>): boolean {
    return shard.source === 'builtin';
}

/** Only a shard that was installed can be removed. */
export function canRemove(shard: Pick<ShardInfo, 'source'>): boolean {
    return !isBuiltin(shard);
}

/** Whether the shard is switched off in the config (not the same as missing its binary). */
export function isEnabled(shard: Pick<ShardInfo, 'state'>): boolean {
    return shard.state !== 'disabled';
}

/** The `brok config` key that switches a shard on or off. */
export function enabledKey(name: string): string {
    return `shards.${name}.enabled`;
}

/** Built in first, then by name. */
export function sortShards<T extends Pick<ShardInfo, 'name' | 'source'>>(shards: readonly T[]): T[] {
    return [...shards].sort((a, b) => Number(isBuiltin(b)) - Number(isBuiltin(a)) || a.name.localeCompare(b.name));
}

/** The shards whose name or description holds every word of `query`. */
export function filterShards<T extends Pick<ShardInfo, 'name' | 'description'>>(shards: readonly T[], query: string): T[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) {
        return [...shards];
    }
    return shards.filter((shard) => {
        const text = `${shard.name} ${shard.description}`.toLowerCase();
        return words.every((word) => text.includes(word));
    });
}

/** One kind of access a shard asks for in its `shard.json`. */
export type PermissionKind = 'read' | 'write' | 'network' | 'process' | 'env' | 'secrets' | 'subscribes' | 'publishes';

export interface Permission {
    kind: PermissionKind;
    /** What it covers: paths, programs, variables, topics. Empty for `network`. */
    values: string[];
    /** Reaches beyond the workspace or runs other programs: shown with more weight. */
    notable: boolean;
}

/** What the manifest asks for, in the order a person weighs it: the notable ones first. */
export function permissionsOf(manifest: ShardManifest): Permission[] {
    const permissions = manifest.permissions ?? {};
    const list = (values: string[] | undefined) => (Array.isArray(values) ? values.filter((value) => typeof value === 'string') : []);
    const found: Permission[] = [];
    const add = (kind: PermissionKind, values: string[], notable: boolean) => {
        if (values.length) {
            found.push({ kind, values, notable });
        }
    };
    if (permissions.network === true) {
        found.push({ kind: 'network', values: [], notable: true });
    }
    add('process', list(permissions.process), true);
    add('write', list(permissions.filesystem?.write), true);
    add('secrets', list(permissions.secrets), true);
    add('read', list(permissions.filesystem?.read), false);
    add('env', list(permissions.env), false);
    add('subscribes', list(manifest.subscribes_to), false);
    add('publishes', list(manifest.publishes_to), false);
    return found;
}

const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/**
 * A manifest the tab can render whatever the file held: every field it shows is
 * a string or a list of strings, and anything else is dropped. A `shard.json`
 * from a folder nobody vetted is untrusted input. `undefined` without a name or a version.
 */
export function cleanManifest(value: unknown): ShardManifest | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const raw = value as Record<string, unknown>;
    if (typeof raw.name !== 'string' || typeof raw.version !== 'string') {
        return undefined;
    }
    const object = (item: unknown): Record<string, unknown> =>
        item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
    const granted = object(raw.permissions);
    const filesystem = object(granted.filesystem);
    const manifest: ShardManifest = {
        name: raw.name,
        version: raw.version,
        description: typeof raw.description === 'string' ? raw.description : '',
        authors: strings(raw.authors),
        license: typeof raw.license === 'string' ? raw.license : null,
        repository: typeof raw.repository === 'string' ? raw.repository : null,
        skills: strings(raw.skills),
        permissions: {
            filesystem: { read: strings(filesystem.read), write: strings(filesystem.write) },
            network: granted.network === true,
            process: strings(granted.process),
            env: strings(granted.env),
            secrets: strings(granted.secrets),
        },
        subscribes_to: strings(raw.subscribes_to),
        publishes_to: strings(raw.publishes_to),
    };
    if (typeof raw.runtime === 'string') {
        manifest.runtime = raw.runtime;
    }
    return manifest;
}

/** What `previewShard` found in a folder. */
export type ShardPreview =
    | { ok: true; source: string; manifest: ShardManifest }
    | { ok: false; source: string; reason: 'empty' | 'not-a-folder' | 'no-manifest' | 'invalid' };

/** Whether `source` names a git repository rather than a folder. */
export function isGitSource(source: string): boolean {
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(source) || /^git@/i.test(source);
}
