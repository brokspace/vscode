// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import type { ShardInfo, ShardManifest } from '../../src/core/protocol';
import { previewShard, resolveSource } from '../../src/core/shard-folder';
import { canRemove, enabledKey, filterShards, isBuiltin, isEnabled, isGitSource, permissionsOf, sortShards } from '../../src/core/shards';

// The Shard Hub tab (#162): the local catalog, and the online one marked as coming soon.
const root = path.resolve(__dirname, '..', '..', '..');
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');

const shard = (name: string, over: Partial<ShardInfo> = {}): ShardInfo => ({
    name,
    version: '0.1.0',
    description: `${name} does things`,
    state: 'enabled',
    source: 'https://github.com/someone/x@abc',
    ...over,
});

describe('installed shards', () => {
    it('lists the built-in shard first and the rest by name', () => {
        const sorted = sortShards([shard('zeta'), shard('alpha'), shard('brok-agent', { source: 'builtin' })]);
        assert.deepEqual(
            sorted.map((item) => item.name),
            ['brok-agent', 'alpha', 'zeta'],
        );
    });

    it('does not reorder what it was given', () => {
        const given = [shard('b'), shard('a')];
        sortShards(given);
        assert.equal(given[0]?.name, 'b');
    });

    it('removes only what was installed, never the built-in shard', () => {
        assert.ok(isBuiltin({ source: 'builtin' }));
        assert.ok(!canRemove({ source: 'builtin' }));
        assert.ok(canRemove({ source: '/home/me/shard' }));
        assert.ok(canRemove({ source: null }));
        assert.ok(canRemove({}));
    });

    it('tells a shard that is switched off from one that cannot run', () => {
        assert.ok(isEnabled({ state: 'enabled' }));
        assert.ok(isEnabled({ state: 'skills' }));
        assert.ok(isEnabled({ state: 'missing-binary' }));
        assert.ok(!isEnabled({ state: 'disabled' }));
    });

    it('switches a shard with the key brok reads', () => {
        assert.equal(enabledKey('brok-agent'), 'shards.brok-agent.enabled');
    });

    it('filters by every word of the name or the description', () => {
        const list = [shard('todo-python', { description: 'A todo list' }), shard('git-hooks', { description: 'Hooks for commits' })];
        assert.equal(filterShards(list, '').length, 2);
        assert.deepEqual(
            filterShards(list, 'HOOKS commits').map((item) => item.name),
            ['git-hooks'],
        );
        assert.deepEqual(filterShards(list, 'todo hooks'), []);
    });
});

describe('what a shard asks for', () => {
    const manifest = (over: Partial<ShardManifest>): ShardManifest => ({ name: 'x', version: '1.0.0', description: '', ...over });

    it('lists nothing for a shard that asks for nothing', () => {
        assert.deepEqual(permissionsOf(manifest({})), []);
        assert.deepEqual(permissionsOf(manifest({ permissions: { network: false, process: [], env: [] } })), []);
    });

    it('puts the notable access first: network, programs, writes, secrets', () => {
        const list = permissionsOf(
            manifest({
                permissions: {
                    filesystem: { read: ['src'], write: ['out'] },
                    network: true,
                    process: ['git'],
                    env: ['HOME'],
                    secrets: ['TOKEN'],
                },
                subscribes_to: ['file.changed'],
                publishes_to: ['todo.found'],
            }),
        );
        assert.deepEqual(
            list.map((item) => item.kind),
            ['network', 'process', 'write', 'secrets', 'read', 'env', 'subscribes', 'publishes'],
        );
        assert.deepEqual(
            list.filter((item) => item.notable).map((item) => item.kind),
            ['network', 'process', 'write', 'secrets'],
        );
        assert.deepEqual(list.find((item) => item.kind === 'process')?.values, ['git']);
    });

    it('ignores values of the wrong type instead of failing', () => {
        const odd = manifest({ permissions: { process: 'git' as unknown as string[], env: [1, 'PATH'] as unknown as string[] } });
        assert.deepEqual(
            permissionsOf(odd).map((item) => [item.kind, item.values]),
            [['env', ['PATH']]],
        );
    });
});

describe('the folder a shard is installed from', () => {
    const folder = (files: Record<string, string>): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brok-hub-'));
        for (const [name, text] of Object.entries(files)) {
            fs.writeFileSync(path.join(dir, name), text);
        }
        return dir;
    };

    it('reads its manifest', () => {
        const dir = folder({ 'shard.json': JSON.stringify({ name: 'demo', version: '0.2.0', permissions: { network: true } }) });
        const preview = previewShard('/unused', dir);
        assert.ok(preview.ok);
        assert.equal(preview.ok && preview.manifest.name, 'demo');
        assert.equal(preview.ok && preview.manifest.description, '');
        assert.equal(preview.source, dir);
    });

    it('names what is wrong', () => {
        const empty = folder({});
        assert.deepEqual(previewShard('/unused', empty), { ok: false, source: empty, reason: 'no-manifest' });
        const broken = folder({ 'shard.json': '{ nope' });
        assert.equal(previewShard('/unused', broken).ok, false);
        assert.equal((previewShard('/unused', broken) as { reason: string }).reason, 'invalid');
        const nameless = folder({ 'shard.json': '{"version":"1.0.0"}' });
        assert.equal((previewShard('/unused', nameless) as { reason: string }).reason, 'invalid');
        const file = path.join(empty, 'file.txt');
        fs.writeFileSync(file, 'x');
        assert.equal((previewShard('/unused', file) as { reason: string }).reason, 'not-a-folder');
        assert.equal((previewShard('/unused', path.join(empty, 'missing')) as { reason: string }).reason, 'not-a-folder');
        assert.equal((previewShard('/unused', '   ') as { reason: string }).reason, 'empty');
    });

    it('starts a relative path at the workspace and expands the home folder', () => {
        assert.equal(resolveSource('/work/space', 'shards/demo'), path.resolve('/work/space', 'shards/demo'));
        assert.equal(resolveSource('/work/space', '~/demo'), path.join(os.homedir(), 'demo'));
        assert.equal(resolveSource('/work/space', '  /abs/demo '), path.resolve('/abs/demo'));
    });

    it('never treats a git URL as a folder', () => {
        for (const url of ['https://github.com/a/b', 'ssh://git@host/a/b', 'git@github.com:a/b.git']) {
            assert.ok(isGitSource(url), url);
            assert.equal(resolveSource('/work', url), url);
            assert.equal((previewShard('/work', url) as { reason: string }).reason, 'not-a-folder');
        }
        assert.ok(!isGitSource('/home/me/shard'));
    });
});

describe('the Shard Hub tab', () => {
    const workspace = read('webview/workspace.tsx');
    const hub = read('webview/hub.tsx');

    it('comes right after History', () => {
        assert.match(workspace, /const ORDER: View\[\] = \['chat', 'history', 'hub', 'settings', 'diagnostics'\]/);
        const ids = [...workspace.matchAll(/\{ id: '(\w+)', label: t\(/g)].map((match) => match[1]);
        assert.deepEqual(ids, ['chat', 'history', 'hub', 'settings', 'diagnostics']);
        assert.match(workspace, /id: 'hub', label: t\('Shard Hub'\)/);
    });

    it('marks the online catalog as coming soon and goes nowhere for it', () => {
        assert.match(hub, /t\('Coming soon'\)/);
        assert.doesNotMatch(hub, /\bfetch\(|XMLHttpRequest|WebSocket|openExternal|https?:\/\//);
        // Nothing the page asks of the extension reaches a hub: only brok and the local folder.
        const methods = [...hub.matchAll(/host\.rpc(?:<[^>]*>)?\('(\w+)'/g)].map((match) => match[1]);
        assert.deepEqual([...new Set(methods)].sort(), [
            'chooseShardFolder',
            'installShard',
            'previewShard',
            'refresh',
            'removeShard',
            'setShardEnabled',
            'shardInfo',
        ]);
    });

    it('is reachable from a command, which the side bar and the palette know', () => {
        const manifest = JSON.parse(read('package.json'));
        assert.ok(manifest.contributes.commands.some((command: { command: string }) => command.command === 'brokspace.showShardHub'));
        assert.match(read('src/extension.ts'), /'brokspace\.showShardHub'/);
        assert.match(read('src/webviews.ts'), /type: 'hub\/reveal'/);
        assert.match(workspace, /msg\.type === 'hub\/reveal'/);
    });

    it('asks before it installs or removes, and installs only a folder it showed', () => {
        const extension = read('src/extension.ts');
        // The generic "a shard runs on your machine" question is gone: the consent screen of brok's event replaces it (#221).
        assert.match(extension, /installLinks\.install\(parsed\.source\)/);
        assert.doesNotMatch(extension, /A shard runs on your machine/);
        assert.match(extension, /t\('Remove the shard \{0\}\?'/);
        assert.match(hub, /preview\?\.ok &&\s+run\('install'/);
    });

    it('keeps the five tabs readable by showing icons only below 500px', () => {
        assert.match(read('webview/style.css'), /@container \(max-width: 500px\)\s*\{\s*\.bk-workspace-tab \{/);
    });
});

describe('a shard.json that is not what it should be', () => {
    const folder = (text: string): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brok-hub-'));
        fs.writeFileSync(path.join(dir, 'shard.json'), text);
        return dir;
    };

    it('never lets a field the tab draws be anything but text', () => {
        const dir = folder(
            JSON.stringify({ name: 'x', version: '1', description: { deep: [1] }, authors: 'me', license: ['MIT'], skills: { a: 1 } }),
        );
        const preview = previewShard('/unused', dir);
        assert.ok(preview.ok);
        assert.equal(preview.ok && preview.manifest.description, '');
        assert.deepEqual(preview.ok && preview.manifest.authors, []);
        assert.equal(preview.ok && preview.manifest.license, null);
    });

    it('rejects a file that is not an object, or has no usable name', () => {
        for (const text of ['[]', 'null', '"x"', '{"name":{},"version":"1"}', '{"name":"x","version":1}']) {
            assert.equal((previewShard('/unused', folder(text)) as { reason: string }).reason, 'invalid', text);
        }
    });

    it('does not read a file far bigger than any manifest', () => {
        const big = folder(JSON.stringify({ name: 'x', version: '1', description: 'y'.repeat(300 * 1024) }));
        assert.equal((previewShard('/unused', big) as { reason: string }).reason, 'invalid');
    });
});
