// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepProgress, type TaskDetail, tidy, withLine } from '../../src/core/progress';

test('a step is read from the line that starts it, and only a plausible one', () => {
    assert.deepEqual(stepProgress('[3/6] Semantic search  ✓ Embedding model ready'), { step: 3, total: 6 });
    assert.deepEqual(stepProgress('\u001b[1m[6/6]\u001b[0m Coding agents'), { step: 6, total: 6 });
    assert.equal(stepProgress('Indexed 12/40 files'), undefined);
    assert.equal(stepProgress('[7/6] odd'), undefined);
    assert.equal(stepProgress('[0/6] odd'), undefined);
    assert.equal(stepProgress('[1/0] odd'), undefined);
});

test('a line becomes plain, short text', () => {
    assert.equal(tidy('\u001b[32m✓\u001b[0m Indexed 12 files\r'), '✓ Indexed 12 files');
    assert.equal(tidy('   '), '');
    assert.equal(tidy('x'.repeat(300)).length, 140);
});

test('the task keeps the last step seen while the text follows the output', () => {
    let task: TaskDetail = { title: 'Setting up', text: '', cancellable: true };
    task = withLine(task, '[2/6] Agent');
    task = withLine(task, 'Downloading brok-agent 40%');
    assert.deepEqual([task.text, task.step, task.total], ['Downloading brok-agent 40%', 2, 6]);
    assert.equal(withLine(task, '  '), task);
});
