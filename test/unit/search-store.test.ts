// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BrokStatus } from '../../src/core/protocol';
import { type AnnStatus, EXACT_SEARCH_CHUNKS, serverValues, storeStatus } from '../../src/core/search-store';

const part = (backend: string, chunks: number, ann?: Partial<AnnStatus>) => ({
    tier: 'workspace',
    path: '.',
    files: 10,
    chunks,
    backend,
    semantic: true,
    ann: ann ? { enabled: true, threshold: 100000, active: false, graphs: 0, rows: 0, bytes: 0, ...ann } : undefined,
});

const status = (index: unknown[], backends?: string[]): BrokStatus => ({ index, backends }) as unknown as BrokStatus;

describe('the search store brok reports', () => {
    it('lists each part with its store and what this brok was built with', () => {
        const found = storeStatus(status([part('arrow', 3)], ['arrow']));
        assert.deepEqual(found.built, ['arrow']);
        assert.equal(found.parts[0]?.backend, 'arrow');
        assert.deepEqual(found.hints, []);
    });

    it('is quiet for a brok that reports nothing about the stores, and for no index', () => {
        assert.deepEqual(storeStatus(status([])), { built: [], serverSupported: false, server: undefined, parts: [], hints: [] });
        assert.deepEqual(storeStatus({} as BrokStatus).parts, []);
    });

    it('shows the vector server brok reports, without a key', () => {
        const base = status([part('arrow', 10)]);
        assert.equal(storeStatus(base).serverSupported, false);
        const none = { ...base, store: { setting: 'auto', active: false, server: null } };
        assert.deepEqual([storeStatus(none).serverSupported, storeStatus(none).server], [true, undefined]);
        const server = {
            kind: 'qdrant',
            url: 'https://q.example.com',
            api_key_env: 'QDRANT_KEY',
            collection: 'brok_x',
            points_acknowledged: 12,
            up_to_date: true,
            health: { reachable: false, error: 'cannot connect' },
        };
        const shown = storeStatus({ ...base, store: { setting: 'qdrant', active: true, server } }).server;
        assert.deepEqual(shown, {
            url: 'https://q.example.com',
            keyVariable: 'QDRANT_KEY',
            active: true,
            pointsAcknowledged: 12,
            upToDate: true,
            health: 'down',
            error: 'cannot connect',
            version: undefined,
        });
        assert.equal(
            storeStatus({ ...base, store: { setting: 'qdrant', active: true, server: { ...server, health: undefined } } }).server?.health,
            'unchecked',
        );
        assert.deepEqual(serverValues({ ...base, store: { setting: 'auto', active: false, server: null } }), { url: '', api_key_env: '' });
        assert.equal(serverValues(base), undefined);
    });

    it('warns about a large index searched exactly', () => {
        assert.deepEqual(storeStatus(status([part('arrow', EXACT_SEARCH_CHUNKS + 1)])).hints, ['large']);
        assert.deepEqual(storeStatus(status([part('arrow', EXACT_SEARCH_CHUNKS)])).hints, []);
        // Not when the approximate index is in use.
        assert.deepEqual(storeStatus(status([part('arrow', 200000, { active: true, graphs: 2, bytes: 10 })])).hints, []);
    });

    it('says an index made with LanceDB can be converted', () => {
        assert.deepEqual(storeStatus(status([part('lancedb', 10)], ['arrow', 'lancedb'])).hints, ['convert']);
    });

    it('says when the approximate index is off or still to be built', () => {
        assert.deepEqual(storeStatus(status([part('arrow', 150000, { enabled: false })])).hints, ['large', 'ann-off']);
        assert.deepEqual(storeStatus(status([part('arrow', 150000, { enabled: true })])).hints, ['large', 'ann-pending']);
        assert.deepEqual(storeStatus(status([part('arrow', 500, { enabled: false })])).hints, []);
    });
});
