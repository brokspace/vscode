// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { announcement, changelogFile, compareVersions } from '../../src/core/whatsnew';

test('versions compare by number, not by text', () => {
    assert.equal(compareVersions('0.9.0', '0.10.0'), -1);
    assert.equal(compareVersions('1.0.0', '1.0'), 0);
    assert.equal(compareVersions('0.8.1', '0.8.0'), 1);
    assert.equal(compareVersions('0.8.0-beta', '0.8.0'), 0);
    assert.equal(compareVersions('dev', '0.8.0'), 0);
});

test('an update is announced once, a first install and a downgrade are not', () => {
    assert.equal(announcement(undefined, '0.8.0'), 'first-install');
    assert.equal(announcement('0.7.0', '0.8.0'), 'updated');
    assert.equal(announcement('0.8.0', '0.8.0'), 'none');
    assert.equal(announcement('0.9.0', '0.8.0'), 'none');
});

test('the changelog is found whatever its case, as vsce lower-cases it (#246)', () => {
    assert.equal(changelogFile(['package.json', 'changelog.md', 'readme.md']), 'changelog.md');
    assert.equal(changelogFile(['CHANGELOG.md', 'changelog.md']), 'CHANGELOG.md');
    assert.equal(changelogFile(['Changelog.MD']), 'Changelog.MD');
    assert.equal(changelogFile(['README.md', 'dist']), undefined);
});
