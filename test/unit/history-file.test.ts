// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { writeHistory } from '../../src/core/brok';

const TURNS = [
    { role: 'user' as const, content: 'where is the token checked? it is SECRET' },
    { role: 'assistant' as const, content: 'In src/auth.' },
];

describe('the history of a conversation handed to brok', () => {
    it('is a file in a folder of its own, not in the system temp folder', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brokspace-history-test-'));
        try {
            const history = writeHistory(TURNS, tmp);
            assert.notEqual(path.dirname(history.file), tmp, 'a name in the shared folder can be listed and read');
            assert.equal(path.dirname(path.dirname(history.file)), tmp);
            assert.deepEqual(JSON.parse(fs.readFileSync(history.file, 'utf8')), TURNS);
            history.remove();
            assert.deepEqual(fs.readdirSync(tmp), [], 'the folder goes away with the file');
            history.remove(); // twice is fine
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('can be read by the user alone', { skip: process.platform === 'win32' && 'POSIX modes' }, () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brokspace-history-test-'));
        const before = process.umask(0o000); // the worst case: a mask that hides nothing
        try {
            const history = writeHistory(TURNS, tmp);
            assert.equal(fs.statSync(history.file).mode & 0o777, 0o600);
            assert.equal(fs.statSync(path.dirname(history.file)).mode & 0o777, 0o700);
            history.remove();
        } finally {
            process.umask(before);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('is made new each time, and nothing is left when it cannot be written', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brokspace-history-test-'));
        try {
            const a = writeHistory(TURNS, tmp);
            const b = writeHistory(TURNS, tmp);
            assert.notEqual(a.file, b.file);
            a.remove();
            b.remove();
            const circular: Record<string, unknown> = {};
            circular.self = circular;
            assert.throws(() => writeHistory([circular as never], tmp));
            assert.deepEqual(fs.readdirSync(tmp), []);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
