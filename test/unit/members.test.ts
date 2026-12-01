// Brokspace for VS Code. SPDX-License-Identifier: MIT OR Apache-2.0

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { memberCondition, relationshipsOf } from '../../src/core/members';
import type { MemberStatus } from '../../src/core/protocol';

const member = (state: string, more: Partial<MemberStatus> = {}): MemberStatus => ({
    id: 'api',
    root: '/work/api',
    state,
    has_brokspace: false,
    git: null,
    ...more,
});

test('a folder is searched only with its own Brokspace, a clone through brok', () => {
    assert.equal(memberCondition(member('repository')), 'no-brokspace');
    assert.equal(memberCondition(member('directory', { has_brokspace: true })), 'searchable');
    assert.equal(memberCondition(member('repository', { git: 'https://example.com/api.git' })), 'searchable');
    assert.equal(memberCondition(member('not_cloned', { git: 'https://example.com/api.git' })), 'not-cloned');
    assert.equal(memberCondition(member('missing', { has_brokspace: true })), 'missing');
});

test('a member shows the relationships it is on either end of', () => {
    const relationships = [
        { from: 'web', kind: 'consumes_api', to: 'api' },
        { from: 'api', kind: 'uses_library', to: 'money' },
        { from: 'web', kind: 'depends_on', to: 'money' },
    ];
    assert.deepEqual(relationshipsOf('api', relationships), relationships.slice(0, 2));
    assert.deepEqual(relationshipsOf('other', relationships), []);
});

test('a folder brok indexes itself is searched once it is indexed', () => {
    assert.equal(memberCondition(member('directory', { indexed: true })), 'searchable');
    assert.equal(memberCondition(member('directory', { indexed: false })), 'not-indexed');
    assert.equal(memberCondition(member('missing', { indexed: false })), 'missing');
});
