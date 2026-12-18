// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * The editor consent protocol of `brok shard install --consent-stdio` (ADR 0041 of brokspace/brok, section 7), the
 * client side: line framing, the typed events with their guards, the argv, the `decision` line, and the driver that
 * runs one install against a child process. No `vscode` import: tests drive it with a scripted fake brok.
 *
 * Nothing here decides anything for the person. The `decision` line is built by the caller from what the person
 * confirmed (`install-consent.ts`); a protocol failure of any kind ends with nothing approved.
 */

import { StringDecoder } from 'node:string_decoder';
import type { InstallSource } from './install-source';

/** The longest stdout line read, in bytes (ADR: a `consent` event is far smaller). */
export const MAX_LINE_BYTES = 1024 * 1024;
export const SCHEMA = 1;

/** Flags that stand for a decision of the person: never on this path, a unit test asserts it. */
export const FORBIDDEN_FLAGS = [
    '--yes',
    '-y',
    '--force',
    '--allow-unverified',
    '--allow-quarantined',
    '--allow-build',
    '--accept-permission-changes',
    '--hub',
    '--tag',
];

export const ERROR_CODES = [
    'digest_mismatch',
    'not_found',
    'moderated',
    'deny',
    'publisher_not_allowed',
    'already_installed',
    'other_source',
    'build_needed',
    'declined',
    'hub_unreachable',
    'hub_not_default',
    'artifact_rejected',
    'failed',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface StartEvent {
    event: 'start';
    schema: number;
    brok: string;
}
export interface ProgressEvent {
    event: 'progress';
    message: string;
}
export interface Reason {
    code: string;
    message: string;
}
export interface Evidence {
    kind: string;
    status: string;
    detail: string | null;
}
export interface Permission {
    kind: string;
    items: string[];
}
/** One Pocket Context the shard ships (ADR 0045): workspace only, no process. */
export interface ConsentPocket {
    name: string;
    description: string;
    topics: string[];
    appliesTo: { languages: string[]; files: string[]; paths: string[] };
    items: number;
    tokens: number;
    budgetTokens: number;
}
export interface ConsentEvent {
    event: 'consent';
    id: string;
    source: { kind: 'hub'; package: string; version: string } | { kind: 'git'; url: string } | { kind: 'path'; path: string };
    shard: { name: string; version: string; description: string | null; repository: string | null };
    hub: { url: string; urlSource: string } | null;
    publisher: { namespace: string; verified: boolean; trusted: boolean; official: boolean; firstInWorkspace: boolean } | null;
    pinned: boolean;
    digests: { version: string; artifact: string; tree: string } | null;
    verdict: {
        decision: string;
        hubDecision: string | null;
        localDecision: string | null;
        tier: string | null;
        ruleset: string | null;
        reasons: Reason[];
    } | null;
    evidence: Evidence[];
    permissions: Permission[];
    installed: { version: string } | null;
    widened: string[];
    sandbox: { status: string; system: string; detail: string | null };
    needs: string[];
    display: string[];
    /** The Pocket Contexts it installs; empty from a brok that does not send them. */
    pockets: ConsentPocket[];
}
export interface InstalledEvent {
    event: 'installed';
    package: string;
    name: string;
    version: string;
    restartRequired: boolean;
    /**
     * brok reported the install to the Hub and kept the receipt that allows one vote on this version
     * (brokspace/brok#600). `false` from a brok that does not send it.
     */
    canVote: boolean;
}
export interface ErrorEvent {
    event: 'error';
    code: ErrorCode;
    message: string;
}
export type InstallEvent = StartEvent | ProgressEvent | ConsentEvent | InstalledEvent | ErrorEvent;

/** The one line the person's answer becomes. */
export interface Decision {
    approve: boolean;
    allowUnverified: boolean;
    acceptPermissionChanges: boolean;
}
export const DECLINE: Decision = { approve: false, allowUnverified: false, acceptPermissionChanges: false };

/** The line for stdin: `approve` is `true` only when the caller says so, the flags only when it set them. */
export function decisionLine(id: string, decision: Decision): string {
    return `${JSON.stringify({
        event: 'decision',
        id,
        approve: decision.approve === true,
        allowUnverified: decision.allowUnverified === true,
        acceptPermissionChanges: decision.acceptPermissionChanges === true,
    })}\n`;
}

/**
 * The argv for one install, as an array: no shell ever sees it. A Hub source with a digest is pinned
 * (`--expect-digest`, which needs the version). A git URL or a folder follows `--`, so no text can be an option.
 */
export function installArgs(source: InstallSource): string[] {
    switch (source.kind) {
        case 'hub': {
            if (source.digest !== undefined && source.version === undefined) {
                throw new Error('a digest needs a version');
            }
            const coordinate = `${source.namespace}/${source.name}${source.version ? `@${source.version}` : ''}`;
            return ['shard', 'install', coordinate, ...(source.digest ? [`--expect-digest=${source.digest}`] : []), '--consent-stdio'];
        }
        case 'git':
            return ['shard', 'install', '--consent-stdio', '--', source.url];
        case 'path':
            return ['shard', 'install', '--consent-stdio', '--', source.path];
    }
}

// ----------------------------------------------------------------------------------------------- framing

/** Splits stdout into lines: UTF-8 across chunks, `\n` or `\r\n`, blank lines dropped, a line over the cap an error. */
export class LineFramer {
    private readonly decoder = new StringDecoder('utf8');
    private pending = '';
    private overflow = false;

    constructor(private readonly maxBytes = MAX_LINE_BYTES) {}

    /** The complete lines in `chunk`. `undefined` once a line is over the cap: stop reading. */
    push(chunk: Buffer | string): string[] | undefined {
        if (this.overflow) {
            return undefined;
        }
        this.pending += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
        const parts = this.pending.split('\n');
        this.pending = parts.pop() ?? '';
        const lines: string[] = [];
        for (const part of parts) {
            if (Buffer.byteLength(part) > this.maxBytes) {
                this.overflow = true;
                return undefined;
            }
            const line = part.endsWith('\r') ? part.slice(0, -1) : part;
            if (line.trim() !== '') {
                lines.push(line);
            }
        }
        // A line that has no end yet and is already over the cap never gets one.
        if (this.pending.length > this.maxBytes) {
            this.overflow = true;
            return undefined;
        }
        return lines;
    }

    /** What was left without a newline when the stream ended (a last line that was cut). */
    end(): string {
        const rest = this.pending + this.decoder.end();
        this.pending = '';
        return rest.trim();
    }
}

// ----------------------------------------------------------------------------------------------- guards

type Json = Record<string, unknown>;
/** A vote on a version installed from the Hub: `none` takes it back. */
export type Vote = 'up' | 'down' | 'none';

/** The counts of a version, as `brok shard vote --json` gives them. */
export interface VoteResult {
    vote: Vote;
    stats: { installs: number; upvotes: number; downvotes: number };
}

const PACKAGE = /^[a-z0-9][a-z0-9._-]{0,99}\/[a-z0-9][a-z0-9._-]{0,99}$/i;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]{1,100})?$/;

/**
 * The argv of `brok shard vote ns/name@X.Y.Z up|down|none --json`, or `undefined` when the `installed` event does not name a
 * Hub package and an exact version (a git or folder install has nothing to vote on). Nothing can start with `-`.
 */
export function voteArgs(pkg: string, version: string, vote: Vote): string[] | undefined {
    if (!PACKAGE.test(pkg) || !VERSION.test(version) || !['up', 'down', 'none'].includes(vote)) {
        return undefined;
    }
    return ['shard', 'vote', `${pkg}@${version}`, vote, '--json'];
}

/** The answer of `brok shard vote --json`, or `undefined` for any other shape. */
export function parseVoteResult(raw: unknown): VoteResult | undefined {
    if (!isObject(raw) || !isObject(raw.stats) || !['up', 'down', 'none'].includes(raw.vote as string)) {
        return undefined;
    }
    const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0);
    const { installs, upvotes, downvotes } = raw.stats;
    return { vote: raw.vote as Vote, stats: { installs: count(installs), upvotes: count(upvotes), downvotes: count(downvotes) } };
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const nullableString = (value: unknown): value is string | null => value === null || isString(value);
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);
const isArrayOf = <T>(value: unknown, guard: (item: unknown) => item is T): value is T[] => Array.isArray(value) && value.every(guard);

const isReason = (value: unknown): value is Reason => isObject(value) && isString(value.code) && isString(value.message);
const isEvidence = (value: unknown): value is Evidence =>
    isObject(value) && isString(value.kind) && isString(value.status) && nullableString(value.detail);
const isPermission = (value: unknown): value is Permission => isObject(value) && isString(value.kind) && isStringArray(value.items);

function guardSource(value: unknown): ConsentEvent['source'] | undefined {
    if (!isObject(value)) {
        return undefined;
    }
    if (value.kind === 'hub' && isString(value.package) && isString(value.version)) {
        return { kind: 'hub', package: value.package, version: value.version };
    }
    if (value.kind === 'git' && isString(value.url)) {
        return { kind: 'git', url: value.url };
    }
    if (value.kind === 'path' && isString(value.path)) {
        return { kind: 'path', path: value.path };
    }
    return undefined;
}

/** A `consent` event, or `undefined` for one that does not have the shape of the ADR (never shown, never answered yes). */
export function guardConsent(raw: Json): ConsentEvent | undefined {
    const { id, shard, hub, publisher, digests, verdict, sandbox, installed } = raw;
    const source = guardSource(raw.source);
    if (!isString(id) || !/^[0-9a-f]{32}$/.test(id) || !source || !isBoolean(raw.pinned)) {
        return undefined;
    }
    if (
        !isObject(shard) ||
        !isString(shard.name) ||
        !isString(shard.version) ||
        !nullableString(shard.description) ||
        !nullableString(shard.repository)
    ) {
        return undefined;
    }
    if (hub !== null && !(isObject(hub) && isString(hub.url) && isString(hub.urlSource))) {
        return undefined;
    }
    if (
        publisher !== null &&
        !(
            isObject(publisher) &&
            isString(publisher.namespace) &&
            isBoolean(publisher.verified) &&
            isBoolean(publisher.trusted) &&
            isBoolean(publisher.official) &&
            isBoolean(publisher.firstInWorkspace)
        )
    ) {
        return undefined;
    }
    if (digests !== null && !(isObject(digests) && isString(digests.version) && isString(digests.artifact) && isString(digests.tree))) {
        return undefined;
    }
    if (
        verdict !== null &&
        !(
            isObject(verdict) &&
            isString(verdict.decision) &&
            (verdict.hubDecision === undefined || nullableString(verdict.hubDecision)) &&
            (verdict.localDecision === undefined || nullableString(verdict.localDecision)) &&
            (verdict.tier === undefined || nullableString(verdict.tier)) &&
            (verdict.ruleset === undefined || nullableString(verdict.ruleset)) &&
            isArrayOf(verdict.reasons, isReason)
        )
    ) {
        return undefined;
    }
    if (!isArrayOf(raw.evidence, isEvidence) || !isArrayOf(raw.permissions, isPermission) || !isStringArray(raw.widened)) {
        return undefined;
    }
    if (installed !== null && !(isObject(installed) && isString(installed.version))) {
        return undefined;
    }
    if (!isObject(sandbox) || !isString(sandbox.status) || !isString(sandbox.system) || !nullableString(sandbox.detail)) {
        return undefined;
    }
    if (!isStringArray(raw.needs) || !isStringArray(raw.display)) {
        return undefined;
    }
    const v = verdict as Json | null;
    return {
        event: 'consent',
        id,
        source,
        shard: {
            name: shard.name,
            version: shard.version,
            description: shard.description as string | null,
            repository: shard.repository as string | null,
        },
        hub: hub === null ? null : { url: (hub as Json).url as string, urlSource: (hub as Json).urlSource as string },
        publisher: publisher === null ? null : (publisher as ConsentEvent['publisher']),
        pinned: raw.pinned,
        digests: digests === null ? null : (digests as ConsentEvent['digests']),
        verdict:
            v === null
                ? null
                : {
                      decision: v.decision as string,
                      hubDecision: (v.hubDecision as string | null | undefined) ?? null,
                      localDecision: (v.localDecision as string | null | undefined) ?? null,
                      tier: (v.tier as string | null | undefined) ?? null,
                      ruleset: (v.ruleset as string | null | undefined) ?? null,
                      reasons: v.reasons as Reason[],
                  },
        evidence: raw.evidence,
        permissions: raw.permissions,
        installed: installed === null ? null : { version: (installed as Json).version as string },
        widened: raw.widened,
        sandbox: { status: sandbox.status, system: sandbox.system, detail: sandbox.detail as string | null },
        needs: raw.needs,
        display: raw.display,
        pockets: readPockets(raw.pockets),
    };
}

/** `pockets` of a consent event: additive, so a missing field or a malformed entry is left out, never an error. */
function readPockets(value: unknown): ConsentPocket[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const strings = (list: unknown): string[] => (isStringArray(list) ? list : []);
    const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);
    return value.flatMap((entry) => {
        if (!isObject(entry) || !isString(entry.name)) {
            return [];
        }
        const at = isObject(entry.appliesTo) ? entry.appliesTo : {};
        return [
            {
                name: entry.name,
                description: isString(entry.description) ? entry.description : '',
                topics: strings(entry.topics),
                appliesTo: { languages: strings(at.languages), files: strings(at.files), paths: strings(at.paths) },
                items: count(entry.items),
                tokens: count(entry.tokens),
                budgetTokens: count(entry.budgetTokens),
            },
        ];
    });
}

/** One line of stdout: an event, `ignore` (an event or a kind this client does not know: additive), or `invalid`. */
export type Parsed = { kind: 'event'; event: InstallEvent } | { kind: 'ignore' } | { kind: 'invalid'; reason: 'json' | 'shape' };

export function parseEventLine(line: string): Parsed {
    let raw: unknown;
    try {
        raw = JSON.parse(line);
    } catch {
        return { kind: 'invalid', reason: 'json' };
    }
    if (!isObject(raw) || !isString(raw.event)) {
        return { kind: 'invalid', reason: 'shape' };
    }
    switch (raw.event) {
        case 'start':
            return typeof raw.schema === 'number' && isString(raw.brok)
                ? { kind: 'event', event: { event: 'start', schema: raw.schema, brok: raw.brok } }
                : { kind: 'invalid', reason: 'shape' };
        case 'progress':
            return isString(raw.message)
                ? { kind: 'event', event: { event: 'progress', message: raw.message } }
                : { kind: 'invalid', reason: 'shape' };
        case 'consent': {
            const consent = guardConsent(raw);
            return consent ? { kind: 'event', event: consent } : { kind: 'invalid', reason: 'shape' };
        }
        case 'installed':
            return isString(raw.package) && isString(raw.name) && isString(raw.version) && isBoolean(raw.restartRequired)
                ? {
                      kind: 'event',
                      event: {
                          event: 'installed',
                          package: raw.package,
                          name: raw.name,
                          version: raw.version,
                          restartRequired: raw.restartRequired,
                          canVote: raw.canVote === true,
                      },
                  }
                : { kind: 'invalid', reason: 'shape' };
        case 'error': {
            if (!isString(raw.code) || !isString(raw.message)) {
                return { kind: 'invalid', reason: 'shape' };
            }
            // An unknown code is `failed`: a client shows the message and never guesses.
            const code = (ERROR_CODES as readonly string[]).includes(raw.code) ? (raw.code as ErrorCode) : 'failed';
            return { kind: 'event', event: { event: 'error', code, message: raw.message } };
        }
        default:
            return { kind: 'ignore' };
    }
}

// ----------------------------------------------------------------------------------------------- driver

/** What the driver needs of a child process: `child_process.ChildProcess` fits, so does a scripted fake. */
export interface ChildLike {
    stdin: { write(data: string): unknown; end(): unknown; on(event: 'error', listener: (error: Error) => void): unknown } | null;
    stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null;
    stderr: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null;
    kill(): unknown;
    on(event: 'error', listener: (error: Error) => void): unknown;
    on(event: 'close', listener: (code: number | null, signal: string | null) => void): unknown;
}

/** How a run ended. `error` is brok's own refusal; `failed` is a protocol failure on this side. */
export type InstallOutcome =
    | { kind: 'installed'; event: InstalledEvent }
    | { kind: 'error'; code: ErrorCode; message: string }
    | { kind: 'failed'; reason: FailureReason; detail: string }
    | { kind: 'cancelled'; afterAnswer: boolean };

export type FailureReason =
    /** brok could not be started. */
    | 'spawn'
    /** The output ended (or brok exited) before a terminal event. */
    | 'eof'
    /** A line was not JSON, or an event had the wrong shape. */
    | 'bad_json'
    /** An event out of order, a second `consent` or a `schema` this client does not know. */
    | 'unexpected'
    /** Nothing arrived for too long. */
    | 'timeout'
    /** A line over the cap. */
    | 'overflow'
    /** `installed` and a failing exit code, or the reverse. */
    | 'exit';

export interface DriverOptions {
    /** How long without any output before brok is stopped. */
    idleMs?: number;
    /** How long brok gets to end after a decline before it is killed. */
    graceMs?: number;
    /** Aborting stops brok: before the answer nothing is installed. */
    signal?: AbortSignal;
    /** Free text on stderr, for the log (it is not part of the contract). */
    onStderr?: (text: string) => void;
}

export interface DriverHandlers {
    onStart?(event: StartEvent): void;
    onProgress?(message: string): void;
    /**
     * The person's answer to one `consent` event, or `undefined` for none (Cancel, Escape, closing): that sends a
     * decline. Called at most once; nothing runs on a timer while it waits.
     */
    onConsent(event: ConsentEvent): Promise<Decision | undefined>;
}

const DEFAULTS = { idleMs: 180_000, graceMs: 3_000 };

/**
 * Runs one install over a started child: reads events, answers the one `consent` through `handlers`, and resolves
 * with how it ended. Never rejects, never throws. Anything out of order, unparsable or silent ends in a kill, so no
 * unexpected event can leave an approval hanging.
 */
export function drive(child: ChildLike, handlers: DriverHandlers, options: DriverOptions = {}): Promise<InstallOutcome> {
    const idleMs = options.idleMs ?? DEFAULTS.idleMs;
    const graceMs = options.graceMs ?? DEFAULTS.graceMs;
    return new Promise<InstallOutcome>((resolve) => {
        const framer = new LineFramer();
        let settled = false;
        let started = false;
        let consentSeen: ConsentEvent | undefined;
        let answered = false;
        let approved = false;
        let waitingForPerson = false;
        let terminal: InstalledEvent | ErrorEvent | undefined;
        let exit: { code: number | null } | undefined;
        let idle: ReturnType<typeof setTimeout> | undefined;
        let grace: ReturnType<typeof setTimeout> | undefined;
        let stderrTail = '';

        const clear = (): void => {
            clearTimeout(idle);
            clearTimeout(grace);
        };
        const finish = (outcome: InstallOutcome): void => {
            if (!settled) {
                settled = true;
                clear();
                options.signal?.removeEventListener('abort', onAbort);
                resolve(outcome);
            }
        };
        const kill = (): void => {
            try {
                child.stdin?.end();
            } catch {
                /* already closed */
            }
            try {
                child.kill();
            } catch {
                /* already gone */
            }
        };
        const fail = (reason: FailureReason, detail: string): void => {
            kill();
            finish({ kind: 'failed', reason, detail });
        };
        const armIdle = (): void => {
            clearTimeout(idle);
            if (settled || waitingForPerson) {
                return;
            }
            idle = setTimeout(() => fail('timeout', `no output for ${Math.round(idleMs / 1000)} seconds`), idleMs);
        };
        const onAbort = (): void => {
            kill();
            finish({ kind: 'cancelled', afterAnswer: approved });
        };
        const write = (line: string): void => {
            try {
                child.stdin?.write(line);
            } catch {
                /* the exit tells how it ended */
            }
        };
        const decline = (): void => {
            if (consentSeen) {
                write(decisionLine(consentSeen.id, DECLINE));
            }
            try {
                child.stdin?.end();
            } catch {
                /* closed */
            }
            // brok ends with `declined`; one that does not is stopped.
            clearTimeout(grace);
            grace = setTimeout(() => {
                kill();
                finish({ kind: 'cancelled', afterAnswer: false });
            }, graceMs);
        };
        const ended = (): void => {
            if (settled || !exit) {
                return;
            }
            if (!terminal) {
                const rest = framer.end();
                if (rest) {
                    // A last line cut before its newline can never be trusted.
                    finish({ kind: 'failed', reason: 'bad_json', detail: 'the output ended inside a line' });
                    return;
                }
                finish({ kind: 'failed', reason: 'eof', detail: describeExit(exit.code, stderrTail) });
                return;
            }
            if (terminal.event === 'installed') {
                finish(
                    exit.code === 0
                        ? { kind: 'installed', event: terminal }
                        : { kind: 'failed', reason: 'exit', detail: `brok said installed but exited with code ${exit.code}` },
                );
            } else if (exit.code === 0) {
                finish({ kind: 'failed', reason: 'exit', detail: 'brok reported an error but exited with code 0' });
            } else {
                finish({ kind: 'error', code: terminal.code, message: terminal.message });
            }
        };

        const handle = (event: InstallEvent): void => {
            if (terminal) {
                return; // nothing after the end changes how it ended
            }
            if (!started) {
                if (event.event !== 'start') {
                    fail('unexpected', `${event.event} before start`);
                    return;
                }
                if (event.schema !== SCHEMA) {
                    fail('unexpected', `schema ${event.schema} is not understood`);
                    return;
                }
                started = true;
                handlers.onStart?.(event);
                return;
            }
            switch (event.event) {
                case 'start':
                    fail('unexpected', 'a second start');
                    return;
                case 'progress':
                    if (consentSeen && !answered) {
                        fail('unexpected', 'progress while waiting for the answer');
                        return;
                    }
                    handlers.onProgress?.(event.message);
                    return;
                case 'consent':
                    if (consentSeen) {
                        fail('unexpected', 'a second consent');
                        return;
                    }
                    consentSeen = event;
                    waitingForPerson = true;
                    clearTimeout(idle);
                    handlers
                        .onConsent(event)
                        .then(
                            (decision) => decision,
                            () => undefined,
                        )
                        .then((decision) => {
                            waitingForPerson = false;
                            if (settled || terminal) {
                                return; // brok ended while the person was deciding (its own 600 second wait)
                            }
                            if (decision?.approve === true) {
                                answered = true;
                                approved = true;
                                write(decisionLine(event.id, decision));
                                armIdle();
                            } else {
                                answered = true;
                                decline();
                            }
                        });
                    return;
                case 'installed':
                case 'error':
                    if (event.event === 'installed' && !approved) {
                        // An install nobody approved: whatever it did, it was not through this screen.
                        fail('unexpected', 'installed without an approval');
                        return;
                    }
                    terminal = event;
                    clearTimeout(idle);
                    // The exit comes right behind; one that does not is stopped.
                    clearTimeout(grace);
                    grace = setTimeout(() => {
                        if (exit === undefined) {
                            kill();
                            finish({ kind: 'failed', reason: 'exit', detail: 'brok did not exit after its last event' });
                        }
                    }, graceMs * 2);
                    ended();
                    return;
            }
        };

        child.on('error', (error) => fail('spawn', error.message));
        child.on('close', (code) => {
            exit = { code };
            ended();
        });
        child.stdin?.on('error', () => undefined);
        child.stderr?.on('data', (chunk) => {
            const text = chunk.toString();
            stderrTail = `${stderrTail}${text}`.slice(-2000);
            options.onStderr?.(text);
            armIdle();
        });
        child.stdout?.on('data', (chunk) => {
            if (settled || terminal) {
                return; // after the last event nothing changes how it ended
            }
            const lines = framer.push(chunk);
            if (lines === undefined) {
                fail('overflow', 'a line of output was too long');
                return;
            }
            armIdle();
            for (const line of lines) {
                if (settled || terminal) {
                    return;
                }
                const parsed = parseEventLine(line);
                if (parsed.kind === 'invalid') {
                    fail('bad_json', parsed.reason === 'json' ? 'a line of output was not JSON' : 'an event had an unexpected shape');
                    return;
                }
                if (parsed.kind === 'event') {
                    handle(parsed.event);
                }
            }
        });
        if (options.signal?.aborted) {
            onAbort();
            return;
        }
        options.signal?.addEventListener('abort', onAbort, { once: true });
        armIdle();
    });
}

function describeExit(code: number | null, stderr: string): string {
    const tail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' / ');
    return `brok ended with code ${code ?? 'none'} without a result${tail ? `: ${tail}` : ''}`;
}
