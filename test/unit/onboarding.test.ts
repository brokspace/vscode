// Brokspace for VS Code. SPDX-License-Identifier: MIT OR Apache-2.0

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { checklist, emptyProgress, isActive, readProgress } from '../../src/core/onboarding';
import type { BrokspaceState } from '../../src/webview-protocol';

const info = { found: true, path: 'brok', version: '0.6.0' };
const ready = (llm?: string): BrokspaceState => ({
    kind: 'ready',
    info,
    status: {
        version: '0.6.0',
        initialized: true,
        llm: llm ? { provider: llm } : undefined,
        memory: { enabled: true, sessions: true, global: false, counts: { private: 0, shared: 0, global: 0 } },
    },
});
const status = (steps: ReturnType<typeof checklist>, id: string) => steps.find((s) => s.id === id)?.status;

test('a fresh install walks the required steps in order', () => {
    const progress = emptyProgress();
    assert.equal(status(checklist({ kind: 'no-brok', info: { ...info, found: false } }, progress), 'local'), 'current');
    const acknowledged = { ...progress, acknowledged: true };
    assert.equal(status(checklist({ kind: 'no-brok', info: { ...info, found: false } }, acknowledged), 'brok'), 'current');
    assert.equal(status(checklist({ kind: 'no-folder' }, acknowledged), 'folder'), 'current');
    assert.equal(status(checklist({ kind: 'not-initialized', info }, acknowledged), 'workspace'), 'current');
    assert.equal(status(checklist(ready(), acknowledged), 'first'), 'current');
});

test('an existing install and workspace are detected as done', () => {
    const steps = checklist(ready('ollama'), { ...emptyProgress(), acknowledged: true });
    for (const id of ['brok', 'folder', 'workspace', 'model']) {
        assert.equal(status(steps, id), 'done');
    }
});

test('a model brok cannot use is not done', () => {
    const base = ready('ollama') as Extract<BrokspaceState, { kind: 'ready' }>;
    const withModel = (state: string): BrokspaceState => ({
        ...base,
        status: {
            ...base.status,
            readiness: {
                text_search: { state: 'ready' },
                meaning_search: { state: 'ready', embedded: 1, chunks: 1 },
                agent: { state: 'ready' },
                model: { state },
            },
        },
    });
    for (const state of ['unreachable', 'not_installed', 'missing_key', 'not_configured']) {
        assert.equal(status(checklist(withModel(state), emptyProgress()), 'model'), 'todo', state);
    }
    // A hosted model is not contacted, and a newer brok may say something else.
    for (const state of ['ready', 'unchecked', 'something_new']) {
        assert.equal(status(checklist(withModel(state), emptyProgress()), 'model'), 'done', state);
    }
});

test('a setup cancelled while indexing is not done', () => {
    const base = ready() as Extract<BrokspaceState, { kind: 'ready' }>;
    const withNext = (code: string): BrokspaceState => ({
        ...base,
        status: {
            ...base.status,
            readiness: {
                text_search: { state: 'ready' },
                meaning_search: { state: 'embedding', embedded: 0, chunks: 8 },
                agent: { state: 'stopped' },
                model: { state: 'ready' },
                next_action: { code },
            },
        },
    });
    const progress = { ...emptyProgress(), acknowledged: true };
    for (const code of ['index_workspace', 'finish_indexing']) {
        assert.equal(status(checklist(withNext(code), progress), 'workspace'), 'current', code);
    }
    assert.equal(status(checklist(withNext('start'), progress), 'workspace'), 'done');
});

test('optional steps never block and can be skipped', () => {
    const progress = { ...emptyProgress(), acknowledged: true, skipped: ['model' as const] };
    const steps = checklist(ready(), progress);
    assert.equal(status(steps, 'model'), 'skipped');
    assert.equal(status(steps, 'first'), 'current');
    assert.equal(status(checklist(ready(), { ...progress, skipped: [] }), 'model'), 'todo');
});

test('an outdated brok is not done', () => {
    assert.equal(status(checklist({ kind: 'outdated', info }, { ...emptyProgress(), acknowledged: true }), 'brok'), 'current');
});

test('the checklist goes away after the first answer or when closed', () => {
    assert.equal(isActive(ready(), emptyProgress()), true);
    assert.equal(isActive(ready(), { ...emptyProgress(), firstAnswer: true }), false);
    assert.equal(isActive({ kind: 'no-folder' }, { ...emptyProgress(), firstAnswer: true }), true);
    assert.equal(isActive(ready(), { ...emptyProgress(), dismissed: true }), false);
    assert.equal(isActive({ kind: 'loading' }, emptyProgress()), false);
});

test('asked for again, the checklist shows until it is closed', () => {
    const finished = { ...emptyProgress(), acknowledged: true, firstAnswer: true };
    assert.equal(isActive(ready('ollama'), { ...finished, reopened: true }), true);
    // Also for someone who was never guided: a model was already configured.
    assert.equal(isActive(ready('ollama'), { ...emptyProgress(), reopened: true }), true);
    assert.equal(isActive({ kind: 'loading' }, { ...finished, reopened: true }), false);
    assert.equal(readProgress({ ...finished, reopened: true }).reopened, true);
});

test('stored progress ignores garbage', () => {
    assert.deepEqual(readProgress(null), emptyProgress());
    assert.deepEqual(readProgress({ version: 2 }), emptyProgress());
    assert.deepEqual(readProgress({ version: 1, acknowledged: true, skipped: ['model', 'nope', 3] }).skipped, ['model']);
});

test('brok is checked before a folder is open', () => {
    const progress = { ...emptyProgress(), acknowledged: true };
    const missing = { found: false, path: 'brok' };
    const without = checklist({ kind: 'no-brok', info: missing, folder: false }, progress);
    assert.equal(status(without, 'brok'), 'current');
    assert.equal(status(without, 'folder'), 'todo');
    assert.equal(status(checklist({ kind: 'no-brok', info: missing, folder: true }, progress), 'folder'), 'done');
    const installed = checklist({ kind: 'no-folder', info }, progress);
    assert.equal(status(installed, 'brok'), 'done');
    assert.equal(status(installed, 'folder'), 'current');
});
