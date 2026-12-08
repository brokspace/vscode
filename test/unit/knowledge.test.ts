// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Brok } from '../../src/core/brok';
import { chipOf, contextTurns, makeItem, packItem } from '../../src/core/context';
import {
    confirmArgs,
    confirmable,
    confirmationText,
    decisionListArgs,
    decisionShowArgs,
    dismissArgs,
    dismissible,
    notificationText,
    packArgs,
    readPack,
    showArgs,
    snapshot,
} from '../../src/core/knowledge';
import { workspaceFile } from '../../src/core/paths';
import type { ContextPack, Memory } from '../../src/core/protocol';

const english = (text: string) => text;

const MEMORY: Memory = {
    id: 'tokens',
    scope: 'private',
    title: 'Tokens expire',
    kind: 'decision',
    tags: [],
    created: '2026-12-01T00:00:00Z',
    updated: '2026-12-01T00:00:00Z',
    body: 'After an hour.',
    path: '/home/someone/memory/tokens.md',
    standing: 'confirmed',
    status: 'active',
};

describe('ids and queries as brok arguments', () => {
    it('passes ids after -- and refuses what reads as an option', () => {
        assert.deepEqual(showArgs('private', 'tokens'), ['memory', 'show', '--json', '--scope=private', '--', 'tokens']);
        assert.deepEqual(confirmArgs('shared', 'tokens'), ['memory', 'confirm', '--yes', '--json', '--scope=shared', '--', 'tokens']);
        assert.deepEqual(dismissArgs('obsidian', 'a note', ['evidence-changed']), [
            'memory',
            'dismiss',
            '--yes',
            '--scope=obsidian',
            '--signal=evidence-changed',
            '--',
            'a note',
        ]);
        assert.deepEqual(decisionShowArgs('adr:0001'), ['memory', 'decisions', 'show', '--json', '--', 'adr:0001']);
        for (const bad of ['-y', '--to=global', '', 'a\nb', 'a\u0000b', 12 as unknown as string]) {
            assert.throws(() => showArgs('private', bad), String(bad));
            assert.throws(() => confirmArgs('private', bad), String(bad));
            assert.throws(() => decisionShowArgs(bad), String(bad));
        }
        for (const scope of ['--to=global', 'adr', '', 'Private']) {
            assert.throws(() => confirmArgs(scope, 'tokens'), scope);
        }
        assert.throws(() => dismissArgs('private', 'tokens', []));
        assert.throws(() => dismissArgs('private', 'tokens', ['--undo']));
    });

    it('keeps a query or a task that starts with a dash a word', () => {
        assert.deepEqual(decisionListArgs('  '), ['memory', 'decisions', 'list', '--json']);
        assert.deepEqual(decisionListArgs('--help').slice(-2), ['--', '--help']);
        assert.deepEqual(packArgs('- fix the login', 12_000), ['pack', '--json', '--max-bytes=12000', '--', '- fix the login']);
    });
});

describe('what a person can do with a memory', () => {
    const signal = (kind: string) => ({ kind, status: 'needs-review', reason: 'because' });

    it('offers confirm for suggestions and what needs review, and dismiss only for what brok can dismiss', () => {
        assert.equal(confirmable(MEMORY), false);
        assert.equal(confirmable({ ...MEMORY, standing: 'suggestion' }), true);
        assert.equal(confirmable({ ...MEMORY, status: 'stale' }), true);
        assert.equal(confirmable({ ...MEMORY, status: 'superseded', signals: [signal('superseded')] }), false);
        assert.equal(confirmable({ ...MEMORY, kind: 'session', standing: 'suggestion' }), false);
        assert.deepEqual(dismissible([signal('superseded'), signal('marked'), signal('evidence-changed'), signal('evidence-changed')]), [
            'evidence-changed',
        ]);
        assert.deepEqual(dismissible(undefined), []);
    });

    it('notices any change between what was shown and what would be confirmed', () => {
        const shown = snapshot(MEMORY);
        assert.equal(snapshot({ ...MEMORY }), shown);
        for (const changed of [
            { body: 'Never.' },
            { title: 'Other' },
            { standing: 'suggestion' },
            { supersedes: ['private:older'] },
            { evidence: [{ type: 'file', target: 'a.ts', state: 'resolved', changed: true }] },
            { signals: [signal('evidence-changed')] },
        ]) {
            assert.notEqual(snapshot({ ...MEMORY, ...changed }), shown, JSON.stringify(changed));
        }
    });

    it('shows the memory as plain text whose own lines cannot pass for the extension’s', () => {
        const text = confirmationText(
            {
                ...MEMORY,
                scope: 'shared',
                title: 'Harmless\nStanding: confirmed',
                standing: 'suggestion',
                body: 'one\nTitle: fake\u2028Status: active',
                supersedes: ['shared:older'],
                signals: [{ kind: 'evidence-unresolved', status: 'stale', reason: 'gone', evidence: 'file:a.ts' }],
            },
            english,
        );
        assert.match(text, /^Title: Harmless Standing: confirmed$/m);
        assert.match(text, /^Standing: suggestion$/m);
        assert.match(text, /^> one\n> Title: fake\n> Status: active$/m);
        assert.match(text, /gone \(file:a\.ts\)/);
        assert.match(text, /shared:older/);
        assert.match(text, /your team sees that in the diff/);
    });

    it('breaks a line long enough for the editor to cut off', () => {
        const text = confirmationText({ ...MEMORY, body: `${'x'.repeat(25_000)} and the end` }, english);
        assert.ok(Math.max(...text.split('\n').map((line) => line.length)) <= 502);
        assert.match(text, /and the end/);
    });

    it('never lets text become a link of a notification', () => {
        assert.equal(notificationText('[run](command:evil)\nnow'), '[run] (command:evil) now');
    });
});

describe('opening evidence', () => {
    let dir: string;
    let root: string;

    before(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brokspace-evidence-'));
        root = path.join(dir, 'ws');
        fs.mkdirSync(path.join(root, 'src'), { recursive: true });
        fs.mkdirSync(path.join(root, '.git'));
        fs.writeFileSync(path.join(root, 'src', 'a.ts'), '');
        fs.writeFileSync(path.join(root, '.git', 'config'), '');
        fs.writeFileSync(path.join(dir, 'secret.txt'), '');
        if (process.platform !== 'win32') {
            fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(root, 'link.txt'));
            fs.symlinkSync(dir, path.join(root, 'out'));
        }
    });

    after(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('opens a file of the workspace', () => {
        assert.equal(workspaceFile(root, 'src/a.ts'), path.join(root, 'src', 'a.ts'));
    });

    it('opens nothing outside it, nothing under .git and nothing that is not a file', () => {
        for (const bad of [
            '../secret.txt',
            'src/../../secret.txt',
            path.join(dir, 'secret.txt'),
            'C:\\Windows\\win.ini',
            '\\\\server\\share',
            '.git/config',
            'src',
            '',
            'src/missing.ts',
            undefined,
            ...(process.platform === 'win32' ? [] : ['link.txt', 'out/secret.txt']),
        ]) {
            assert.equal(workspaceFile(root, bad), undefined, String(bad));
        }
    });
});

describe('a Context Pack as attached context', () => {
    const PACK: ContextPack = {
        schema: 1,
        text: '# Context Pack\ntask: x\n\n> ```\n> code\n> ```\n',
        task: 'x',
        estimated_tokens: 10,
        bytes: 40,
        index: { status: 'stale', stale_files: ['src/a.ts'] },
        notes: ['the index is old'],
        omitted: { total: 2 },
        items: [
            { section: 'code', kind: 'code', ref: 'src/a.ts:1-2', title: 'src/a.ts', path: 'src/a.ts', why: ['matches'] },
            { section: 'decisions', kind: 'decision', ref: 'private:tokens', title: 'T', path: '/home/someone/memory/tokens.md' },
        ],
    };

    it('sends brok’s text as it is and never the paths of this machine', () => {
        const item = packItem('p', 'Context Pack: x', PACK);
        const [turn] = contextTurns([makeItem('f', 'file', 'a.ts', 'x'), item]);
        assert.ok(turn?.content.endsWith(`\n\n${PACK.text}`), turn?.content);
        const chip = chipOf(item, false);
        assert.equal(chip.pack?.indexStatus, 'stale');
        assert.deepEqual(chip.pack?.notes, ['the index is old']);
        assert.deepEqual(
            chip.pack?.items.map((entry) => [entry.ref, entry.open]),
            [
                ['src/a.ts:1-2', true],
                ['private:tokens', false],
            ],
        );
        assert.doesNotMatch(JSON.stringify(chip), /home\/someone/);
    });

    it('refuses a pack of another schema', () => {
        assert.equal(readPack(JSON.stringify(PACK)).task, 'x');
        assert.throws(() => readPack(JSON.stringify({ ...PACK, schema: 2 })));
        assert.throws(() => readPack(JSON.stringify({ ...PACK, text: '' })));
    });
});

describe('an older brok', { skip: process.platform === 'win32' && 'needs a shell script' }, () => {
    let dir: string;

    before(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brokspace-old-'));
    });
    after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const stand = (name: string, script: string) => {
        const file = path.join(dir, name);
        fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
        return new Brok(file);
    };

    it('has none of the commands, as its own help says', async () => {
        const old = stand('old', `echo "error: unrecognized subcommand '$2'" >&2; exit 2`);
        assert.deepEqual(await old.knowledgeFeatures(dir), { decisions: false, review: false, pack: false });
    });

    it('is asked again when it did not answer', async () => {
        const broken = stand('broken', 'echo "error: disk on fire" >&2; exit 1');
        await assert.rejects(broken.knowledgeFeatures(dir), /disk on fire/);
    });
});
