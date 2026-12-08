// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { localCommand } from '../../src/core/layout';
import {
    type BusEvent,
    commandLineLimit,
    concurrencyOf,
    controlPayload,
    countByState,
    elapsedMs,
    filterRuns,
    formatDuration,
    logText,
    parseBusLine,
    progress,
    queuePosition,
    RunTable,
    skillBody,
    sortRuns,
    startPayload,
    startProblem,
    stateText,
    stepText,
    suggestName,
    timeline,
    validConcurrency,
} from '../../src/core/runs';

const t = (text: string, ...args: (string | number)[]) => text.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));

let clock = 1_000;
const tick = (): number => {
    clock += 10;
    return clock;
};
const run = (id: string, name: string, state: string, extra: Record<string, unknown> = {}) => ({
    id,
    name,
    state,
    created_at_ms: 1000,
    ...extra,
});
const runEvent = (event: string, info: ReturnType<typeof run>, topic = 'agent:run.event', source = 'brok-agent'): BusEvent => ({
    topic,
    source,
    timestamp_ms: tick(),
    payload: { type: 'run', event, run: info },
});
const stepEvent = (runId: string, id: string, state: string, extra: Record<string, unknown> = {}): BusEvent => ({
    topic: 'agent:run.event',
    source: 'brok-agent',
    timestamp_ms: tick(),
    payload: { type: 'step', run_id: runId, id, kind: 'read', label: `label ${id}`, state, ...extra },
});

describe('the bus lines', () => {
    it('reads an event and ignores anything else', () => {
        const event = parseBusLine('{"id":"1","topic":"agent:run.event","source":"brok-agent","timestamp_ms":5,"payload":{}}');
        assert.equal(event?.topic, 'agent:run.event');
        assert.equal(parseBusLine('not json'), undefined);
        assert.equal(parseBusLine('{"topic":3}'), undefined);
        assert.equal(parseBusLine('[]'), undefined);
        assert.equal(parseBusLine('null'), undefined);
    });
});

describe('the run table', () => {
    it('follows a named run from queued to done, with its steps', () => {
        const table = new RunTable();
        assert.ok(table.apply(runEvent('queued', run('a', 'notes', 'queued'))));
        assert.equal(table.get('a')?.controllable, true);
        assert.equal(table.get('a')?.state, 'queued');
        table.apply(runEvent('started', run('a', 'notes', 'running', { started_at_ms: 1100 })));
        table.apply(stepEvent('a', 'search', 'running'));
        table.apply(stepEvent('a', 'search', 'done', { duration_ms: 12 }));
        table.apply(stepEvent('a', 'model', 'running'));
        const midway = table.get('a');
        assert.deepEqual(
            midway?.steps.map((step) => [step.id, step.state, step.durationMs]),
            [
                ['search', 'done', 12],
                ['model', 'running', undefined],
            ],
        );
        assert.deepEqual(progress(midway as never), { done: 1, total: 2 });
        table.apply(stepEvent('a', 'model', 'done', { duration_ms: 800 }));
        table.apply(runEvent('finished', run('a', 'notes', 'done', { started_at_ms: 1100, ended_at_ms: 2100 })));
        const done = table.get('a');
        assert.equal(done?.state, 'done');
        assert.equal(done?.endedAt, 2100);
        assert.deepEqual(progress(done as never), { done: 2, total: 2 });
        assert.deepEqual(
            done?.log.map((entry) => entry.type),
            ['run', 'run', 'step', 'step', 'step', 'step', 'run'],
        );
    });

    it('marks a run of the brok command as one that cannot be controlled', () => {
        const table = new RunTable();
        table.apply(runEvent('started', run('c', 'ask', 'running'), 'brok:run.event', 'operator'));
        assert.equal(table.get('c')?.controllable, false);
        assert.equal(table.get('c')?.source, 'operator');
    });

    it('keeps the failure of a run, masked as brok sent it', () => {
        const table = new RunTable();
        table.apply(runEvent('started', run('f', 'x', 'running')));
        table.apply(stepEvent('f', 'model', 'failed', { detail: 'model refused' }));
        table.apply(runEvent('failed', run('f', 'x', 'failed', { error: 'model refused', ended_at_ms: 1500 })));
        assert.equal(table.get('f')?.error, 'model refused');
        assert.equal(table.get('f')?.steps[0]?.detail, 'model refused');
        // A resumed run has no error left.
        table.apply(runEvent('resumed', run('f', 'x', 'queued')));
        assert.equal(table.get('f')?.error, undefined);
        assert.equal(table.get('f')?.endedAt, undefined);
    });

    it('gives a run started here its Quick Skills and model, by name', () => {
        const table = new RunTable();
        table.expect('plan + write', ['plan', 'write'], 'ollama', 1);
        table.apply(runEvent('queued', run('s', 'other', 'queued')));
        assert.equal(table.get('s')?.plan, undefined);
        table.apply(runEvent('queued', run('p', 'plan + write', 'queued')));
        assert.deepEqual(table.get('p')?.plan, ['plan', 'write']);
        assert.equal(table.get('p')?.requested, 'ollama');
        // Claimed once.
        table.apply(runEvent('queued', run('q', 'plan + write', 'queued')));
        assert.equal(table.get('q')?.plan, undefined);
    });

    it('lists the steps a run will take until they happen', () => {
        const table = new RunTable();
        table.expect('seq', ['plan', 'write'], undefined, 1);
        table.apply(runEvent('started', run('s', 'seq', 'running')));
        table.apply(stepEvent('s', 'skill-1', 'done', { skill: 'plan', kind: 'network', duration_ms: 5 }));
        const rows = timeline(table.get('s') as never);
        assert.deepEqual(
            rows.map((row) => [row.id, row.state]),
            [
                ['skill-1', 'done'],
                ['skill-2', 'pending'],
            ],
        );
        assert.equal(stepText(rows[1] as never, t), 'Quick Skill write');
        assert.deepEqual(progress(table.get('s') as never), { done: 1, total: 2 });
        const plain = new RunTable();
        plain.apply(runEvent('started', run('p', 'plain', 'running')));
        assert.deepEqual(
            timeline(plain.get('p') as never).map((row) => row.id),
            ['search', 'model'],
        );
    });

    it('ignores steps of a run it never saw, and events it does not know', () => {
        const table = new RunTable();
        assert.equal(table.apply(stepEvent('nobody', 'search', 'running')), false);
        assert.equal(table.apply({ topic: 'file:changed', source: 'x', timestamp_ms: 1, payload: {} }), false);
        assert.equal(table.apply(runEvent('started', run('', 'x', 'running'))), false);
        assert.equal(table.apply(runEvent('started', run('z', 'x', 'exploding'))), false);
        assert.equal(table.all().length, 0);
    });

    it('collects the streamed answer, even when a chunk comes before the run', () => {
        const table = new RunTable();
        const chunk = (text: string): BusEvent => ({
            topic: 'agent:ask.chunk',
            source: 'brok-agent',
            timestamp_ms: 1,
            correlation_id: 'r',
            payload: { text },
        });
        table.apply(chunk('Hel'));
        table.apply(runEvent('started', run('r', 'x', 'running')));
        table.apply(chunk('lo'));
        assert.equal(table.get('r')?.answer, 'Hello');
        table.apply({
            topic: 'agent:ask.done',
            source: 'brok-agent',
            timestamp_ms: 2,
            correlation_id: 'r',
            payload: { provider: 'ollama', model: 'qwen', sources: [{}, {}], usage: { input_tokens: 10, output_tokens: 3 } },
        });
        const finished = table.get('r');
        assert.equal(finished?.provider, 'ollama');
        assert.equal(finished?.model, 'qwen');
        assert.equal(finished?.sources, 2);
        assert.deepEqual(finished?.usage, { input: 10, output: 3 });
    });

    it('cuts an answer that grows without end', () => {
        const table = new RunTable();
        table.apply(runEvent('started', run('r', 'x', 'running')));
        const big = 'x'.repeat(40_000);
        for (const _ of [1, 2, 3]) {
            table.apply({ topic: 'agent:ask.chunk', source: 'a', timestamp_ms: 1, correlation_id: 'r', payload: { text: big } });
        }
        assert.equal(table.get('r')?.answer.length, 64_000);
        assert.equal(table.get('r')?.answerTruncated, true);
    });

    it('ends the runs of the agent when the bus goes away, never those of brok', () => {
        const table = new RunTable();
        table.apply(runEvent('started', run('a', 'agent run', 'running')));
        table.apply(runEvent('queued', run('b', 'queued run', 'queued')));
        table.apply(runEvent('started', run('c', 'ask', 'running'), 'brok:run.event', 'operator'));
        table.apply(runEvent('finished', run('d', 'done run', 'done', { ended_at_ms: 1200 })));
        assert.ok(table.connectionLost(9000));
        assert.equal(table.get('a')?.state, 'stopped');
        assert.equal(table.get('b')?.state, 'stopped');
        assert.equal(table.get('c')?.state, 'running');
        assert.equal(table.get('d')?.state, 'done');
        assert.equal(logText(table.get('a')?.log.at(-1) as never, t), 'Lost contact with Brokspace');
        assert.equal(table.connectionLost(9100), false);
        // The agent is back and says the run was alive after all.
        table.apply(runEvent('finished', run('a', 'agent run', 'done', { ended_at_ms: 9500 })));
        assert.equal(table.get('a')?.state, 'done');
    });

    it('drops the runs that ended, and keeps the ones that work', () => {
        const table = new RunTable();
        table.apply(runEvent('started', run('a', 'a', 'running')));
        table.apply(runEvent('finished', run('b', 'b', 'done')));
        assert.equal(table.clearEnded(), 1);
        assert.deepEqual(
            table.all().map((r) => r.id),
            ['a'],
        );
        assert.equal(table.clearEnded(), 0);
    });

    it('keeps at most 200 runs, dropping the oldest that ended first', () => {
        const table = new RunTable();
        table.apply(runEvent('started', run('keep', 'keep', 'running')));
        for (let i = 0; i < 205; i++) {
            table.apply(runEvent('finished', run(`r${i}`, `r${i}`, 'done', { ended_at_ms: 2000 + i })));
        }
        assert.ok(table.all().length <= 200);
        assert.ok(table.get('keep'));
        assert.equal(table.get('r0'), undefined);
        assert.ok(table.get('r204'));
    });
});

describe('what the lists show', () => {
    const table = new RunTable();
    table.apply(runEvent('queued', run('q2', 'second', 'queued', { created_at_ms: 3000 })));
    table.apply(runEvent('queued', run('q1', 'first', 'queued', { created_at_ms: 2000 })));
    table.apply(runEvent('started', run('r', 'working', 'running', { started_at_ms: 1500 })));
    table.apply(runEvent('paused', run('p', 'paused', 'paused', { started_at_ms: 1500 })));
    table.apply(runEvent('finished', run('d1', 'older', 'done', { started_at_ms: 1000, ended_at_ms: 2000 })));
    table.apply(runEvent('failed', run('f', 'newer', 'failed', { started_at_ms: 1000, ended_at_ms: 5000, error: 'x' })));
    const all = table.all();

    it('puts what works first and what ended last, newest first', () => {
        assert.deepEqual(
            all.map((r) => r.id),
            ['r', 'p', 'q1', 'q2', 'f', 'd1'],
        );
        assert.deepEqual(
            sortRuns([...all].reverse()).map((r) => r.id),
            all.map((r) => r.id),
        );
    });

    it('counts and filters by state', () => {
        assert.deepEqual(countByState(all), { all: 6, running: 1, queued: 2, paused: 1, done: 1, failed: 1, stopped: 0 });
        assert.deepEqual(
            filterRuns(all, 'queued').map((r) => r.id),
            ['q1', 'q2'],
        );
        assert.equal(filterRuns(all, 'all').length, 6);
    });

    it('says where a queued run waits, never a run that does not wait', () => {
        const byId = (id: string) => all.find((r) => r.id === id) as never;
        assert.equal(queuePosition(all, byId('q1')), 1);
        assert.equal(queuePosition(all, byId('q2')), 2);
        assert.equal(queuePosition(all, byId('r')), undefined);
    });

    it('times a run: waiting, working, ended', () => {
        const byId = (id: string) => all.find((r) => r.id === id) as never;
        assert.equal(elapsedMs(byId('q1'), 5000), 3000);
        assert.equal(elapsedMs(byId('r'), 4000), 2500);
        assert.equal(elapsedMs(byId('d1'), 99_999), 1000);
    });

    it('writes durations in units every language reads', () => {
        assert.equal(formatDuration(850), '850 ms');
        assert.equal(formatDuration(4200), '4.2 s');
        assert.equal(formatDuration(42_000), '42 s');
        assert.equal(formatDuration(72_000), '1 min 12 s');
        assert.equal(formatDuration(7_500_000), '2 h 5 min');
    });

    it('words states, steps and log lines', () => {
        assert.equal(stateText('queued', t), 'Queued');
        assert.equal(stepText({ id: 'search', label: 'Search the workspace index' }, t), 'Search the workspace index');
        assert.equal(stepText({ id: 'model', label: 'Answer with claude (agent CLI)' }, t), 'Ask the model');
        assert.equal(stepText({ id: 'rerank', label: 'Rerank' }, t), 'Rerank');
        assert.equal(logText({ at: 1, type: 'run', event: 'paused' }, t), 'Paused');
        assert.equal(logText({ at: 1, type: 'step', id: 'model', label: 'm', state: 'failed' }, t), 'Ask the model: Failed');
    });
});

describe('starting and controlling a run', () => {
    it('builds the start command with the Quick Skills as brok-agent takes them', () => {
        const payload = JSON.parse(
            startPayload({
                name: ' notes ',
                prompt: ' write the notes ',
                provider: 'ollama',
                skills: [
                    { name: 'plan', instructions: 'Plan.' },
                    { name: 'write', instructions: 'Write.' },
                ],
            }),
        );
        assert.deepEqual(payload, {
            action: 'start',
            name: 'notes',
            ask: { prompt: 'write the notes', provider: 'ollama' },
            skills: [
                { name: 'plan', instructions: 'Plan.' },
                { name: 'write', instructions: 'Write.' },
            ],
        });
        const plain = JSON.parse(startPayload({ name: 'a', prompt: 'b', skills: [] }));
        assert.deepEqual(plain, { action: 'start', name: 'a', ask: { prompt: 'b' } });
    });

    it('builds the control commands', () => {
        assert.deepEqual(JSON.parse(controlPayload('pause', 'abc')), { action: 'pause', id: 'abc' });
        assert.deepEqual(JSON.parse(controlPayload('stop', 'abc')), { action: 'stop', id: 'abc' });
    });

    it('refuses what brok-agent would refuse, before asking it', () => {
        const ok = { name: 'a', prompt: 'b', skills: [] };
        assert.equal(startProblem(ok), undefined);
        assert.equal(startProblem({ ...ok, name: '  ' }), 'name-empty');
        assert.equal(startProblem({ ...ok, name: 'x'.repeat(81) }), 'name-long');
        assert.equal(startProblem({ ...ok, name: 'x'.repeat(80) }), undefined);
        assert.equal(startProblem({ ...ok, name: 'a\nb' }), 'name-control');
        assert.equal(startProblem({ ...ok, prompt: ' ' }), 'prompt-empty');
        assert.equal(startProblem({ ...ok, prompt: 'x'.repeat(16_001) }), 'prompt-long');
        const skill = { name: 's', instructions: '' };
        assert.equal(startProblem({ ...ok, skills: Array(17).fill(skill) }), 'skills-many');
        assert.equal(startProblem({ ...ok, skills: Array(16).fill(skill) }), undefined);
    });

    it('fits the payload in a command line', () => {
        assert.ok(commandLineLimit('win32') < commandLineLimit('linux'));
    });

    it('names an agent that has no name', () => {
        assert.equal(suggestName('  Write   the notes ', []), 'Write the notes');
        assert.equal(suggestName('q', ['plan', 'write']), 'plan + write');
        assert.ok([...suggestName('w'.repeat(100), [])].length <= 40);
    });

    it('reads the instructions out of what `brok skill show` prints', () => {
        assert.equal(skillBody('plan (user-invoked, workspace)\n# Plan\n\nDo it.\n'), '# Plan\n\nDo it.');
        assert.equal(skillBody('plan (x)\r\nbody\r\n'), 'body');
        assert.equal(skillBody(''), '');
    });
});

describe('the concurrency limit', () => {
    it('reads agents.max_concurrent, defaulting to the agent default', () => {
        assert.equal(concurrencyOf({}), 2);
        assert.equal(concurrencyOf(undefined), 2);
        assert.equal(concurrencyOf({ shards: { 'brok-agent': { settings: { agents: { max_concurrent: 4 } } } } }), 4);
        // brok-agent reads 0 as 1.
        assert.equal(concurrencyOf({ shards: { 'brok-agent': { settings: { agents: { max_concurrent: 0 } } } } }), 1);
    });

    it('accepts whole numbers from 1 to 16', () => {
        assert.equal(validConcurrency(1), 1);
        assert.equal(validConcurrency(16), 16);
        for (const bad of [0, 17, 1.5, '3', null, Number.NaN]) {
            assert.equal(validConcurrency(bad), undefined, String(bad));
        }
    });
});

describe('the manifest', () => {
    const root = path.resolve(__dirname, '..', '..', '..');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const { views, viewsWelcome, menus, commands, configuration } = manifest.contributes;
    const ids = (container: string) => views[container].map((view: { id: string }) => view.id);

    it('replaces the Shards view with Brok Agents in both containers', () => {
        assert.ok(ids('brokspace').includes('brokspace.agents'));
        assert.ok(ids('brokspace-fallback').includes('brokspace.agents.fallback'));
        const text = JSON.stringify({ views, viewsWelcome, menus });
        assert.doesNotMatch(text, /brokspace\.shards/);
        assert.equal(localCommand('brokspace.agents.focus', false), 'brokspace.agents.fallback.focus');
        assert.equal(localCommand('brokspace.agents.focus', true), 'brokspace.agents.focus');
    });

    it('declares the commands its menus use, and the title actions the view needs', () => {
        const declared = new Set(commands.map((c: { command: string }) => c.command));
        for (const id of [
            'brokspace.openAgents',
            'brokspace.newAgent',
            'brokspace.pauseRun',
            'brokspace.resumeRun',
            'brokspace.stopRun',
            'brokspace.clearRuns',
        ]) {
            assert.ok(declared.has(id), id);
        }
        const titled = menus['view/title']
            .filter((m: { when: string }) => /agents/.test(m.when))
            .map((m: { command: string }) => m.command);
        assert.deepEqual(titled.sort(), ['brokspace.clearRuns', 'brokspace.newAgent', 'brokspace.openAgents']);
        const item = menus['view/item/context'].filter((m: { when: string }) => /agents/.test(m.when));
        assert.deepEqual(item.map((m: { command: string }) => m.command).sort(), [
            'brokspace.pauseRun',
            'brokspace.resumeRun',
            'brokspace.stopRun',
        ]);
        for (const entry of item) {
            assert.match(entry.when, /controllable/, 'only a named run can be controlled');
        }
    });

    it('has the notification setting, off or failures or all, quiet by default', () => {
        const setting = configuration.properties['brokspace.notifications.steps'];
        assert.deepEqual(setting.enum, ['off', 'failures', 'all']);
        assert.equal(setting.default, 'failures');
        assert.equal(configuration.properties['brokspace.agents.provider'].default, '');
    });

    it('translates the new words of the manifest', () => {
        const en = JSON.parse(fs.readFileSync(path.join(root, 'package.nls.json'), 'utf8'));
        const pt = JSON.parse(fs.readFileSync(path.join(root, 'package.nls.pt-br.json'), 'utf8'));
        for (const key of ['view.agents', 'welcome.agents', 'cmd.openAgents', 'cmd.newAgent', 'cmd.stopRun']) {
            assert.ok(en[key] && pt[key], key);
        }
        assert.equal(en['view.shards'], undefined);
    });
});
