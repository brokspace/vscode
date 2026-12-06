// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ShardDetails } from '../../src/core/protocol';
import { cleanManifest } from '../../src/core/shards';
import { DetailsBody, PreviewCard } from '../../webview/hub';

// The Shard Hub renders what a shard.json says, and a shard.json comes from a folder nobody vetted (#162).
const root = path.resolve(__dirname, '..', '..', '..');
// The webview's `t` reads the strings the extension puts on `window`: none here, so the English text shows.
(globalThis as { window?: unknown }).window = {};
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');

/** What a hostile or sloppy file can put where a string is expected. */
const odd = {
    name: 'odd',
    version: '1.0.0',
    description: { text: 'not a string' },
    authors: [{ name: 'x' }, 'Ada'],
    license: { id: 'MIT' },
    repository: 42,
    skills: 'skills',
    permissions: { network: 'yes', process: { 0: 'git' }, filesystem: 'everything', env: [1, 'PATH'] },
    subscribes_to: { topic: 'a' },
};

describe('a manifest the tab draws', () => {
    it('keeps only strings, lists of strings and the network flag', () => {
        const manifest = cleanManifest(odd);
        assert.ok(manifest);
        assert.equal(manifest.description, '');
        assert.deepEqual(manifest.authors, ['Ada']);
        assert.equal(manifest.license, null);
        assert.equal(manifest.repository, null);
        assert.deepEqual(manifest.skills, []);
        assert.equal(manifest.permissions?.network, false);
        assert.deepEqual(manifest.permissions?.env, ['PATH']);
        assert.deepEqual(manifest.subscribes_to, []);
    });

    it('wants a name and a version, and an object', () => {
        for (const value of [
            null,
            'text',
            3,
            [],
            {},
            { name: 'x' },
            { version: '1' },
            { name: 1, version: '1' },
            { name: 'x', version: {} },
        ]) {
            assert.equal(cleanManifest(value), undefined, JSON.stringify(value));
        }
    });

    it('draws the preview of a malformed manifest without throwing', () => {
        const manifest = cleanManifest(odd);
        assert.ok(manifest);
        const html = renderToStaticMarkup(
            React.createElement(PreviewCard, {
                preview: { ok: true, source: '/x', manifest },
                busy: undefined,
                onInstall: () => undefined,
            }),
        );
        assert.match(html, /odd/);
        assert.doesNotMatch(html, /object Object/);
    });

    it('draws the details of a malformed manifest without throwing', () => {
        const detail = { manifest: odd, source: 'builtin', skills: [] } as unknown as ShardDetails;
        const html = renderToStaticMarkup(React.createElement(DetailsBody, { detail }));
        assert.doesNotMatch(html, /object Object/);
        assert.match(html, /Built in with brok/);
        const broken = renderToStaticMarkup(
            React.createElement(DetailsBody, { detail: { manifest: null, skills: [] } as unknown as ShardDetails }),
        );
        assert.match(broken, /could not be read/);
    });

    it('tells a screen reader which permissions deserve attention', () => {
        const manifest = cleanManifest({
            name: 'n',
            version: '1',
            permissions: { network: true, filesystem: { read: ['src'] } },
        });
        assert.ok(manifest);
        const html = renderToStaticMarkup(React.createElement(DetailsBody, { detail: { manifest, skills: [] } }));
        const rows = html.split('<li').slice(1);
        assert.equal(rows.length, 2);
        assert.match(rows[0], /Warning:.*Uses the network/);
        assert.doesNotMatch(rows[1], /Warning:/);
    });
});

describe('the Shard Hub actions', () => {
    const hub = read('webview/hub.tsx');
    const extension = read('src/extension.ts');

    it('says which shard a button acts on', () => {
        for (const label of ['Details of {0}', 'Remove {0}', 'Disable {0}', 'Enable {0}']) {
            assert.ok(hub.includes(`t('${label}', shard.name)`), label);
        }
        // aria-controls points at a panel that exists only while it is open.
        assert.match(hub, /aria-controls=\{expanded \?/);
    });

    it('reports what brok did when a shard is removed, not that it was asked', () => {
        assert.match(extension, /const runQuiet = async \(args: string\[\], success: string\): Promise<boolean>/);
        assert.match(extension, /return runQuiet\(\['shard', 'remove', name\]/);
    });

    it('keeps one broken tab from taking the others with it', () => {
        const workspace = read('webview/workspace.tsx');
        assert.match(workspace, /getDerivedStateFromError/);
        assert.match(workspace, /<Contained>\s*<HubApp/);
    });
});
