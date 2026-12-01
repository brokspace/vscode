// Brokspace for VS Code. SPDX-License-Identifier: MIT OR Apache-2.0

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryScopes } from '../../src/core/isolation';

test('an isolated workspace offers no global memories', () => {
    assert.deepEqual(memoryScopes(true), ['private', 'shared']);
    // An older brok does not say: everything is offered, as before.
    assert.deepEqual(memoryScopes(undefined), ['private', 'shared', 'global']);
    assert.deepEqual(memoryScopes(false), ['private', 'shared', 'global']);
});
