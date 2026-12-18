// Brokspace for VS Code. SPDX-License-Identifier: MIT

import { type ChildProcess, execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { parseExportLine, schemaTakesShardRoles, shardRoleKey } from './agents';
import { parseVoteResult, type Vote, type VoteResult, voteArgs } from './install-protocol';
import {
    confirmArgs,
    decisionListArgs,
    decisionShowArgs,
    dismissArgs,
    type Features,
    type PackEngine,
    packArgs,
    readPack,
    readShardPockets,
    showArgs,
} from './knowledge';
import { type Collaboration, type Flavor, type LevelCurrent, type LevelList, levelArgs, parseLevelCurrent, parseLevelList } from './levels';
import { cliNameTaken, isAgentCli } from './models';
import type {
    AgentDisabled,
    AgentEnabled,
    AgentStatus,
    AnswerDone,
    AnswerRequest,
    BrokConfig,
    BrokInfo,
    BrokStatus,
    BugInput,
    BugReport,
    CommandResult,
    ContextPack,
    ConversationTurn,
    Decision,
    DecisionList,
    DetectedCli,
    DoctorCheck,
    ExportEvent,
    ExportSummary,
    InstalledPocket,
    LinkInput,
    LlmCatalog,
    LlmCheck,
    McpServers,
    Memory,
    MemoryInput,
    MemoryScope,
    Relationship,
    ReviewReport,
    SearchHit,
    ShardDetails,
    ShardManifest,
    SkillInfo,
    StatsSummary,
} from './protocol';
import { skillBody, WATCH_TOPICS } from './runs';
import { planShardModel, type ShardModelPick } from './shard-models';
import { type ImportScan, importArgs } from './skills';
import { isUsageReport, type UsageReport } from './usage';

const EXE = process.platform === 'win32' ? 'brok.exe' : 'brok';
/** Output larger than this is cut (search results with whole chunks can be big). */
const MAX_BUFFER = 32 * 1024 * 1024;
/** `brok --version` answers at once; the first run of a new download can wait on an antivirus scan. */
const VERSION_TIMEOUT_MS = 60_000;
/** Exit codes of Windows for a missing DLL (0xC0000135) and a too old one (0xC0000139). */
const MISSING_DLL = [3221225781, 3221225785];

/**
 * Finds `brok`: the configured path, `BROK_PATH`, then the usual install
 * folders (the installer's, Cargo's, Homebrew's), then `PATH`, and last the
 * copy the extension downloaded (`managed`), so it never hides an install.
 */
export function resolveBrok(configured: string | undefined, env: NodeJS.ProcessEnv = process.env, managed?: string): string {
    if (configured?.trim()) {
        return configured.trim();
    }
    if (env.BROK_PATH) {
        return env.BROK_PATH;
    }
    const home = os.homedir();
    const candidates =
        process.platform === 'win32'
            ? [
                  path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Programs', 'brok', EXE),
                  path.join(home, '.cargo', 'bin', EXE),
              ]
            : [
                  path.join(home, '.local', 'bin', EXE),
                  path.join(home, '.cargo', 'bin', EXE),
                  '/opt/homebrew/bin/brok',
                  '/usr/local/bin/brok',
              ];
    const existing = candidates.find((candidate) => fs.existsSync(candidate));
    if (existing) {
        return existing;
    }
    // An install of the user's own, on PATH, always wins over the one the extension downloaded.
    const pathDirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
    if (!managed || pathDirs.some((dir) => fs.existsSync(path.join(dir, EXE)))) {
        return 'brok';
    }
    return fs.existsSync(managed) ? managed : 'brok';
}

/** The earlier turns of a conversation, in a file only the user can read, for `brok ask --history`. */
export interface HistoryFile {
    file: string;
    /** Removes the file and its folder; never throws. */
    remove(): void;
}

/**
 * The conversation is the user's private text, so it never goes to a file others can read or guess: not the system
 * temp folder itself (other users of the machine can list it, and read a file made with the default mode), but a new
 * folder of its own that only the user can enter (`mkdtemp` makes it 0700), with a file that is created, never
 * opened, and readable by the user alone.
 */
export function writeHistory(history: ConversationTurn[], tmp: string = os.tmpdir()): HistoryFile {
    const dir = fs.mkdtempSync(path.join(tmp, 'brokspace-history-'));
    const remove = () => {
        try {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
        } catch {
            /* best effort */
        }
    };
    try {
        const file = path.join(dir, 'history.json');
        fs.writeFileSync(file, JSON.stringify(history), { flag: 'wx', mode: 0o600 });
        return { file, remove };
    } catch (error) {
        remove();
        throw error;
    }
}

/**
 * Brokspace through the `brok` CLI and its `--json` output: everything the
 * extension shows, `brok` sees too, and anything it does can be scripted.
 */
export class Brok {
    protected readonly answers = new Map<string, ChildProcess>();
    private exports = 0;

    /** Called when an answer ended, with or without an error: usage is worth reading again. */
    onAnswered: (() => void) | undefined;

    constructor(readonly executable: string) {}

    dispose(): void {
        for (const child of this.answers.values()) {
            child.kill();
        }
        this.answers.clear();
    }

    async info(): Promise<BrokInfo> {
        try {
            const { stdout } = await this.exec(os.homedir(), ['--version'], undefined, undefined, VERSION_TIMEOUT_MS);
            return { found: true, path: this.executable, version: stdout.trim().split(/\s+/).pop(), platform: process.platform };
        } catch (error) {
            return { found: false, path: this.executable, platform: process.platform, ...startFailure(error) };
        }
    }

    status(root: string): Promise<BrokStatus> {
        return this.json<BrokStatus>(root, ['status', '--json']);
    }

    /** Aborting `signal` ends the brok process and rejects with {@link CancelledError}. */
    async search(root: string, query: string, limit: number, signal?: AbortSignal): Promise<SearchHit[]> {
        const args = ['search', '--json', '-n', String(limit), '--', query];
        const result = await this.json<{ hits: SearchHit[] }>(root, args, signal);
        return result.hits ?? [];
    }

    /** How the Meta Workspace members relate to each other. */
    async relationships(root: string): Promise<Relationship[]> {
        const result = await this.json<{ relationships?: Relationship[] }>(root, ['workspace', 'list', '--json']);
        return result.relationships ?? [];
    }

    /** The handover document (brok 0.15 and newer): shared knowledge only, nothing is written. */
    async handover(root: string): Promise<string> {
        const { stdout } = await this.exec(root, ['workspace', 'export', '--format=md']);
        return stdout;
    }

    skills(root: string): Promise<SkillInfo[]> {
        return this.json<SkillInfo[]>(root, ['skill', 'list', '--json']);
    }

    /** What `source` (a folder or a git URL) holds that `brok skill import` can import. Needs brok 0.20. */
    skillImportScan(root: string, source: string, signal?: AbortSignal): Promise<ImportScan> {
        return this.json<ImportScan>(root, importArgs(source), signal);
    }

    /**
     * The level in effect (`brok level`, brok 0.22 and newer), or with `modes`
     * the collaboration mode of brok 0.21 (`brok mode`); rejects with a brok
     * that has neither.
     */
    async levelCurrent(root: string, flavor: Flavor = 'levels'): Promise<LevelCurrent> {
        const { stdout } = await this.exec(root, [flavor === 'levels' ? 'level' : 'mode', 'current', '--json']);
        const current = parseLevelCurrent(stdout, flavor === 'levels' ? 'level' : 'mode');
        if (!current) {
            throw new Error(`brok ${flavor === 'levels' ? 'level' : 'mode'} current printed nothing usable`);
        }
        return current;
    }

    async levelList(root: string, flavor: Flavor = 'levels'): Promise<LevelList> {
        const { stdout } = await this.exec(root, [flavor === 'levels' ? 'level' : 'mode', 'list', '--json']);
        const list = parseLevelList(stdout, flavor);
        if (!list) {
            throw new Error(`brok ${flavor === 'levels' ? 'level' : 'mode'} list printed nothing usable`);
        }
        return list;
    }

    /** Stores the level for this workspace on this machine, or with `user` as the default; `undefined` clears it. */
    async setLevel(root: string, flavor: Flavor, collaboration: Omit<Collaboration, 'flavor'> | undefined, user = false): Promise<void> {
        const command = flavor === 'levels' ? 'level' : 'mode';
        const scope = user ? ['--user'] : [];
        if (!collaboration) {
            await this.exec(root, [command, 'clear', ...scope]);
            return;
        }
        const focus = collaboration.focus ? [`--focus=${collaboration.focus}`] : [];
        await this.exec(root, [command, 'set', ...focus, ...scope, '--', collaboration.level]);
    }

    /** `brok shard vote ns/name@X.Y.Z up|down|none --json` with the receipt brok kept at the install (brokspace/brok#600). */
    async shardVote(root: string, pkg: string, version: string, vote: Vote): Promise<VoteResult> {
        const args = voteArgs(pkg, version, vote);
        if (!args) {
            throw new Error('only a Hub package with an exact version can be voted on');
        }
        const result = parseVoteResult(await this.json<unknown>(root, args));
        if (!result) {
            throw new Error('unsupported brok shard vote format');
        }
        return result;
    }

    async shardInfo(root: string, name: string): Promise<ShardDetails> {
        const { stdout } = await this.exec(root, ['shard', 'info', name]);
        return parseShardInfo(stdout);
    }

    memories(root: string): Promise<Memory[]> {
        return this.json<Memory[]>(root, ['memory', 'list', '--json']);
    }

    searchMemories(root: string, query: string, limit: number): Promise<SearchHit[]> {
        return this.json<SearchHit[]>(root, ['memory', 'search', '--json', '-n', String(limit), '--', query]);
    }

    /** `undefined` when brok did not save it (session memories turned off). */
    async saveMemory(root: string, memory: MemoryInput): Promise<Memory | undefined> {
        const args = [
            'memory',
            'add',
            '--json',
            '--stdin',
            `--kind=${memory.kind ?? 'note'}`,
            `--scope=${memory.scope ?? 'private'}`,
            `--source=${memory.source ?? 'vscode'}`,
        ];
        if (memory.id) {
            args.push(`--id=${memory.id}`);
        }
        for (const tag of memory.tags ?? []) {
            args.push(`--tag=${tag}`);
        }
        args.push('--', memory.title);
        const { stdout } = await this.exec(root, args, memory.body ?? '');
        const saved = JSON.parse(stdout) as Memory | { saved: false };
        return 'id' in saved ? saved : undefined;
    }

    async forgetMemory(root: string, id: string, scope?: MemoryScope): Promise<void> {
        await this.exec(root, ['memory', 'forget', '--json', ...(scope ? [`--scope=${scope}`] : []), '--', id]);
    }

    /** One memory with what brok found looking up its evidence and why it is up for review. */
    memory(root: string, scope: string, id: string): Promise<Memory> {
        return this.json<Memory>(root, showArgs(scope, id));
    }

    /** The memories that may be out of date, with brok's reasons. Needs a brok newer than 0.23.0. */
    memoryReview(root: string): Promise<ReviewReport> {
        return this.json<ReviewReport>(root, ['memory', 'review', '--json']);
    }

    /** Confirms a memory. Call only after the person read it and said so. */
    async confirmMemory(root: string, scope: string, id: string): Promise<void> {
        await this.exec(root, confirmArgs(scope, id));
    }

    /** Stops reporting these kinds of signal about a memory, for this person on this machine. */
    async dismissMemory(root: string, scope: string, id: string, kinds: string[]): Promise<void> {
        await this.exec(root, dismissArgs(scope, id, kinds));
    }

    /** All decisions, or with `query` the best matches: decision memories and ADR files. */
    decisions(root: string, query = ''): Promise<DecisionList> {
        return this.json<DecisionList>(root, decisionListArgs(query));
    }

    decision(root: string, ref: string): Promise<Decision> {
        return this.json<Decision>(root, decisionShowArgs(ref));
    }

    /** Every installed Pocket Context of the workspace, active or not (`brok shard list --json`). */
    async shardPockets(root: string, signal?: AbortSignal): Promise<InstalledPocket[]> {
        const { stdout } = await this.exec(root, ['shard', 'list', '--json'], undefined, signal);
        return readShardPockets(stdout);
    }

    /** A Context Pack for `task` of at most `maxBytes`. */
    async contextPack(root: string, task: string, maxBytes: number, signal?: AbortSignal, engine?: PackEngine): Promise<ContextPack> {
        const { stdout } = await this.exec(root, packArgs(task, maxBytes, engine), undefined, signal);
        return readPack(stdout);
    }

    /** Which of the Engineering Knowledge commands this brok has, asked of its own help. */
    async knowledgeFeatures(root: string): Promise<Features> {
        const has = async (...command: string[]): Promise<boolean> => {
            try {
                await this.exec(root, [...command, '--help'], undefined, undefined, VERSION_TIMEOUT_MS);
                return true;
            } catch (error) {
                if (/unrecognized subcommand/.test(message(error))) {
                    return false;
                }
                throw error;
            }
        };
        const [decisions, review, pack] = await Promise.all([has('memory', 'decisions'), has('memory', 'review'), has('pack')]);
        return { decisions, review, pack };
    }

    config(root: string): Promise<BrokConfig> {
        return this.json<BrokConfig>(root, ['config', 'get', '--json']);
    }

    /** Where brok.yml is, as this brok says. */
    async configFile(root: string): Promise<string | undefined> {
        try {
            return (await this.exec(root, ['config', 'path'])).stdout.trim() || undefined;
        } catch {
            return undefined;
        }
    }

    /** brok's own JSON Schema of brok.yml, or `undefined` for a brok that has none (it then offers what it already has). */
    async configSchema(root: string): Promise<unknown> {
        try {
            return await this.json<unknown>(root, ['config', 'schema']);
        } catch (error) {
            if (/unrecognized subcommand/.test(message(error))) {
                return undefined;
            }
            throw error;
        }
    }

    /** Whether this brok has the command, asked of its own help: `false` only for "unrecognized subcommand". */
    async hasCommand(root: string, ...command: string[]): Promise<boolean> {
        try {
            await this.exec(root, [...command, '--help'], undefined, undefined, VERSION_TIMEOUT_MS);
            return true;
        } catch (error) {
            if (/unrecognized subcommand/.test(message(error))) {
                return false;
            }
            throw error;
        }
    }

    /** Whether this brok accepts `llm.roles` `shard:<name>`, as its own schema says. */
    async takesShardRoles(root: string): Promise<boolean> {
        try {
            return schemaTakesShardRoles(await this.json<unknown>(root, ['config', 'schema']));
        } catch (error) {
            if (error instanceof Error && /unrecognized subcommand/.test(error.message)) {
                return false;
            }
            throw error;
        }
    }

    /** Coding agents: detected, connected, MCP entry and Quick Skills (brok#443). */
    async agentStatus(root: string): Promise<AgentStatus[]> {
        return (await this.json<{ agents: AgentStatus[] }>(root, ['setup', 'agents', '--status', '--json'])).agents ?? [];
    }

    enableAgent(root: string, id: string): Promise<AgentEnabled> {
        return this.json<AgentEnabled>(root, ['setup', 'agents', `--enable=${id}`, '--json']);
    }

    disableAgent(root: string, id: string): Promise<AgentDisabled> {
        return this.json<AgentDisabled>(root, ['setup', 'agents', `--disable=${id}`, '--json']);
    }

    /** brok's MCP server and the servers the workspace declares; nothing is started or contacted. */
    mcpServers(root: string): Promise<McpServers> {
        return this.json<McpServers>(root, ['mcp', 'status', '--json']);
    }

    /**
     * `brok skill export --json`: `onEvent` gets each progress and summary line.
     * Resolves with the summaries; a summary with errors is not a failure here.
     */
    exportSkills(
        root: string,
        allowOutside: boolean,
        onEvent: (event: ExportEvent) => void,
        timeoutMs = 10 * 60_000,
    ): Promise<ExportSummary[]> {
        const args = ['skill', 'export', '--json', ...(allowOutside ? ['--allow-outside'] : [])];
        const child = spawn(this.executable, args, { cwd: root, env: env(), windowsHide: true });
        // Tracked like answers, so dispose() kills an export still running.
        const id = `export:${++this.exports}`;
        this.answers.set(id, child);
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill();
        }, timeoutMs);
        child.stdin.end();
        let stderr = '';
        child.stderr.on('data', (data) => {
            stderr += data.toString();
        });
        const summaries: ExportSummary[] = [];
        readline.createInterface({ input: child.stdout }).on('line', (line) => {
            const event = parseExportLine(line);
            if (event) {
                if (event.type === 'summary') {
                    const { type: _type, ...summary } = event;
                    summaries.push(summary);
                }
                onEvent(event);
            }
        });
        return new Promise<ExportSummary[]>((resolve, reject) => {
            child.on('error', reject);
            child.on('close', (code) => {
                if (timedOut) {
                    reject(new Error(`brok skill export did not finish in ${Math.round(timeoutMs / 1000)}s`));
                } else if (child.killed) {
                    reject(new CancelledError());
                } else if (code === 0) {
                    resolve(summaries);
                } else {
                    reject(new Error(cleanError(stderr) || `brok exited with code ${code}`));
                }
            });
        }).finally(() => {
            clearTimeout(timer);
            this.answers.delete(id);
        });
    }

    /** `brok llm models --json`: each provider's models, or one provider's, reported or suggested (brok#442). */
    llmModels(root: string, provider?: string): Promise<LlmCatalog[]> {
        return this.json<LlmCatalog[]>(root, ['llm', 'models', '--json', ...(provider ? [`--provider=${provider}`] : [])]);
    }

    /** `brok llm check --json`: whether each provider answers; agent CLIs are found, never started. */
    llmCheck(root: string): Promise<LlmCheck[]> {
        return this.json<LlmCheck[]>(root, ['llm', 'check', '--json']);
    }

    /** Agent CLIs on PATH, plus the one at `path`; asks each only for its version and login state. */
    detectClis(root: string, path?: string): Promise<DetectedCli[]> {
        return this.json<DetectedCli[]>(root, ['setup', 'llm', '--detect', '--json', ...(path ? [`--path=${path}`] : [])]);
    }

    /**
     * Adds an agent CLI as a provider through `brok setup llm --cli`, which
     * records the user's approval and makes it the default. With
     * `makeDefault` false the previous default is put back; if that fails the
     * CLI is already added, and the error says so. `path` only for a CLI that
     * is not on PATH, `model` empty for the CLI's own default.
     */
    async addCli(root: string, command: string, path: string | undefined, makeDefault: boolean, model = ''): Promise<void> {
        const previous = makeDefault ? undefined : (await this.config(root)).llm.default;
        await this.exec(root, [
            'setup',
            'llm',
            `--cli=${command}`,
            ...(path ? [`--path=${path}`] : []),
            ...(model ? [`--model=${model}`] : []),
        ]);
        if (previous && previous !== command) {
            try {
                await this.setConfig(root, 'llm.default', previous);
            } catch (error) {
                const reason = error instanceof Error ? error.message : String(error);
                throw new Error(`Added ${command}, but it is now the default model and \`${previous}\` could not be put back: ${reason}`);
            }
        }
    }

    /** Picks run one after the other: each reads brok.yml to choose a name that is free. */
    private shardPicks: Promise<unknown> = Promise.resolve();

    /**
     * Names the picked model for a shard (`llm.roles` `shard:<name>`), first
     * adding its entry to `llm.providers` when there is none. An existing
     * entry is never changed, and `llm.default` stays. Resolves to the entry's
     * name, or `undefined` when brok.yml no longer matches the pick, in which
     * case nothing is written.
     */
    setShardModel(root: string, shard: string, pick: ShardModelPick): Promise<string | undefined> {
        const done = this.shardPicks.then(() => this.applyShardModel(root, shard, pick));
        this.shardPicks = done.catch(() => undefined);
        return done;
    }

    private async applyShardModel(root: string, shard: string, pick: ShardModelPick): Promise<string | undefined> {
        const config = await this.config(root);
        let name: string;
        let added = false;
        if (pick.connection) {
            const plan = planShardModel(config, pick);
            if (!plan) {
                return undefined;
            }
            name = plan.name;
            if (plan.add) {
                await this.setConfig(root, `llm.providers.${name}`, plan.add);
                added = true;
            }
        } else {
            // An agent CLI that is not in AI Models: `brok setup llm --cli` adds it and records the approval.
            const providers = config.llm.providers ?? {};
            const there = Object.values(providers).some((p) => p.kind === 'cli' && p.command === pick.base);
            if (!isAgentCli(pick.base) || there || cliNameTaken(config, pick.base) || !Object.hasOwn(providers, config.llm.default)) {
                return undefined;
            }
            await this.addCli(root, pick.base, undefined, false, pick.model);
            name = pick.base;
            added = true;
        }
        try {
            await this.setConfig(root, shardRoleKey(shard), name);
        } catch (error) {
            if (!added) {
                throw error;
            }
            const reason = error instanceof Error ? error.message : String(error);
            throw new Error(`Added ${name} to AI Models, but it could not be named for ${shard}: ${reason}`);
        }
        return name;
    }

    /** `value` is YAML; JSON is YAML too, and keeps strings strings. */
    async setConfig(root: string, key: string, value: unknown): Promise<void> {
        await this.exec(root, ['config', 'set', '--', key, JSON.stringify(value)]);
    }

    async unsetConfig(root: string, key: string): Promise<void> {
        await this.exec(root, ['config', 'unset', '--', key]);
    }

    /** `confirmed`: the user agreed to bring it into an isolated workspace. */
    async addLink(root: string, link: LinkInput, confirmed = false): Promise<void> {
        const args = ['link', 'add', '--json', ...(confirmed ? ['--yes'] : [])];
        if (link.branch) {
            args.push(`--branch=${link.branch}`);
        }
        if (link.description) {
            args.push(`--description=${link.description}`);
        }
        if (link.memory === false) {
            args.push('--no-memory');
        }
        await this.exec(root, [...args, '--', link.name, link.target]);
    }

    async removeLink(root: string, name: string): Promise<void> {
        await this.exec(root, ['link', 'remove', '--json', '--', name]);
    }

    syncLinks(root: string, names: string[] = []): Promise<{ name: string; error?: string }[]> {
        return this.json(root, ['link', 'sync', '--json', ...(names.length ? ['--', ...names] : [])]);
    }

    doctor(root: string | undefined): Promise<DoctorCheck[]> {
        return this.json<DoctorCheck[]>(root || os.homedir(), ['doctor', '--json']);
    }

    /**
     * `brok usage --json` (brok 0.27 and newer): tokens the providers reported. `since` is an RFC 3339 moment (a session),
     * `utcOffset` the minutes east of UTC for the per-day totals. Rejects with brok's "unrecognized subcommand" on an older brok.
     */
    async usage(root: string, days: number, since: string | undefined, utcOffset: number): Promise<UsageReport> {
        const args = ['usage', '--json', `--days=${Math.max(1, Math.round(days))}`, `--utc-offset=${Math.round(utcOffset)}`];
        if (since) {
            args.push(`--since=${since}`);
        }
        const report = await this.json<unknown>(root, args);
        if (!isUsageReport(report)) {
            throw new Error('unsupported brok usage format');
        }
        return report;
    }

    stats(root: string, days: number): Promise<StatsSummary> {
        return this.json<StatsSummary>(root, ['stats', '--json', `--days=${Math.max(1, Math.round(days))}`]);
    }

    /** `brok bug --json`: saves the report and returns the prefilled issue link (opens nothing). */
    async bugReport(root: string | undefined, bug: BugInput): Promise<BugReport> {
        // `--key=value`: a value starting with "-" is never read as an option.
        const args = ['bug', '--json', '--yes', `--repo=${bug.repo}`, `--title=${bug.title}`];
        const optional: [string, string | undefined][] = [
            ['what-happened', bug.whatHappened],
            ['expected', bug.expected],
            ['steps', bug.steps],
            ['context', bug.context],
        ];
        for (const [key, value] of optional) {
            if (value?.trim()) {
                args.push(`--${key}=${value}`);
            }
        }
        try {
            return await this.json<BugReport>(root || os.homedir(), args);
        } catch (error) {
            // brok 0.4.0 predates the native `vscode` target. Keep bug reports
            // working for existing extension users while new brok releases use it.
            if (bug.repo !== 'vscode') {
                throw error;
            }
            const legacyArgs = args.map((arg) => (arg === '--repo=vscode' ? '--repo=brok' : arg));
            const report = await this.json<BugReport>(root || os.homedir(), legacyArgs);
            report.repo = 'vscode';
            report.url = report.url.replace('/brokspace/brok/issues/', '/brokspace/vscode/issues/');
            return report;
        }
    }

    /**
     * Streams an answer: `onChunk` gets each fragment; resolves with the
     * model and the sources when it is complete. `cancel(id)` stops it.
     */
    async answer(id: string, root: string, request: AnswerRequest, onChunk: (text: string) => void): Promise<AnswerDone> {
        let history: HistoryFile | undefined;
        const args = ((): string[] => {
            switch (request.kind) {
                case 'ask': {
                    const base = ['ask', '--json', ...levelArgs(request.collaboration)];
                    if (request.history?.length) {
                        history = writeHistory(request.history);
                        base.push('--history', history.file);
                    }
                    return [...base, '--', request.prompt];
                }
                case 'review':
                    return ['review', '--json', ...(request.staged ? ['--staged'] : []), ...(request.base ? ['--base', request.base] : [])];
                case 'skill':
                    return [
                        'skill',
                        'run',
                        '--json',
                        ...(request.provider ? [`--provider=${request.provider}`] : []),
                        ...levelArgs(request.collaboration),
                        request.name,
                        '--',
                        ...(request.input ? [request.input] : []),
                    ];
            }
        })();

        const child = spawn(this.executable, args, { cwd: root, env: env(), windowsHide: true });
        this.answers.set(id, child);
        let stderr = '';
        child.stderr.on('data', (data) => {
            stderr += data.toString();
        });
        let done: AnswerDone | undefined;
        const lines = readline.createInterface({ input: child.stdout });
        lines.on('line', (line) => {
            const event = parseEvent(line);
            if (event?.type === 'chunk' && event.text) {
                onChunk(event.text);
            } else if (event?.type === 'done') {
                const { provider, model, fallback_from: fallbackFrom, sources, usage } = event;
                done = { provider, model, fallbackFrom, sources: sources ?? [], usage: tokenUsage(usage) };
            }
        });
        try {
            const code = await new Promise<number | null>((resolve, reject) => {
                child.on('error', reject);
                child.on('close', resolve);
            });
            if (done) {
                return done;
            }
            if (child.killed) {
                throw new CancelledError();
            }
            throw new Error(cleanError(stderr) || `brok exited with code ${code}`);
        } finally {
            this.answers.delete(id);
            history?.remove();
            this.onAnswered?.();
        }
    }

    /**
     * Follows the run and answer events on the bus (`brok bus tail --json`): `onLine` gets each line,
     * `onExit` says why it ended. `stop` ends it. Needs brok running in the background.
     */
    watchRuns(root: string, onLine: (line: string) => void, onExit: (reason: string) => void): { stop(): void } {
        const child = spawn(this.executable, ['bus', 'tail', '--json', '--', ...WATCH_TOPICS], {
            cwd: root,
            env: env(),
            windowsHide: true,
        });
        const key = `watch:${++this.exports}`;
        this.answers.set(key, child);
        let stderr = '';
        child.stderr.on('data', (data) => {
            stderr = (stderr + data.toString()).slice(-2000);
        });
        child.stdin.end();
        readline.createInterface({ input: child.stdout }).on('line', onLine);
        let ended = false;
        const end = (reason: string) => {
            if (!ended) {
                ended = true;
                this.answers.delete(key);
                onExit(reason);
            }
        };
        child.on('error', (error) => end(error.message));
        child.on('close', (code) => end(cleanError(stderr) || `brok exited with code ${code}`));
        return { stop: () => child.kill() };
    }

    /** Publishes `payload` (JSON) on a bus topic as the operator (`brok bus emit`). The bus does not report what the receiver answers. */
    async emit(root: string, topic: string, payload: string): Promise<void> {
        await this.exec(root, ['bus', 'emit', '--', topic, payload]);
    }

    /** The instructions of a Quick Skill, as `brok skill show` prints them (without its reference files). */
    async skillInstructions(root: string, name: string): Promise<string> {
        const { stdout } = await this.exec(root, ['skill', 'show', '--', name]);
        return skillBody(stdout);
    }

    cancel(id: string): void {
        this.answers.get(id)?.kill();
    }

    async commitMessage(root: string): Promise<string> {
        const { stdout } = await this.exec(root, ['commit', '--print']);
        return stdout.trim();
    }

    /**
     * Starts `brok shard install ... --consent-stdio`: the caller speaks its protocol over the pipes (`core/install-protocol.ts`).
     * The argv is an array, never a shell line. Tracked like answers, so `dispose()` stops an install still waiting.
     */
    startInstall(root: string, args: string[]): ChildProcess {
        const child = spawn(this.executable, args, { cwd: root, env: env(), windowsHide: true });
        const id = `install:${++this.exports}`;
        this.answers.set(id, child);
        child.on('close', () => this.answers.delete(id));
        child.on('error', () => this.answers.delete(id));
        return child;
    }

    /** Any other command; never throws, the exit code says how it went. `onLine` follows its output. */
    run(
        root: string,
        args: string[],
        signal?: AbortSignal,
        onLine?: (line: string) => void,
        extraEnv?: NodeJS.ProcessEnv,
    ): Promise<CommandResult> {
        return new Promise((resolve) => {
            const child = execFile(
                this.executable,
                args,
                { cwd: root, env: { ...env(), ...extraEnv }, maxBuffer: MAX_BUFFER, windowsHide: true, signal },
                (error, stdout, stderr) => {
                    const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
                    resolve({ code, stdout, stderr: stderr || (error && !stdout ? error.message : '') });
                },
            );
            if (onLine) {
                for (const stream of [child.stdout, child.stderr]) {
                    stream?.on('data', (data) => {
                        for (const line of String(data).split(/[\r\n]+/)) {
                            if (line.trim()) {
                                onLine(line);
                            }
                        }
                    });
                }
            }
        });
    }

    protected async json<T>(root: string, args: string[], signal?: AbortSignal): Promise<T> {
        const { stdout } = await this.exec(root, args, undefined, signal);
        return JSON.parse(stdout) as T;
    }

    /** Runs brok; `input` goes to its stdin. */
    protected exec(
        cwd: string,
        args: string[],
        input?: string,
        signal?: AbortSignal,
        timeout?: number,
    ): Promise<{ stdout: string; stderr: string }> {
        return new Promise((resolve, reject) => {
            const child = execFile(
                this.executable,
                args,
                { cwd, env: env(), maxBuffer: MAX_BUFFER, windowsHide: true, signal, timeout },
                (error, stdout, stderr) => {
                    if (signal?.aborted) {
                        reject(new CancelledError());
                    } else if (error) {
                        // The cause keeps the exit code, which says why a program did not start.
                        reject(new Error(cleanError(stderr) || error.message, { cause: error }));
                    } else {
                        resolve({ stdout, stderr });
                    }
                },
            );
            if (input !== undefined) {
                child.stdin?.end(input);
            }
        });
    }
}

/** Why `brok --version` failed: nothing to run, or a brok that does not start. */
export function startFailure(error: unknown): { error: string; broken?: boolean; missingRuntime?: boolean } {
    const cause = ((error as { cause?: unknown })?.cause ?? error) as { code?: unknown; killed?: boolean };
    if (cause?.code === 'ENOENT') {
        return { error: message(error) };
    }
    if (typeof cause?.code === 'number' && MISSING_DLL.includes(cause.code)) {
        return { error: `exit code 0x${cause.code.toString(16).toUpperCase()}`, broken: true, missingRuntime: true };
    }
    if (cause?.killed) {
        return { error: `no answer within ${VERSION_TIMEOUT_MS / 1000} seconds`, broken: true };
    }
    return { error: message(error), broken: true };
}

/** The last line with text of a piece of output, short enough for a notification. */
export function lastLine(output: string): string | undefined {
    const line = output
        .split(/[\r\n]+/)
        .map((part) => part.trim())
        .filter(Boolean)
        .pop();
    return line && line.length > 100 ? `${line.slice(0, 99)}…` : line;
}

/** A cancelled answer. */
export class CancelledError extends Error {
    constructor() {
        super('Cancelled');
    }
}

/** No colors or spinners: output is parsed or shown as plain text. */
function env(): NodeJS.ProcessEnv {
    // VS Code sets it for extension hosts; Electron-based tools brok may start must not inherit it.
    const { ELECTRON_RUN_AS_NODE: _, ...rest } = process.env;
    return { ...rest, NO_COLOR: '1', CLICOLOR: '0', TERM: 'dumb' };
}

type AnswerEvent = { type?: string; text?: string; fallback_from?: string; usage?: unknown } & Partial<Omit<AnswerDone, 'usage'>>;

/** The counts of a `done` event's `usage`, when brok sent them (the provider reported them): never a guess. */
export function tokenUsage(raw: unknown): { input: number; output: number } | undefined {
    const { input_tokens: input, output_tokens: output } = (raw ?? {}) as Record<string, unknown>;
    const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined);
    return count(input) === undefined && count(output) === undefined ? undefined : { input: count(input) ?? 0, output: count(output) ?? 0 };
}

/** One line of `brok ask --json`; `undefined` for anything else (a stray line, an older brok). */
export function parseEvent(line: string): AnswerEvent | undefined {
    try {
        const event = JSON.parse(line) as unknown;
        return typeof event === 'object' && event !== null ? (event as AnswerEvent) : undefined;
    } catch {
        return undefined;
    }
}

/**
 * `brok shard info` prints the pretty-printed `shard.json`, then
 * `source:`, `sha256:`, `binary:` and `skills:` lines.
 */
export function parseShardInfo(stdout: string): ShardDetails {
    const lines = stdout.split(/\r?\n/);
    const end = lines.indexOf('}');
    const manifest = JSON.parse(lines.slice(0, end + 1).join('\n')) as ShardManifest;
    const details: ShardDetails = { manifest, skills: [] };
    for (const line of lines.slice(end + 1)) {
        const match = /^(source|binary|skills):\s+(.*)$/.exec(line);
        if (!match) {
            continue;
        }
        const [, key, value] = match;
        if (key === 'skills') {
            details.skills.push(value);
        } else if (key === 'source') {
            details.source = value;
        } else if (!value.startsWith('none')) {
            details.binary = value;
        }
    }
    return details;
}

/** brok prints `error: <message>`; keep the message. */
export function cleanError(stderr: string): string {
    const lines = stderr
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    const error = [...lines].reverse().find((line) => line.startsWith('error:'));
    return (error ? error.slice('error:'.length) : (lines[0] ?? '')).trim();
}

export function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Compares dotted versions (`0.2.10` >= `0.2.4`); unknown versions pass. */
export function isAtLeast(version: string | undefined, minimum: string): boolean {
    if (!version) {
        return true;
    }
    const parse = (v: string) =>
        v
            .split(/[.-]/)
            .slice(0, 3)
            .map((part) => Number.parseInt(part, 10) || 0);
    const [a, b] = [parse(version), parse(minimum)];
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) {
            return a[i] > b[i];
        }
    }
    return true;
}
