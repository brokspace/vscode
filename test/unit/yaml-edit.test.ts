// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getIn, hashText, lineDiff, setIn, unsetIn, YamlError } from '../../src/core/yaml-edit';

const FILE = `# yaml-language-server: $schema=https://example.test/brok.schema.json
# my own note about this file
version: 1

memory:
  # Remember things
  enabled: true # trailing note
  obsidian:
    folder: Brokspace

index:
  store: auto
sync:
  backend: none
`;

describe('editing brok.yml and keeping what the person wrote', () => {
    it('sets a key and leaves comments, order and blank lines alone', () => {
        const after = setIn(FILE, ['memory', 'obsidian', 'vault'], '~/Vault');
        assert.match(after, /# my own note about this file/);
        assert.match(after, /enabled: true # trailing note/);
        assert.match(after, /# Remember things/);
        assert.equal(getIn(after, ['memory', 'obsidian', 'vault']), '~/Vault');
        assert.equal(getIn(after, ['memory', 'obsidian', 'folder']), 'Brokspace');
        assert.ok(after.indexOf('memory:') < after.indexOf('index:') && after.indexOf('index:') < after.indexOf('sync:'));
        // Only one line was added.
        assert.equal(lineDiff(FILE, after).filter((l) => l.kind === 'add').length, 1);
        assert.equal(lineDiff(FILE, after).filter((l) => l.kind === 'remove').length, 0);
    });

    it('round-trips: an unchanged file is byte for byte the same text', () => {
        assert.equal(setIn(FILE, ['index', 'store'], 'auto'), FILE);
    });

    it('creates the sections a key needs, also where the file has `key:` with nothing after it', () => {
        const after = setIn('memory:\n  obsidian:\nindex:\n  store: auto\n', ['memory', 'obsidian', 'vault'], '/v');
        assert.equal(getIn(after, ['memory', 'obsidian', 'vault']), '/v');
        const fresh = setIn('version: 1\n', ['sync', 'remote', 'bucket'], 'b');
        assert.equal(getIn(fresh, ['sync', 'remote', 'bucket']), 'b');
    });

    it('keeps lists as lists and long lines on one line', () => {
        const long = 'x'.repeat(200);
        const after = setIn(FILE, ['memory', 'obsidian', 'exclude'], ['Private', long]);
        assert.deepEqual(getIn(after, ['memory', 'obsidian', 'exclude']), ['Private', long]);
        assert.ok(after.split('\n').some((line) => line.includes(long)));
    });

    it('removes a key, and the section it leaves empty, and nothing else', () => {
        const withVault = setIn(FILE, ['memory', 'obsidian', 'vault'], '/v');
        const after = unsetIn(withVault, ['memory', 'obsidian', 'vault']);
        assert.equal(after, FILE);
        const gone = unsetIn(FILE, ['memory', 'obsidian', 'folder']);
        assert.equal(getIn(gone, ['memory', 'obsidian']), undefined);
        assert.match(gone, /# trailing note/);
        assert.equal(unsetIn(FILE, ['nope', 'x']), FILE);
    });

    it('refuses what is not YAML or not a section, and changes nothing', () => {
        assert.throws(() => setIn('a: [1\n', ['a', 'b'], 1), YamlError);
        assert.throws(() => setIn('memory: 3\n', ['memory', 'x'], 1), YamlError);
    });

    it('fingerprints the text', () => {
        assert.equal(hashText('a'), hashText('a'));
        assert.notEqual(hashText('a'), hashText('b'));
        assert.match(hashText('a'), /^[0-9a-f]{64}$/);
    });
});

describe('the diff shown before saving', () => {
    it('is empty for the same text and shows context around a change', () => {
        assert.deepEqual(lineDiff('a\nb', 'a\nb'), []);
        const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
        const changed = [...lines];
        changed[10] = 'CHANGED';
        const diff = lineDiff(lines.join('\n'), changed.join('\n'));
        assert.deepEqual(
            diff.filter((l) => l.kind === 'add' || l.kind === 'remove').map((l) => [l.kind, l.text]),
            [
                ['remove', 'line 10'],
                ['add', 'CHANGED'],
            ],
        );
        assert.equal(diff.filter((l) => l.kind === 'same').length, 4);
        assert.equal(diff.filter((l) => l.kind === 'gap').length, 2);
    });
});
