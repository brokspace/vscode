// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import {
    activeBriefs,
    agentsContext,
    agentsItem,
    agentUsage,
    announcements,
    assistantAgents,
    boundedResult,
    briefOf,
    currentStep,
    doingText,
    matchRuns,
    parseAgentCommand,
    type RunBrief,
    STRIP_ROWS,
    speak,
    summaryText,
    uniqueName,
    visible,
} from '../../src/core/assistant-agents';
import { isCommand, matchSlash, suggestionNote } from '../../src/core/composer';
import { type BusEvent, RunTable } from '../../src/core/runs';

const t = (text: string, ...args: (string | number)[]) => text.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));

let clock = 1_000;
const tick = (): number => {
    clock += 10;
    return clock;
};
const must = <T>(value: T | undefined): T => {
    assert.ok(value !== undefined);
    return value;
};
const run = (id: string, name: string, state: string, extra: Record<string, unknown> = {}) => ({
    id,
    name,
    state,
    created_at_ms: 1000,
    ...extra,
});
const runEvent = (info: ReturnType<typeof run>, topic = 'agent:run.event', source = 'brok-agent'): BusEvent => ({
    topic,
    source,
    timestamp_ms: tick(),
    payload: { type: 'run', event: info.state, run: info },
});
const stepEvent = (runId: string, id: string, state: string, extra: Record<string, unknown> = {}): BusEvent => ({
    topic: 'agent:run.event',
    source: 'brok-agent',
    timestamp_ms: tick(),
    payload: { type: 'step', run_id: runId, id, kind: 'read', label: `label ${id}`, state, ...extra },
});
const chunk = (id: string, text: string): BusEvent => ({
    topic: 'agent:ask.chunk',
    source: 'brok-agent',
    timestamp_ms: tick(),
    correlation_id: id,
    payload: { text },
});

function table(...events: BusEvent[]): RunTable {
    const runs = new RunTable();
    for (const event of events) {
        runs.apply(event);
    }
    return runs;
}

describe('the runs the Assistant tells about', () => {
    const runs = table(
        runEvent(run('a', 'alpha', 'running', { started_at_ms: 1100 })),
        stepEvent('a', 'search', 'done', { duration_ms: 40 }),
        stepEvent('a', 'model', 'running'),
        runEvent(run('b', 'beta', 'queued')),
        runEvent(run('c', 'gamma', 'paused', { started_at_ms: 1200 })),
        runEvent(run('d', 'delta', 'done', { started_at_ms: 1100, ended_at_ms: 2000 })),
        // An answer of the Assistant or the command line: already in its conversation, and not controllable.
        runEvent(run('x', 'what is auth?', 'running'), 'brok:run.event', 'operator'),
    ).all();

    it('keeps the named runs only, active ones first', () => {
        assert.deepEqual(
            visible(runs).map((entry) => entry.name),
            ['alpha', 'gamma', 'beta', 'delta'],
        );
    });

    it('drops the oldest ended runs past the limit but never an active one', () => {
        const many = new RunTable();
        many.apply(runEvent(run('live', 'live', 'running')));
        for (let n = 0; n < 12; n++) {
            many.apply(runEvent(run(`e${n}`, `ended ${n}`, 'done', { ended_at_ms: 2000 + n })));
        }
        const shown = visible(many.all());
        assert.equal(shown.length, 9);
        assert.equal(shown[0]?.name, 'live');
        assert.equal(shown.at(-1)?.name, 'ended 4');
    });

    it('carries state, step and progress but neither the answer nor the log', () => {
        const view = assistantAgents(runs, { limit: 2, connected: true });
        const alpha = view.runs.find((entry) => entry.name === 'alpha');
        assert.deepEqual([alpha?.done, alpha?.total, alpha?.hasAnswer], [1, 2, false]);
        assert.ok(!('log' in (alpha ?? {})) && !('answer' in (alpha ?? {})));
        assert.equal(view.runs.find((entry) => entry.name === 'beta')?.position, 1);
        assert.equal(view.limit, 2);
    });

    it('says whether there is an answer to fetch', () => {
        const withAnswer = table(runEvent(run('a', 'alpha', 'done')), chunk('a', 'The answer.')).all();
        assert.equal(briefOf(must(withAnswer[0]), withAnswer).hasAnswer, true);
        assert.deepEqual(boundedResult('short'), { text: 'short', truncated: false });
        const long = boundedResult('x'.repeat(9_000));
        assert.equal(long.truncated, true);
        assert.ok(long.text.length < 4_100);
    });

    it('counts what is active and names it in a fixed order', () => {
        const briefs = assistantAgents(runs, { limit: 2, connected: true }).runs;
        assert.equal(activeBriefs(briefs).length, 3);
        assert.equal(summaryText(briefs, t), '1 running · 1 queued · 1 paused');
        assert.equal(summaryText([], t), '');
        assert.equal(summaryText([{ state: 'running' }, { state: 'running' }], t), '2 running');
        assert.ok(STRIP_ROWS >= 2);
    });

    it('says what each run is doing in a few words', () => {
        const briefs = assistantAgents(runs, { limit: 2, connected: true }).runs;
        const doing = (name: string) => doingText(must(briefs.find((entry) => entry.name === name)), t);
        assert.equal(doing('alpha'), 'Ask the model (step 2 of 2)');
        assert.equal(doing('beta'), 'Queued, #1 in the queue');
        assert.equal(doing('gamma'), 'Paused');
        assert.equal(doing('delta'), 'Done');
        assert.equal(currentStep(must(briefs.find((entry) => entry.name === 'alpha')))?.id, 'model');
    });

    it('names the Quick Skill a sequence is at', () => {
        const sequence = new RunTable();
        sequence.expect('seq', ['docs', 'review'], undefined, 1000);
        sequence.apply(runEvent(run('s', 'seq', 'running', { started_at_ms: 1100 })));
        sequence.apply(stepEvent('s', 'skill-1', 'done', { skill: 'docs' }));
        sequence.apply(stepEvent('s', 'skill-2', 'running', { skill: 'review' }));
        const brief = briefOf(must(sequence.all()[0]), sequence.all());
        assert.equal(doingText(brief, t), 'Quick Skill review (step 2 of 2)');
        assert.equal(brief.total, 2);
    });
});

describe('what a screen reader hears', () => {
    const brief = (id: string, name: string, state: string, error?: string) =>
        briefOf(must(table(runEvent(run(id, name, state, error ? { error } : {}))).all()[0]), []);

    it('says nothing for the first state it sees', () => {
        assert.deepEqual(announcements(undefined, [brief('a', 'alpha', 'running')], t), []);
    });

    it('says a run began, paused, resumed, finished, failed or was stopped', () => {
        const said = (before: string | undefined, after: string, error?: string) =>
            announcements(before ? [brief('a', 'alpha', before)] : [], [brief('a', 'alpha', after, error)], t).map((entry) => entry.text);
        assert.deepEqual(said(undefined, 'queued'), ['alpha is waiting in the queue']);
        assert.deepEqual(said('queued', 'running'), ['alpha started']);
        assert.deepEqual(said('running', 'paused'), ['alpha paused']);
        assert.deepEqual(said('running', 'paused', 'skill failed'), ['alpha paused: skill failed']);
        assert.deepEqual(said('paused', 'running'), ['alpha resumed']);
        assert.deepEqual(said('running', 'done'), ['alpha finished']);
        assert.deepEqual(said('running', 'failed', 'boom'), ['alpha failed: boom']);
        assert.deepEqual(said('running', 'stopped'), ['alpha stopped']);
    });

    it('says one text per burst: the latest change of each run, what needs the person first, and counts the rest', () => {
        const runs = [
            briefOf(must(table(runEvent(run('a', 'alpha', 'running'))).all()[0]), []),
            briefOf(must(table(runEvent(run('a', 'alpha', 'paused'))).all()[0]), []),
        ];
        // Started and paused in one burst: paused is what is said.
        const burst = [...announcements([], [runs[0] as RunBrief], t), ...announcements([runs[0] as RunBrief], [runs[1] as RunBrief], t)];
        assert.equal(speak(burst, t), 'alpha paused');
        const many = ['b', 'c', 'd', 'e', 'f'].flatMap((id) => announcements([], [brief(id, `run ${id}`, 'running')], t));
        const failure = announcements([brief('z', 'zed', 'running')], [brief('z', 'zed', 'failed', 'boom')], t);
        const text = speak([...many, ...failure], t);
        assert.ok(text.startsWith('zed failed: boom. '), text);
        assert.ok(text.endsWith(', and 3 more changes'), text);
        assert.equal(speak([], t), '');
    });

    it('is silent while a state holds, for steps, and for an old run seen for the first time', () => {
        const alpha = brief('a', 'alpha', 'running');
        assert.deepEqual(
            announcements([alpha], [{ ...alpha, steps: [{ id: 'search', kind: 'read', label: 's', state: 'done' }], done: 1 }], t),
            [],
        );
        assert.deepEqual(announcements([], [brief('z', 'old', 'done')], t), []);
    });
});

describe('/agent and /agents', () => {
    it('reads the list command with an optional name', () => {
        assert.deepEqual(parseAgentCommand('/agents'), { kind: 'list', filter: '' });
        assert.deepEqual(parseAgentCommand(' /AGENTS  alpha '), { kind: 'list', filter: 'alpha' });
    });

    it('reads the start command: Quick Skills as +name, then the task', () => {
        assert.deepEqual(parseAgentCommand('/agent summarize the auth flow'), {
            kind: 'start',
            skills: [],
            task: 'summarize the auth flow',
        });
        assert.deepEqual(parseAgentCommand('/agent +docs +code-review check the staged changes'), {
            kind: 'start',
            skills: ['docs', 'code-review'],
            task: 'check the staged changes',
        });
        assert.deepEqual(parseAgentCommand('/agent +docs +docs go'), { kind: 'start', skills: ['docs'], task: 'go' });
        assert.deepEqual(parseAgentCommand('/agent +docs'), { kind: 'start', skills: ['docs'], task: '' });
        // Only leading words are skills: a plus later in the task is the task's.
        assert.deepEqual(parseAgentCommand('/agent explain a +b'), { kind: 'start', skills: [], task: 'explain a +b' });
        assert.deepEqual(parseAgentCommand('/agent line one\nline two'), { kind: 'start', skills: [], task: 'line one\nline two' });
        assert.deepEqual(parseAgentCommand('/agent'), { kind: 'start', skills: [], task: '' });
    });

    it('ignores what is not the command', () => {
        for (const text of ['/agentsfoo', '/agentx go', 'agent go', 'start an /agent', '/skill agent']) {
            assert.equal(parseAgentCommand(text), undefined, text);
        }
    });

    it('is a command, so no route changes it', () => {
        assert.equal(isCommand('/agent fix it'), true);
        assert.equal(isCommand('/agents'), true);
        assert.equal(isCommand('what do the agents do?'), false);
    });

    it('needs a task, and at most 16 Quick Skills', () => {
        const start = (text: string) =>
            parseAgentCommand(text) as Extract<NonNullable<ReturnType<typeof parseAgentCommand>>, { kind: 'start' }>;
        assert.equal(agentUsage(start('/agent +docs')), 'no-task');
        assert.equal(agentUsage(start('/agent do it')), undefined);
        const many = Array.from({ length: 17 }, (_, i) => `+s${i}`).join(' ');
        assert.equal(agentUsage(start(`/agent ${many} go`)), 'many-skills');
    });

    it('gives a run a name no active run has, within 80 characters', () => {
        assert.equal(uniqueName('alpha', []), 'alpha');
        assert.equal(uniqueName('alpha', ['alpha']), 'alpha (2)');
        assert.equal(uniqueName('alpha', ['alpha', 'alpha (2)']), 'alpha (3)');
        const long = uniqueName('x'.repeat(80), ['x'.repeat(80)]);
        assert.equal([...long].length, 80);
        assert.ok(long.endsWith(' (2)'));
    });

    it('finds runs by part of the name, ignoring case and accents', () => {
        const runs = [{ name: 'Revisão do PR' }, { name: 'docs' }];
        assert.deepEqual(matchRuns(runs, 'revisao'), [runs[0]]);
        assert.deepEqual(matchRuns(runs, ''), runs);
        assert.deepEqual(matchRuns(runs, 'zzz'), []);
    });

    it('completes in the popup and says what to type', () => {
        const commands = [
            { insert: '/agent ', args: true },
            { insert: '/agents', args: false },
        ];
        assert.deepEqual(
            matchSlash(commands, '/agent').map((entry) => entry.insert),
            ['/agent ', '/agents'],
        );
        assert.deepEqual(
            matchSlash(commands, '/agents').map((entry) => entry.insert),
            [],
        );
        const note = (draft: string, skills: { name: string }[] | undefined, matches = 1, skillsFailed = false) =>
            suggestionNote({ draft, commands, matches, skills, skillsFailed });
        assert.equal(note('/agent ', [{ name: 'docs' }]), 'agent-task');
        assert.equal(note('/agent +d', undefined, 0), 'skills-loading');
        assert.equal(note('/agent +d', undefined, 0, true), 'skills-failed');
        assert.equal(note('/agent +zz', [{ name: 'docs' }], 0), 'no-skill');
        assert.equal(note('/agent +docs ', [{ name: 'docs' }], 1), undefined);
        assert.equal(note('/agent fix the tests', [{ name: 'docs' }], 0), undefined);
        assert.equal(note('/agents', [], 0), undefined);
    });
});

describe('@agents, the context a person attaches', () => {
    const runs = table(
        runEvent(run('a', 'alpha', 'done', { started_at_ms: 1100, ended_at_ms: 2100 })),
        stepEvent('a', 'search', 'done', { duration_ms: 40 }),
        chunk('a', 'Result with api_key = abcdef123456 inside.'),
        runEvent(run('b', 'beta', 'failed', { error: 'the model did not answer' })),
        runEvent(run('x', 'asked in the chat', 'running'), 'brok:run.event', 'operator'),
    ).all();

    it('is text with each named run, its steps, error and result', () => {
        const context = agentsContext(runs, t, 5000);
        assert.ok(context);
        assert.equal(context.count, 2);
        assert.equal(context.label, 'Brok Agents: 2');
        assert.match(context.text, /## alpha\nState: Done/);
        assert.match(context.text, /Search the workspace index: done, 40 ms/);
        assert.match(context.text, /Error: the model did not answer/);
        assert.doesNotMatch(context.text, /asked in the chat/);
    });

    it('hides secrets and stays bounded, like any attached context', () => {
        const item = agentsItem('id', runs, t);
        assert.equal(item?.kind, 'agents');
        assert.equal(item?.persistent, false);
        assert.ok(item && item.redactions >= 1);
        assert.doesNotMatch(item?.text ?? '', /abcdef123456/);
        const big = table(runEvent(run('a', 'alpha', 'done')), chunk('a', 'y'.repeat(60_000))).all();
        assert.ok((agentsItem('id', big, t)?.text.length ?? 0) < 13_000);
    });

    it('offers nothing when no agent has run', () => {
        assert.equal(agentsContext([], t), undefined);
        assert.equal(agentsItem('id', table(runEvent(run('x', 'chat', 'running'), 'brok:run.event', 'operator')).all(), t), undefined);
    });
});

describe('the Assistant keeps to the rules of the extension', () => {
    const root = path.join(__dirname, '..', '..', '..');
    const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');

    it('has no `vscode` import in the logic the page bundles', () => {
        assert.doesNotMatch(read('src', 'core', 'assistant-agents.ts'), /from 'vscode'/);
    });

    it('reuses the table of Brok Agents and talks to no model about a run by itself', () => {
        const webviews = read('src', 'webviews.ts');
        // The one place a run's state reaches a prompt is the `@agents` chip the user attaches.
        assert.match(webviews, /agentsItem\(/);
        assert.doesNotMatch(read('src', 'core', 'assistant-agents.ts'), /\bbrok\.answer|fetch\(|https?:\/\//);
        assert.match(webviews, /protected readonly runs: AgentRuns/);
    });

    it('asks before it stops a run, in the extension and not only in the page', () => {
        const webviews = read('src', 'webviews.ts');
        const start = webviews.lastIndexOf("case 'agentsControl'");
        assert.ok(start > 0);
        assert.match(webviews.slice(start, start + 1200), /action === 'stop'[\s\S]*showWarningMessage\([\s\S]*modal: true/);
    });

    it('speaks changes through its own status region and never through the log', () => {
        const cards = read('webview', 'agentcards.tsx');
        assert.match(cards, /role="status" aria-live="polite"/);
        assert.doesNotMatch(cards, /aria-live="assertive"/);
    });
});
