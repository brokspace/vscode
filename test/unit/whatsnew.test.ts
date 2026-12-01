// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { announcement, compareVersions } from '../../src/core/whatsnew';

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
