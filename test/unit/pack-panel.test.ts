// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Brok } from '../../src/core/brok';
import { arrangedText, arrangePack, canArrange, chipOf, contextTurns, packItem, pocketRows } from '../../src/core/context';
import { engineUnsupported, packArgs, readShardPockets } from '../../src/core/knowledge';
import type { ContextPack, PackItem } from '../../src/core/protocol';

const PACK: ContextPack = {
    schema: 1,
    text: '# Context Pack\ntask: retry checkout\n\nbrok text\n',
    task: 'retry checkout',
    estimated_tokens: 20,
    bytes: 50,
    index: { status: 'current' },
    omitted: { total: 1 },
    pockets: [{ shard: 'acme', pocket: 'payments', version: '1.0.0', items_used: 1, items_left_out: 2 }],
    items: [
        {
            section: 'decisions',
            kind: 'decision',
            ref: 'shared:retries',
            title: 'Retries',
            why: ['matches retry'],
            content: 'Retry thrice.',
        },
        {
            section: 'code',
            kind: 'code',
            ref: 'src/checkout.ts:1-9',
            title: 'src/checkout.ts',
            path: 'src/checkout.ts',
            why: ['named'],
            content: 'export function checkout() {}',
            index_stale: true,
        },
        {
            section: 'pockets',
            kind: 'pocket',
            ref: 'idempotency',
            title: 'Idempotent orders',
            why: ['relates to src/orders/create.ts'],
            content: 'Orders carry a key.',
            pocket: 'acme/payments@1.0.0',
        },
    ],
};

describe('the Context panel of a pack', () => {
    it('sends brok’s own text while nothing is pinned or dropped', () => {
        const item = packItem('p', 'Context Pack', PACK);
        assert.equal(item.text, PACK.text);
        assert.equal(arrangedText(PACK, { pinned: [], dropped: [] }), PACK.text);
    });

    it('sends pinned items first and leaves dropped ones out, in the order shown', () => {
        let item = packItem('p', 'Context Pack', PACK);
        item = arrangePack(item, 2, 'pin');
        item = arrangePack(item, 0, 'drop');
        const chip = chipOf(item, false);
        const shown = chip.pack?.items.filter((entry) => !entry.dropped).map((entry) => entry.ref);
        assert.deepEqual(shown, ['idempotency', 'src/checkout.ts:1-9']);
        const [turn] = contextTurns([item]);
        const content = turn?.content ?? '';
        assert.ok(content.indexOf('idempotency (pinned)') < content.indexOf('src/checkout.ts:1-9'));
        assert.doesNotMatch(content, /Retry thrice/);
        assert.match(content, /> Orders carry a key\./);
        // Restore and unpin bring brok's text back.
        item = arrangePack(arrangePack(item, 0, 'restore'), 2, 'unpin');
        assert.equal(item.text, PACK.text);
    });

    it('marks pockets, stale files and reasons', () => {
        const chip = chipOf(packItem('p', 'Context Pack', PACK), false);
        assert.equal(chip.pack?.items[2]?.pocket, 'acme/payments@1.0.0');
        assert.equal(chip.pack?.items[1]?.stale, true);
        assert.deepEqual(chip.pack?.items[2]?.why, ['relates to src/orders/create.ts']);
        assert.deepEqual(chip.pack?.pockets, [{ name: 'acme/payments@1.0.0', active: true, reasons: [], used: 1, leftOut: 2, sources: 0 }]);
        assert.equal(chip.pack?.engine, 'lexical');
    });

    it('falls back on a pack of an older brok: no item text, no pockets, nothing to arrange', () => {
        const old: ContextPack = { ...PACK, pockets: undefined, items: PACK.items?.map(({ content: _, pocket: __, ...rest }) => rest) };
        assert.equal(canArrange(old), false);
        const item = packItem('p', 'Context Pack', old);
        assert.equal(arrangePack(item, 0, 'drop'), item);
        const chip = chipOf(item, false);
        assert.equal(chip.pack?.arrangeable, false);
        assert.deepEqual(chip.pack?.pockets, []);
    });

    it('shows the graph pack beside it, marking what only it found', () => {
        const graph: ContextPack = {
            ...PACK,
            engine: { name: 'graph' },
            items: [
                (PACK.items ?? [])[1] as PackItem,
                { section: 'code', kind: 'code', ref: 'src/orders/create.ts:1-4', title: '', why: ['imported by src/checkout.ts'] },
            ],
        };
        const chip = chipOf({ ...packItem('p', 'Context Pack', PACK), compare: graph }, false);
        assert.equal(chip.pack?.compare?.engine, 'graph');
        assert.deepEqual(
            chip.pack?.compare?.items.map((entry) => entry.shared),
            [true, false],
        );
    });

    it('asks for an engine only when one is chosen', () => {
        assert.ok(!packArgs('x', 100).some((arg) => arg.startsWith('--engine')));
        assert.deepEqual(packArgs('x', 100, 'graph').slice(-3), ['--engine=graph', '--', 'x']);
        assert.equal(engineUnsupported(new Error("error: unexpected argument '--engine' found")), true);
        assert.equal(engineUnsupported(new Error('the index is locked')), false);
    });
});

describe('a brok without pack engines', { skip: process.platform === 'win32' && 'needs a shell script' }, () => {
    let dir: string;
    before(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brokspace-engine-'));
    });
    after(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('refuses --engine in a way the extension recognises', async () => {
        const file = path.join(dir, 'brok');
        const json = path.join(dir, 'pack.json');
        fs.writeFileSync(json, JSON.stringify(PACK));
        fs.writeFileSync(
            file,
            `#!/bin/sh\nfor a in "$@"; do case "$a" in --engine*) echo "error: unexpected argument '--engine' found" >&2; exit 2;; esac; done\ncat '${json}'\n`,
            { mode: 0o755 },
        );
        const brok = new Brok(file);
        assert.equal((await brok.contextPack(dir, 'x', 1000)).task, 'retry checkout');
        await assert.rejects(brok.contextPack(dir, 'x', 1000, undefined, 'graph'), (error) => engineUnsupported(error));
    });
});

describe('installed pockets in the Context panel', () => {
    const listed = JSON.stringify({
        schema: 1,
        shards: [
            {
                name: 'team',
                pockets: [
                    { name: 'web', active: false, reasons: ['no file in TypeScript'], sources: ['/s/web/POCKET.md'] },
                    {
                        name: 'api',
                        active: true,
                        reasons: ['applies_to is empty: always applies'],
                        sources: ['/s/api/POCKET.md', '/s/api/items/a.md'],
                    },
                ],
            },
            { name: 'code-only' },
        ],
    });

    it('reads every installed pocket, active or not, with why and its sources', () => {
        const pockets = readShardPockets(listed);
        assert.deepEqual(
            pockets.map((p) => [p.name, p.active, p.sources.length]),
            [
                ['team/web', false, 1],
                ['team/api', true, 2],
            ],
        );
        assert.throws(() => readShardPockets('{"schema":2,"shards":[]}'));
    });

    it('shows inactive pockets with their reason after the active ones, and what the pack took', () => {
        const pack = {
            schema: 1,
            task: 't',
            text: 'x',
            pockets: [{ shard: 'team', pocket: 'api', version: '1.0.0', items_used: 2, items_left_out: 1 }],
        } as ContextPack;
        const rows = pocketRows(pack, readShardPockets(listed));
        assert.deepEqual(
            rows.map((r) => [r.name, r.active, r.used, r.index, r.sources]),
            [
                ['team/api@1.0.0', true, 2, 1, 2],
                ['team/web', false, 0, 0, 1],
            ],
        );
        assert.deepEqual(rows[1]?.reasons, ['no file in TypeScript']);
        // An older brok lists nothing: the pockets the pack used, without sources.
        assert.deepEqual(
            pocketRows(pack).map((r) => [r.name, r.index, r.sources]),
            [['team/api@1.0.0', undefined, 0]],
        );
        assert.equal(chipOf(packItem('p', 'Pack', pack), false).pack?.installedKnown, false);
    });
});
