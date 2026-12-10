// Brokspace for VS Code. SPDX-License-Identifier: MIT

// The JSON of `brok sync` (brok 0.27 and newer, docs/integrations.md) and what
// the Integrations form says about it. No `vscode` imports.

export type Relation = 'remote-empty' | 'local-empty' | 'in-sync' | 'local-ahead' | 'remote-ahead' | 'diverged' | 'unrelated' | 'unknown';

export interface SyncStatus {
    remote: string;
    workspace: string;
    remote_generation?: number | null;
    remote_created_at?: string | null;
    remote_files?: number | null;
    remote_bytes?: number | null;
    local_partitions?: number | null;
    local_files?: number | null;
    local_bytes?: number | null;
    last_synced_generation?: number | null;
    relation: Relation | string;
    advice: string;
    warnings: string[];
}

export interface Transfer {
    files: number;
    bytes: number;
    objects_transferred: number;
    bytes_transferred: number;
    objects_reused: number;
    bytes_reused: number;
    seconds: number;
}

/** A push, a pull or a dry run of either. */
export interface SyncOutcome {
    outcome: 'published' | 'activated' | 'up-to-date' | 'dry-run' | string;
    generation?: number | null;
    transfer: Transfer;
    warnings: string[];
}

/** The kinds of refusal `brok sync --json` names. */
export type SyncErrorKind =
    | 'config'
    | 'credentials'
    | 'conflict'
    | 'concurrent-update'
    | 'incompatible'
    | 'integrity'
    | 'busy'
    | 'remote'
    | 'nothing-to-do';

export type SyncJson<T> = ({ ok: true } & T) | { ok: false; error: { kind: SyncErrorKind | string; message: string } };

/** Reads what `brok sync ... --json` printed; the failure form is printed on stdout too. `undefined` when it is not that JSON. */
export function parseSyncJson<T>(stdout: string): SyncJson<T> | undefined {
    try {
        const value = JSON.parse(stdout) as { ok?: unknown };
        return typeof value === 'object' && value !== null && typeof value.ok === 'boolean' ? (value as SyncJson<T>) : undefined;
    } catch {
        return undefined;
    }
}

/** Whether a push or a pull can be tried, from what the status says. */
export function directionsOf(relation: string): { push: boolean; pull: boolean } {
    switch (relation) {
        case 'in-sync':
            return { push: false, pull: false };
        case 'remote-empty':
        case 'local-ahead':
            return { push: true, pull: false };
        case 'local-empty':
        case 'remote-ahead':
            return { push: false, pull: true };
        // Both are refused without --force, which the extension never passes: the dry run says why.
        default:
            return { push: true, pull: true };
    }
}

/** `1.2 MB`. */
export function formatBytes(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${unit === 0 ? value : value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}
