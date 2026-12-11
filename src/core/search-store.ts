// Brokspace for VS Code. SPDX-License-Identifier: MIT

// What `brok status --json` says about the search store, for Settings > Search
// > Advanced: which store holds each part of the index, how large it is, and
// whether the approximate vector index is in use. Mirrors the hints of
// `brok status`. No `vscode` imports.

import type { BrokStatus, IndexPartition, StoreInfo } from './protocol';

/** `ann` of a partition (brok 0.27 and newer); absent in an older brok and for a small index. */
export interface AnnStatus {
    enabled: boolean;
    threshold: number;
    active: boolean;
    graphs: number;
    segments?: number;
    rows: number;
    bytes: number;
    build_recall?: number | null;
    unusable?: number;
}

type Partition = IndexPartition & { ann?: AnnStatus | null };

export interface StorePart {
    path: string;
    tier: string;
    backend: string;
    chunks: number;
    files: number;
    ann?: AnnStatus;
}

export type StoreHint = 'large' | 'convert' | 'ann-off' | 'ann-pending';

/** The vector server of this workspace, for the page: never more than brok said, and no key. */
export interface ServerStatus {
    url: string;
    keyVariable?: string;
    active: boolean;
    pointsAcknowledged?: number;
    upToDate?: boolean;
    /** `reachable`: answers and accepts the key; `down`: does not; `unchecked`: brok did not ask. */
    health: 'reachable' | 'down' | 'unchecked';
    error?: string;
    version?: string;
}

export interface StoreStatus {
    /** The stores this brok was built with (`lancedb` is not in a lean build). */
    built: string[];
    /** This brok has `brok store`: a vector server can be connected. */
    serverSupported: boolean;
    server?: ServerStatus;
    parts: StorePart[];
    hints: StoreHint[];
}

/** Chunks above which the built-in store's exact search slows down (brok's `EXACT_SEARCH_CHUNKS`). */
export const EXACT_SEARCH_CHUNKS = 100_000;

export function storeStatus(status: BrokStatus): StoreStatus {
    const partitions = (status.index ?? []) as Partition[];
    const parts = partitions.map(
        (p): StorePart => ({ path: p.path, tier: p.tier, backend: p.backend, chunks: p.chunks, files: p.files, ann: p.ann ?? undefined }),
    );
    const hints: StoreHint[] = [];
    if (parts.some((p) => p.backend === 'arrow' && p.chunks > EXACT_SEARCH_CHUNKS && !p.ann?.active)) {
        hints.push('large');
    }
    if (parts.some((p) => p.backend === 'lancedb')) {
        hints.push('convert');
    }
    if (parts.some((p) => p.ann && !p.ann.enabled && p.chunks >= p.ann.threshold)) {
        hints.push('ann-off');
    }
    if (parts.some((p) => p.ann?.enabled && !p.ann.active && p.chunks >= p.ann.threshold)) {
        hints.push('ann-pending');
    }
    const info = status.store;
    return { built: status.backends ?? [], serverSupported: info !== undefined, server: serverStatus(info), parts, hints };
}

function serverStatus(info: StoreInfo | undefined): ServerStatus | undefined {
    const server = info?.server;
    if (!info || !server) {
        return undefined;
    }
    const health = server.health;
    return {
        url: server.url,
        keyVariable: server.api_key_env ?? undefined,
        active: info.active,
        pointsAcknowledged: server.points_acknowledged,
        upToDate: server.up_to_date,
        health: !health ? 'unchecked' : health.reachable && !health.error ? 'reachable' : 'down',
        error: health?.error,
        version: health?.version,
    };
}

/** The values of the form's server fields: what this machine connected the workspace to. */
export function serverValues(status: BrokStatus | undefined): { url: string; api_key_env: string } | undefined {
    const info = status?.store;
    return info ? { url: info.server?.url ?? '', api_key_env: info.server?.api_key_env ?? '' } : undefined;
}
