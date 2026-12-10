// Brokspace for VS Code. SPDX-License-Identifier: MIT

// What `brok status --json` says about the search store, for Settings > Search
// > Advanced: which store holds each part of the index, how large it is, and
// whether the approximate vector index is in use. Mirrors the hints of
// `brok status`. No `vscode` imports.

import type { BrokStatus, IndexPartition } from './protocol';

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

export interface StoreStatus {
    /** The stores this brok was built with (`lancedb` is not in a lean build). */
    built: string[];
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
    return { built: status.backends ?? [], parts, hints };
}
