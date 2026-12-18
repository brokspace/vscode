// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import {
    type ChildLike,
    type ConsentEvent,
    DECLINE,
    type Decision,
    type DriverHandlers,
    decisionLine,
    drive,
    ERROR_CODES,
    FORBIDDEN_FLAGS,
    type InstallOutcome,
    installArgs,
    LineFramer,
    parseEventLine,
    parseVoteResult,
    voteArgs,
} from '../../src/core/install-protocol';
import { golden, ID } from './consent-fixtures';

const line = (value: unknown): string => `${JSON.stringify(value)}\n`;
const START = { event: 'start', schema: 1, brok: '0.29.0' };
const INSTALLED = golden('installed');
const consent = (name = 'consent-allow', over: Record<string, unknown> = {}) => ({ ...golden(name), ...over });

describe('the argv', () => {
    const H = `sha256:${'ab'.repeat(32)}`;

    it('is the pinned command for a Hub link, as an array', () => {
        assert.deepEqual(installArgs({ kind: 'hub', namespace: 'acme', name: 'license-check', version: '1.2.0', digest: H }), [
            'shard',
            'install',
            'acme/license-check@1.2.0',
            `--expect-digest=${H}`,
            '--consent-stdio',
        ]);
    });

    it('has no digest when there is none, and keeps a git URL or folder after --', () => {
        assert.deepEqual(installArgs({ kind: 'hub', namespace: 'acme', name: 'x' }), ['shard', 'install', 'acme/x', '--consent-stdio']);
        assert.deepEqual(installArgs({ kind: 'git', url: 'https://github.com/a/b' }), [
            'shard',
            'install',
            '--consent-stdio',
            '--',
            'https://github.com/a/b',
        ]);
        assert.deepEqual(installArgs({ kind: 'path', path: '/tmp/x y' }), ['shard', 'install', '--consent-stdio', '--', '/tmp/x y']);
        assert.throws(() => installArgs({ kind: 'hub', namespace: 'acme', name: 'x', digest: H }));
    });

    it('never has a flag that stands for a decision', () => {
        const sources = [
            { kind: 'hub', namespace: 'acme', name: 'x', version: '1.0.0', digest: H },
            { kind: 'hub', namespace: 'acme', name: 'x' },
            { kind: 'git', url: 'https://github.com/a/b' },
            { kind: 'path', path: '/tmp/shard' },
        ] as const;
        for (const source of sources) {
            const args = installArgs(source);
            for (const arg of args) {
                assert.ok(!FORBIDDEN_FLAGS.includes(arg.split('=')[0]), `${arg} in ${args.join(' ')}`);
            }
            assert.ok(args.includes('--consent-stdio'));
            assert.ok(!args.includes('--hub') && !args.includes('--yes'));
        }
        assert.deepEqual([...FORBIDDEN_FLAGS].sort(), [
            '--accept-permission-changes',
            '--allow-build',
            '--allow-quarantined',
            '--allow-unverified',
            '--force',
            '--hub',
            '--tag',
            '--yes',
            '-y',
        ]);
    });
});

describe('the decision line', () => {
    it('matches the golden file and is one line', () => {
        const text = decisionLine(ID, { approve: true, allowUnverified: true, acceptPermissionChanges: true });
        assert.equal(text.endsWith('\n'), true);
        assert.equal(text.trim().includes('\n'), false);
        assert.deepEqual(JSON.parse(text), { ...golden('decision'), id: ID });
    });

    it('approves only with a true approve, and carries a flag only when it is true', () => {
        assert.deepEqual(JSON.parse(decisionLine(ID, DECLINE)), {
            event: 'decision',
            id: ID,
            approve: false,
            allowUnverified: false,
            acceptPermissionChanges: false,
        });
        const odd = { approve: 'yes', allowUnverified: 1, acceptPermissionChanges: 'true' } as unknown as Decision;
        assert.deepEqual(JSON.parse(decisionLine(ID, odd)), {
            event: 'decision',
            id: ID,
            approve: false,
            allowUnverified: false,
            acceptPermissionChanges: false,
        });
    });
});

describe('line framing', () => {
    it('joins chunks, ignores blank lines and accepts CRLF', () => {
        const framer = new LineFramer();
        assert.deepEqual(framer.push('{"a":'), []);
        assert.deepEqual(framer.push('1}\r\n\n  \n{"b"'), ['{"a":1}']);
        assert.deepEqual(framer.push(':2}\n'), ['{"b":2}']);
        assert.equal(framer.end(), '');
    });

    it('reads UTF-8 split across chunks', () => {
        const framer = new LineFramer();
        const bytes = Buffer.from('{"m":"é😀"}\n');
        const out = [...(framer.push(bytes.subarray(0, 7)) ?? []), ...(framer.push(bytes.subarray(7)) ?? [])];
        assert.deepEqual(out, ['{"m":"é😀"}']);
    });

    it('stops at a line over the cap, whole or still growing', () => {
        const whole = new LineFramer(20);
        assert.equal(whole.push(`${'x'.repeat(30)}\n`), undefined);
        assert.equal(whole.push('{}\n'), undefined);
        const growing = new LineFramer(20);
        assert.deepEqual(growing.push('x'.repeat(10)), []);
        assert.equal(growing.push('x'.repeat(15)), undefined);
    });

    it('hands back a last line that was cut', () => {
        const framer = new LineFramer();
        framer.push('{"event":"inst');
        assert.equal(framer.end(), '{"event":"inst');
    });
});

describe('events', () => {
    it('reads the golden files', () => {
        for (const name of ['start', 'installed', 'error', 'consent-allow', 'consent-warn', 'consent-update', 'consent-path']) {
            const parsed = parseEventLine(JSON.stringify(golden(name)));
            assert.equal(parsed.kind, 'event', name);
        }
        const warn = parseEventLine(JSON.stringify(golden('consent-warn')));
        assert.ok(warn.kind === 'event' && warn.event.event === 'consent');
        assert.deepEqual(warn.event.needs, ['allow_unverified']);
        assert.equal(warn.event.verdict?.decision, 'warn');
        const path = parseEventLine(JSON.stringify(golden('consent-path')));
        assert.ok(path.kind === 'event' && path.event.event === 'consent' && path.event.hub === null && path.event.verdict === null);
    });

    it('ignores unknown events and unknown fields', () => {
        assert.deepEqual(parseEventLine('{"event":"heartbeat","n":1}'), { kind: 'ignore' });
        const parsed = parseEventLine(
            JSON.stringify({
                ...golden('consent-allow'),
                future: { a: 1 },
                id: ID,
                sandbox: { status: 'enforced', system: 'linux', detail: null, extra: 1 },
            }),
        );
        assert.equal(parsed.kind, 'event');
        const progress = parseEventLine('{"event":"progress","message":"hi","percent":5}');
        assert.deepEqual(progress, { kind: 'event', event: { event: 'progress', message: 'hi' } });
    });

    it('treats an unknown error code as failed and knows every code of the ADR', () => {
        assert.equal(ERROR_CODES.length, 13);
        for (const code of ERROR_CODES) {
            const parsed = parseEventLine(JSON.stringify({ event: 'error', code, message: 'm' }));
            assert.deepEqual(parsed, { kind: 'event', event: { event: 'error', code, message: 'm' } });
        }
        assert.deepEqual(parseEventLine('{"event":"error","code":"brand_new","message":"m"}'), {
            kind: 'event',
            event: { event: 'error', code: 'failed', message: 'm' },
        });
    });

    it('refuses lines that are not events', () => {
        for (const text of [
            '',
            'not json',
            '[1]',
            '"x"',
            '{}',
            '{"event":5}',
            '{"event":"start"}',
            '{"event":"start","schema":"1","brok":"x"}',
            '{"event":"progress"}',
            '{"event":"installed","package":"a/b"}',
            '{"event":"error","code":1,"message":"m"}',
        ]) {
            assert.equal(parseEventLine(text).kind, 'invalid', text);
        }
    });

    it('refuses a consent that does not have the shape of the ADR', () => {
        const breaks: [string, unknown][] = [
            ['id', 'short'],
            ['id', undefined],
            ['source', { kind: 'ftp' }],
            ['pinned', 'yes'],
            ['needs', 'allow_unverified'],
            ['needs', [1]],
            ['widened', null],
            ['permissions', [{ kind: 'x' }]],
            ['sandbox', null],
            ['publisher', { namespace: 'a' }],
            ['verdict', { decision: 1 }],
            ['shard', { name: 'x' }],
            ['display', 'text'],
            ['hub', { url: 1 }],
        ];
        for (const [key, value] of breaks) {
            const raw: Record<string, unknown> = { ...consent() };
            if (value === undefined) {
                delete raw[key];
            } else {
                raw[key] = value;
            }
            assert.deepEqual(parseEventLine(JSON.stringify(raw)), { kind: 'invalid', reason: 'shape' }, `${key}=${JSON.stringify(value)}`);
        }
    });
});

// ---------------------------------------------------------------------------------------- a scripted brok

/** A fake brok: the test plays its stdout and exit, and reads what the driver wrote to its stdin. */
class FakeBrok extends EventEmitter implements ChildLike {
    readonly stdout = new EventEmitter();
    readonly stderr = new EventEmitter();
    written: string[] = [];
    stdinEnded = false;
    killed = false;
    readonly stdin = {
        write: (data: string) => {
            this.written.push(data);
            return true;
        },
        end: () => {
            this.stdinEnded = true;
        },
        on: () => undefined,
    };
    kill(): boolean {
        this.killed = true;
        return true;
    }
    say(...events: unknown[]): void {
        for (const event of events) {
            this.stdout.emit('data', typeof event === 'string' ? event : line(event));
        }
    }
    exit(code: number | null): void {
        this.emit('close', code, null);
    }
    get decisions(): Record<string, unknown>[] {
        return this.written.map((text) => JSON.parse(text));
    }
}

const tick = (ms = 5) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const yes: Decision = { approve: true, allowUnverified: false, acceptPermissionChanges: false };

interface Run {
    brok: FakeBrok;
    outcome: Promise<InstallOutcome>;
    consents: ConsentEvent[];
    progress: string[];
    stderr: string[];
    answer(decision: Decision | undefined): void;
}

/** Starts the driver over a fake brok. `answer` is what the person does when the consent arrives (later through `run.answer`). */
function start(options: { answer?: Decision | undefined | 'wait'; idleMs?: number; graceMs?: number; signal?: AbortSignal } = {}): Run {
    const brok = new FakeBrok();
    const consents: ConsentEvent[] = [];
    const progress: string[] = [];
    const stderr: string[] = [];
    let resolveAnswer: (decision: Decision | undefined) => void = () => undefined;
    const handlers: DriverHandlers = {
        onProgress: (message) => progress.push(message),
        onConsent: (event) => {
            consents.push(event);
            if (options.answer === 'wait') {
                return new Promise((resolve) => {
                    resolveAnswer = resolve;
                });
            }
            return Promise.resolve(options.answer);
        },
    };
    const outcome = drive(brok, handlers, {
        idleMs: options.idleMs ?? 1000,
        graceMs: options.graceMs ?? 30,
        signal: options.signal,
        onStderr: (text) => stderr.push(text),
    });
    return { brok, outcome, consents, progress, stderr, answer: (decision) => resolveAnswer(decision) };
}

describe('the driver: the way it goes', () => {
    it('start, progress, consent, decision, installed', async () => {
        const run = start({ answer: yes });
        run.brok.say(START, { event: 'progress', message: 'asking the Hub' }, consent());
        await tick();
        assert.deepEqual(run.progress, ['asking the Hub']);
        assert.equal(run.consents[0].id, ID);
        assert.deepEqual(run.brok.decisions, [
            { event: 'decision', id: ID, approve: true, allowUnverified: false, acceptPermissionChanges: false },
        ]);
        run.brok.say(INSTALLED);
        run.brok.exit(0);
        const outcome = await run.outcome;
        assert.equal(outcome.kind, 'installed');
        assert.equal(outcome.kind === 'installed' && outcome.event.name, 'demo-shard');
    });

    it('sends the flags the person gave and no others', async () => {
        const run = start({ answer: { approve: true, allowUnverified: true, acceptPermissionChanges: false } });
        run.brok.say(START, consent('consent-warn'));
        await tick();
        assert.deepEqual(run.brok.decisions[0], {
            event: 'decision',
            id: ID,
            approve: true,
            allowUnverified: true,
            acceptPermissionChanges: false,
        });
    });

    it("a cancel sends approve false, closes stdin and ends with brok's declined", async () => {
        const run = start({ answer: undefined });
        run.brok.say(START, consent());
        await tick();
        assert.equal(run.brok.decisions[0].approve, false);
        assert.equal(run.brok.stdinEnded, true);
        run.brok.say({ event: 'error', code: 'declined', message: 'declined' });
        run.brok.exit(1);
        assert.deepEqual(await run.outcome, { kind: 'error', code: 'declined', message: 'declined' });
    });

    it('stops a brok that does not end after a decline', async () => {
        const run = start({ answer: undefined, graceMs: 20 });
        run.brok.say(START, consent());
        const outcome = await run.outcome;
        assert.deepEqual(outcome, { kind: 'cancelled', afterAnswer: false });
        assert.equal(run.brok.killed, true);
    });

    it('waits for the person without a timer, then goes on', async () => {
        const run = start({ answer: 'wait', idleMs: 20 });
        run.brok.say(START, consent());
        await tick(80);
        assert.equal(run.brok.written.length, 0);
        assert.equal(run.brok.killed, false);
        run.answer(yes);
        await tick();
        assert.equal(run.brok.decisions[0].approve, true);
        run.brok.say(INSTALLED);
        run.brok.exit(0);
        assert.equal((await run.outcome).kind, 'installed');
    });

    it('reports each error code of brok before consent', async () => {
        for (const code of ERROR_CODES) {
            const run = start({ answer: yes });
            run.brok.say(START, { event: 'error', code, message: `msg ${code}` });
            run.brok.exit(1);
            assert.deepEqual(await run.outcome, { kind: 'error', code, message: `msg ${code}` });
            assert.equal(run.brok.written.length, 0);
        }
    });

    it('handles events that arrive in pieces and several to a chunk', async () => {
        const run = start({ answer: yes });
        const text = line(START) + line({ event: 'progress', message: 'a' }) + line(consent());
        run.brok.say(text.slice(0, 15), text.slice(15, 90), text.slice(90));
        await tick();
        assert.deepEqual(run.progress, ['a']);
        assert.equal(run.consents.length, 1);
        run.brok.say(line(INSTALLED).slice(0, 10), line(INSTALLED).slice(10));
        run.brok.exit(0);
        assert.equal((await run.outcome).kind, 'installed');
    });

    it('passes stderr on and ignores unknown events', async () => {
        const run = start({ answer: yes });
        run.brok.say(START, { event: 'heartbeat' }, consent());
        run.brok.stderr.emit('data', 'a warning\n');
        await tick();
        assert.deepEqual(run.stderr, ['a warning\n']);
        run.brok.say(INSTALLED);
        run.brok.exit(0);
        assert.equal((await run.outcome).kind, 'installed');
    });
});

describe('the driver: what goes wrong', () => {
    const failed = async (run: Run) => {
        const outcome = await run.outcome;
        assert.equal(outcome.kind, 'failed', JSON.stringify(outcome));
        return outcome.kind === 'failed' ? outcome.reason : '';
    };

    it('EOF before a terminal event, with the exit code and stderr', async () => {
        const run = start({ answer: yes });
        run.brok.say(START);
        run.brok.stderr.emit('data', 'error: boom\n');
        run.brok.exit(101);
        const outcome = await run.outcome;
        assert.equal(outcome.kind === 'failed' && outcome.reason, 'eof');
        assert.match(outcome.kind === 'failed' ? outcome.detail : '', /101.*boom/);
    });

    it('EOF while the consent is waiting for the person', async () => {
        const run = start({ answer: 'wait' });
        run.brok.say(START, consent());
        await tick();
        run.brok.exit(1);
        assert.equal(await failed(run), 'eof');
        run.answer(yes);
        await tick();
        assert.equal(run.brok.written.length, 0, 'nothing is written after the end');
    });

    it('EOF inside a line', async () => {
        const run = start({ answer: yes });
        run.brok.say(START, '{"event":"inst');
        run.brok.exit(0);
        assert.equal(await failed(run), 'bad_json');
    });

    it('a line that is not JSON, or an event of the wrong shape', async () => {
        for (const bad of ['hello\n', '{"event":"consent","id":"x"}\n', '[]\n']) {
            const run = start({ answer: yes });
            run.brok.say(START, bad);
            assert.equal(await failed(run), 'bad_json');
            assert.equal(run.brok.killed, true);
            assert.equal(run.consents.length, 0);
        }
    });

    it('a line over a megabyte', async () => {
        const run = start({ answer: yes });
        run.brok.say(START, `${'x'.repeat(1024 * 1024 + 10)}\n`);
        assert.equal(await failed(run), 'overflow');
        assert.equal(run.brok.killed, true);
    });

    it('an event before start, a second start, a second consent, progress while waiting', async () => {
        const cases: [string, unknown[]][] = [
            ['before start', [{ event: 'progress', message: 'x' }]],
            ['a second start', [START, START]],
            ['a second consent', [START, consent(), consent()]],
            ['progress while waiting', [START, consent(), { event: 'progress', message: 'x' }]],
            ['a schema it does not know', [{ event: 'start', schema: 2, brok: '9' }]],
            ['installed with no approval', [START, INSTALLED]],
        ];
        for (const [name, events] of cases) {
            const run = start({ answer: 'wait' });
            run.brok.say(...events);
            assert.equal(await failed(run), 'unexpected', name);
            assert.equal(run.brok.killed, true, name);
            assert.equal(run.brok.written.length, 0, `${name}: nothing was answered`);
        }
    });

    it('installed after a decline is not an install', async () => {
        const run = start({ answer: undefined, graceMs: 200 });
        run.brok.say(START, consent());
        await tick();
        run.brok.say(INSTALLED);
        assert.equal(await failed(run), 'unexpected');
    });

    it('extra events after the terminal event change nothing', async () => {
        const run = start({ answer: yes });
        run.brok.say(START, consent());
        await tick();
        run.brok.say(INSTALLED, { event: 'error', code: 'failed', message: 'late' }, consent(), 'garbage\n');
        run.brok.exit(0);
        assert.equal((await run.outcome).kind, 'installed');
        assert.equal(run.consents.length, 1);
    });

    it('a failing exit code with installed, or a zero one with an error', async () => {
        const a = start({ answer: yes });
        a.brok.say(START, consent());
        await tick();
        a.brok.say(INSTALLED);
        a.brok.exit(1);
        assert.equal(await failed(a), 'exit');
        const b = start({ answer: yes });
        b.brok.say(START, { event: 'error', code: 'failed', message: 'm' });
        b.brok.exit(0);
        assert.equal(await failed(b), 'exit');
    });

    it('a brok that does not exit after its last event is stopped', async () => {
        const run = start({ answer: yes, graceMs: 15 });
        run.brok.say(START, { event: 'error', code: 'failed', message: 'm' });
        assert.equal(await failed(run), 'exit');
        assert.equal(run.brok.killed, true);
    });

    it('silence ends in a kill, before the consent and after the answer', async () => {
        const before = start({ answer: yes, idleMs: 25 });
        before.brok.say(START);
        assert.equal(await failed(before), 'timeout');
        assert.equal(before.brok.killed, true);
        const after = start({ answer: yes, idleMs: 25 });
        after.brok.say(START, consent());
        assert.equal(await failed(after), 'timeout');
        assert.equal(after.brok.decisions.length, 1);
    });

    it('output of any kind keeps it alive', async () => {
        const run = start({ answer: yes, idleMs: 60 });
        run.brok.say(START);
        for (let i = 0; i < 4; i++) {
            await tick(30);
            run.brok.say({ event: 'progress', message: `step ${i}` });
        }
        run.brok.say(consent());
        await tick();
        run.brok.say(INSTALLED);
        run.brok.exit(0);
        assert.equal((await run.outcome).kind, 'installed');
    });

    it('a handler that throws is a decline', async () => {
        const brok = new FakeBrok();
        const outcome = drive(brok, { onConsent: () => Promise.reject(new Error('boom')) }, { idleMs: 500, graceMs: 20 });
        brok.say(START, consent());
        await tick();
        assert.equal(brok.decisions[0].approve, false);
        brok.say({ event: 'error', code: 'declined', message: 'd' });
        brok.exit(1);
        assert.equal((await outcome).kind, 'error');
    });

    it('a decision with approve not exactly true is a decline', async () => {
        const brok = new FakeBrok();
        const outcome = drive(brok, { onConsent: async () => ({ approve: 1 }) as unknown as Decision }, { idleMs: 500, graceMs: 20 });
        brok.say(START, consent());
        await tick();
        assert.equal(brok.decisions[0].approve, false);
        brok.say({ event: 'error', code: 'declined', message: 'd' });
        brok.exit(1);
        assert.equal((await outcome).kind, 'error');
    });

    it('an abort stops brok: before the answer, and after it', async () => {
        const first = new AbortController();
        const before = start({ answer: 'wait', signal: first.signal });
        before.brok.say(START, consent());
        await tick();
        first.abort();
        assert.deepEqual(await before.outcome, { kind: 'cancelled', afterAnswer: false });
        assert.equal(before.brok.killed, true);
        assert.equal(before.brok.stdinEnded, true);
        assert.equal(before.brok.written.length, 0);

        const second = new AbortController();
        const after = start({ answer: yes, signal: second.signal });
        after.brok.say(START, consent());
        await tick();
        second.abort();
        assert.deepEqual(await after.outcome, { kind: 'cancelled', afterAnswer: true });

        const already = AbortSignal.abort();
        assert.deepEqual(await start({ signal: already }).outcome, { kind: 'cancelled', afterAnswer: false });
    });

    it('brok that cannot start', async () => {
        const run = start();
        run.brok.emit('error', new Error('spawn brok ENOENT'));
        const outcome = await run.outcome;
        assert.equal(outcome.kind === 'failed' && outcome.reason, 'spawn');
    });
});

describe('the driver over a real process', () => {
    /** A node script as the fake brok: `mode` picks what it does after it wrote consent. */
    function script(body: string): { run: (handlers: DriverHandlers, idleMs?: number) => Promise<InstallOutcome>; clean: () => void } {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-brok-'));
        const file = path.join(folder, 'brok.js');
        fs.writeFileSync(file, `const out = (v) => process.stdout.write(JSON.stringify(v) + '\\n');\n${body}`);
        return {
            run: (handlers, idleMs = 5000) => {
                const child: ChildProcess = spawn(process.execPath, [file], { stdio: ['pipe', 'pipe', 'pipe'] });
                return drive(child, handlers, { idleMs, graceMs: 200 });
            },
            clean: () => fs.rmSync(folder, { recursive: true, force: true }),
        };
    }
    const prelude = `out(${JSON.stringify(START)}); out(${JSON.stringify(consent())});`;

    it('approves through real pipes: brok reads exactly the decision line', async () => {
        const fake = script(`${prelude}
            let buffer = '';
            process.stdin.on('data', (d) => { buffer += d; if (buffer.includes('\\n')) {
                const d = JSON.parse(buffer.split('\\n')[0]);
                if (d.event === 'decision' && d.approve === true) { out(${JSON.stringify(INSTALLED)}); process.exit(0); }
                out({event:'error',code:'declined',message:'no'}); process.exit(1);
            } });`);
        try {
            const outcome = await fake.run({ onConsent: async () => yes });
            assert.equal(outcome.kind, 'installed');
        } finally {
            fake.clean();
        }
    });

    it('a decline reaches the process and its error comes back', async () => {
        const fake = script(`${prelude}
            process.stdin.once('data', (d) => { const v = JSON.parse(String(d)); out({event:'error',code:'declined',message:'approve=' + v.approve}); process.exit(1); });`);
        try {
            assert.deepEqual(await fake.run({ onConsent: async () => undefined }), {
                kind: 'error',
                code: 'declined',
                message: 'approve=false',
            });
        } finally {
            fake.clean();
        }
    });

    it('a process that dies after start is an EOF failure with its stderr', async () => {
        const fake = script(`out(${JSON.stringify(START)}); process.stderr.write('panic: x\\n'); process.exit(101);`);
        try {
            const outcome = await fake.run({ onConsent: async () => yes });
            assert.ok(outcome.kind === 'failed' && outcome.reason === 'eof' && /panic/.test(outcome.detail), JSON.stringify(outcome));
        } finally {
            fake.clean();
        }
    });

    it('a silent process is killed at the timeout', async () => {
        const fake = script(`out(${JSON.stringify(START)}); setInterval(() => {}, 1000);`);
        try {
            const outcome = await fake.run({ onConsent: async () => yes }, 150);
            assert.ok(outcome.kind === 'failed' && outcome.reason === 'timeout', JSON.stringify(outcome));
        } finally {
            fake.clean();
        }
    });

    it('a process that closes stdin early does not crash the driver', async () => {
        const fake = script(`${prelude} process.exit(1);`);
        try {
            const outcome = await fake.run({ onConsent: async () => yes });
            assert.equal(outcome.kind, 'failed');
        } finally {
            fake.clean();
        }
    });
});

describe('votes after an install (brokspace/brok#600)', () => {
    it('reads canVote, false when brok does not send it', () => {
        const golden = parseEventLine(JSON.stringify(INSTALLED));
        assert.ok(golden.kind === 'event' && golden.event.event === 'installed' && golden.event.canVote === false);
        const yes = parseEventLine(JSON.stringify({ ...INSTALLED, canVote: true }));
        assert.ok(yes.kind === 'event' && yes.event.event === 'installed' && yes.event.canVote === true);
        const { canVote: _, ...older } = INSTALLED as Record<string, unknown>;
        const old = parseEventLine(JSON.stringify(older));
        assert.ok(old.kind === 'event' && old.event.event === 'installed' && old.event.canVote === false);
        const odd = parseEventLine(JSON.stringify({ ...INSTALLED, canVote: 'yes' }));
        assert.ok(odd.kind === 'event' && odd.event.event === 'installed' && odd.event.canVote === false);
    });

    it('builds the vote argv for a Hub package and an exact version only', () => {
        assert.deepEqual(voteArgs('acme/demo-shard', '1.0.0', 'up'), ['shard', 'vote', 'acme/demo-shard@1.0.0', 'up', '--json']);
        assert.deepEqual(voteArgs('acme/demo-shard', '1.0.0-rc.1', 'none'), [
            'shard',
            'vote',
            'acme/demo-shard@1.0.0-rc.1',
            'none',
            '--json',
        ]);
        for (const [pkg, version] of [
            ['-x/y', '1.0.0'],
            ['acme/demo', 'latest'],
            ['https://github.com/a/b', '1.0.0'],
            ['/home/me/shard', '1.0.0'],
            ['acme/demo', '--yes'],
            ['acme', '1.0.0'],
        ]) {
            assert.equal(voteArgs(pkg, version, 'up'), undefined, `${pkg}@${version}`);
        }
        assert.equal(voteArgs('acme/demo', '1.0.0', 'sideways' as 'up'), undefined);
    });

    it('reads the answer of brok shard vote --json', () => {
        assert.deepEqual(parseVoteResult({ schema: 1, vote: 'up', stats: { installs: 3, upvotes: 1, downvotes: 0 } }), {
            vote: 'up',
            stats: { installs: 3, upvotes: 1, downvotes: 0 },
        });
        assert.deepEqual(parseVoteResult({ vote: 'none', stats: { installs: -1, upvotes: 'x' } }), {
            vote: 'none',
            stats: { installs: 0, upvotes: 0, downvotes: 0 },
        });
        assert.equal(parseVoteResult({ vote: 'maybe', stats: {} }), undefined);
        assert.equal(parseVoteResult({ vote: 'up' }), undefined);
        assert.equal(parseVoteResult(null), undefined);
    });
});
