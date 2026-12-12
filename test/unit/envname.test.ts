// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkEnvName, envState, looksLikeSecret } from '../../src/core/envname';

/** Shapes of keys that must never be taken for the name of a variable (made up, not real credentials). */
const SECRETS = [
    'AKIAIOSFODNN7EXAMPLE',
    'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    'ghp_0123456789abcdefghijklmnopqrstuvwxyz',
    'sk-proj-0123456789abcdef',
    'xoxb-1234-5678-abcdef',
    'eyJhbGciOiJIUzI1NiJ9.e30.abc',
    'Bearer abc.def',
    '-----BEGIN PRIVATE KEY-----',
    'AbCdEf0123456789AbCdEf0123',
    'a b',
    'AIzaSyA-0123456789abcdefghijklmnopqrstu',
];

describe('names of environment variables', () => {
    it('accepts what a person would name a variable', () => {
        for (const name of ['AWS_ACCESS_KEY_ID', 'OBSIDIAN_API_KEY', '_X', 'my_token', 'R2_SECRET_ACCESS_KEY']) {
            assert.equal(checkEnvName(name), undefined, name);
        }
    });

    it('refuses an empty name and a name that is not one', () => {
        assert.equal(checkEnvName(' '), 'empty');
        assert.equal(checkEnvName('1ABC'), 'not-a-name');
        assert.equal(checkEnvName('A-B'), 'not-a-name');
        assert.equal(checkEnvName('${HOME}'), 'not-a-name');
    });

    it('refuses anything shaped like a key, without echoing it', () => {
        for (const secret of SECRETS) {
            assert.equal(looksLikeSecret(secret), true, secret);
            assert.equal(checkEnvName(secret), 'looks-like-secret', secret);
        }
    });

    it('says whether a variable is set, never what it holds', () => {
        const env = { SET_ONE: 'shh-the-value', EMPTY_ONE: '' };
        assert.equal(envState('SET_ONE', env), 'set');
        assert.equal(envState('EMPTY_ONE', env), 'empty');
        assert.equal(envState('GONE', env), 'missing');
        assert.equal(envState('not a name', env), 'missing');
        assert.ok(!JSON.stringify([envState('SET_ONE', env)]).includes('shh'));
    });
});
