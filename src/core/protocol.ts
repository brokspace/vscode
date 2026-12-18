// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * What `brok` prints with `--json` (docs/integrations.md in brokspace/brok):
 * the one contract between Brokspace and editors, scripts and CI.
 */

import type { Collaboration } from './levels';

/** Oldest brok with the JSON output the extension relies on (doctor, stats and bug reports). */
export const MINIMUM_BROK_VERSION = '0.4.0';
/** The first brok major this extension has not been written for; a download never goes there. */
export const UNSUPPORTED_BROK_MAJOR = 1;

export interface BrokInfo {
    /** Whether a working `brok` was found. */
    found: boolean;
    /** The executable used (absolute when bundled or configured). */
    path: string;
    version?: string;
    /** Why `brok` could not be used. */
    error?: string;
    /** brok is there, and does not start. */
    broken?: boolean;
    /** Windows cannot start brok without the Microsoft Visual C++ Redistributable. */
    missingRuntime?: boolean;
    /** The platform brok would run on (`win32`, `darwin`, `linux`). */
    platform?: string;
}

/** `brok status --json`. */
export interface BrokStatus {
    version: string;
    initialized: boolean;
    root?: string;
    daemon?: { running: boolean };
    backends?: string[];
    embeddings?: { enabled: boolean; model: string; dimensions: number };
    llm?: StatusLlm;
    index?: IndexPartition[];
    shards?: ShardInfo[];
    links?: LinkStatus[];
    /** Present, and true, only in an isolated workspace (brok 0.15 and newer). */
    isolated?: boolean;
    /** Present only in a Meta Workspace (brok 0.6 and newer). */
    members?: MemberStatus[];
    memory?: { enabled: boolean; sessions: boolean; global: boolean; counts: Record<MemoryScope, number> };
    /** What works right now (brok 0.13 and newer). */
    readiness?: Readiness;
    /** The chunk store and its vector server (a brok that has `brok store`). */
    store?: StoreInfo;
}

/** `store` of `brok status --json`. Open: a newer brok may say more. */
export interface StoreInfo {
    /** `index.store`. */
    setting: string;
    /** The setting is `qdrant` and a server is connected: vectors are sent. */
    active: boolean;
    large_index?: boolean;
    warning?: string | null;
    /** The vector server this machine connected the workspace to; `null` when there is none. */
    server?: {
        kind: string;
        url: string;
        api_key_env?: string | null;
        collection: string;
        points_acknowledged?: number;
        up_to_date?: boolean;
        health?: { reachable: boolean; version?: string; collection_exists?: boolean; points?: number; error?: string };
    } | null;
}

/**
 * `readiness` of `brok status --json`. The values are open: a newer brok may
 * send states and codes this extension does not know.
 */
export interface Readiness {
    text_search: { state: string };
    meaning_search: { state: string; embedded: number; chunks: number };
    agent: { state: string };
    model: { state: string };
    next_action?: { code: string; command?: string } | null;
}

export type MemoryScope = 'private' | 'shared' | 'global';
export type MemoryKind = 'note' | 'decision' | 'fact' | 'session' | 'handoff';

/** One entry of `brok memory list --json`. */
export interface Memory {
    id: string;
    title: string;
    kind: MemoryKind | 'link';
    scope: MemoryScope;
    tags: string[];
    created: string;
    updated: string;
    source?: string;
    body: string;
    /** Absolute path of the Markdown file. */
    path: string;
    /** `confirmed`, `repository` or `suggestion`; absent from session records and older brok. */
    standing?: string;
    /** `active`, `needs-review`, `stale` or `superseded`. `memory list` computes only what files state and supersession. */
    status?: string;
    verified?: string;
    verified_here?: string;
    supersedes?: string[];
    superseded_by?: string[];
    relates_to?: string[];
    evidence?: Evidence[];
    /** Why it is up for review (`show` and `review`, never `list`). */
    signals?: Signal[];
    warnings?: string[];
}

/**
 * One piece of evidence of a memory or decision (brok docs/memory.md). `state`,
 * `path` and the lines are what brok found looking it up: absent from
 * `memory list`, and for what brok never checks (`pr`).
 */
export interface Evidence {
    type: string;
    target: string;
    fingerprint?: string;
    /** `resolved`, `moved` or `unresolved`. */
    state?: string;
    path?: string;
    start_line?: number;
    end_line?: number;
    changed?: boolean;
    detail?: string;
}

/** One reason a memory is up for review. */
export interface Signal {
    kind: string;
    status: string;
    reason: string;
    evidence?: string;
}

/** `brok memory review --json`. */
export interface ReviewReport {
    items: ReviewItem[];
    checked: number;
    review_after?: number;
    not_checked: number;
}

export interface ReviewItem {
    ref: string;
    id: string;
    scope: string;
    title: string;
    kind: string;
    standing: string;
    status: string;
    updated: string;
    path: string;
    signals: Signal[];
    evidence?: Evidence[];
}

/** One decision of `brok memory decisions ... --json`: a decision memory, or an ADR file (scope `adr`). */
export interface Decision {
    ref: string;
    id: string;
    scope: string;
    title: string;
    tags: string[];
    created: string;
    updated: string;
    path: string;
    standing: string;
    status: string;
    source?: string;
    stated_status?: string;
    signals?: Signal[];
    supersedes?: string[];
    superseded_by?: string[];
    proposed_by?: string[];
    relates_to?: string[];
    related_by?: string[];
    evidence?: Evidence[];
    warnings?: string[];
    /** `show` only. */
    body?: string;
    alternatives?: string;
    shares_evidence?: { ref: string; evidence: string[] }[];
}

export interface DecisionList {
    decisions: Decision[];
    total: number;
    warnings?: string[];
}

/** `brok pack <task> --json`. `title`, `why` and `content` are untrusted data; `text` is what goes in a prompt. */
export interface ContextPack {
    schema: number;
    text: string;
    task: string;
    estimated_tokens: number;
    bytes: number;
    index: { status: string; stale_files?: string[] };
    notes?: string[];
    items?: PackItem[];
    omitted?: { total: number };
    /** The installed Pocket Contexts that apply to the workspace (brok with pockets only). */
    pockets?: PocketUse[];
    /** The graph engine, when it picked the code. */
    engine?: { name?: string };
}

/** One installed pocket as `brok shard list --json` gives it (brok with `--json` on shard list only). */
export interface InstalledPocket {
    /** `<shard>/<pocket>`. */
    name: string;
    /** Whether `applies_to` matches this workspace and the pocket is not turned off. */
    active: boolean;
    /** Why it is active or not, in brok's words. */
    reasons: string[];
    /** Absolute paths of `POCKET.md` and the item files, as brok gave them. */
    sources: string[];
}

/** One installed pocket as a pack used it. */
export interface PocketUse {
    shard: string;
    pocket: string;
    version: string;
    items_used: number;
    items_left_out: number;
}

export interface PackItem {
    section: string;
    kind: string;
    ref: string;
    title: string;
    standing?: string;
    status?: string;
    why?: string[];
    /** Of a memory outside the project, a full path on this machine: never shown. */
    path?: string;
    start_line?: number;
    end_line?: number;
    /** The quoted text of the item (untrusted); absent in packs of an older brok. */
    content?: string;
    /** Its file changed since it was indexed. */
    index_stale?: boolean;
    /** `<shard>/<pocket>@<version>`, for an item of a Pocket Context. */
    pocket?: string;
}

/** What to remember (`brok memory add`). */
export interface MemoryInput {
    title: string;
    body?: string;
    kind?: MemoryKind;
    scope?: MemoryScope;
    tags?: string[];
    /** Replaces the memory with this id (same scope). */
    id?: string;
    /** Who writes it, for example `vscode` or `mcp`. */
    source?: string;
}

/** One entry of `brok link list --json`. */
export interface LinkStatus {
    name: string;
    kind: 'local' | 'git';
    /** The sources, relative to the workspace when possible. */
    root: string;
    /** Absolute directory of the sources. */
    path: string;
    git?: string;
    branch?: string;
    description?: string;
    memory: boolean;
    index: 'own' | 'managed';
    exists: boolean;
    files: number;
    chunks: number;
    error?: string;
}

/** One Meta Workspace member in `brok status --json`. */
export interface MemberStatus {
    id: string;
    /** Absolute directory of its sources. */
    root: string;
    /** `repository`, `directory`, `missing` or `not_cloned`; a newer brok may add values. */
    state: string;
    /** Whether the directory has a Brokspace of its own. */
    has_brokspace: boolean;
    /** For a member brok indexes itself (brok 0.17 and newer): whether it has. */
    indexed?: boolean;
    git?: string | null;
}

/** An edge of `brok workspace list --json`. */
export interface Relationship {
    from: string;
    /** `consumes_api`, `depends_on`...; a newer brok may add kinds. */
    kind: string;
    to: string;
}

/** What to link (`brok link add`). */
export interface LinkInput {
    name: string;
    /** A directory or a git URL. */
    target: string;
    branch?: string;
    description?: string;
    memory?: boolean;
}

export interface IndexPartition {
    tier: string;
    path: string;
    files: number;
    chunks: number;
    backend: string;
    semantic: boolean;
}

export interface ShardInfo {
    name: string;
    version: string;
    description: string;
    state: 'enabled' | 'disabled' | 'skills' | 'missing-binary';
    source?: string | null;
}

/** A shard's `shard.json` (the fields the extension shows). */
export interface ShardManifest {
    name: string;
    version: string;
    description: string;
    authors?: string[];
    license?: string | null;
    repository?: string | null;
    runtime?: string;
    skills?: string[];
    permissions?: {
        filesystem?: { read?: string[]; write?: string[] };
        network?: boolean;
        process?: string[];
        env?: string[];
        /** Secrets of brok's local store the shard may read, once granted. */
        secrets?: string[];
    };
    subscribes_to?: string[];
    publishes_to?: string[];
}

/** `brok shard info <name>`: the manifest and where the shard comes from. */
export interface ShardDetails {
    manifest: ShardManifest;
    source?: string;
    binary?: string;
    skills: string[];
}

/** One hit of `brok search --json`. */
export interface SearchHit {
    path: string;
    start_line: number;
    end_line: number;
    kind: string;
    symbol?: string | null;
    score: number;
    content: string;
    partition?: string;
}

/** One entry of `brok skill list --json`. */
export interface SkillInfo {
    name: string;
    description: string;
    user_invoked: boolean;
    source: string;
    bucket?: string | null;
}

export interface SourceRef {
    path: string;
    start_line: number;
    end_line: number;
    symbol?: string;
    /** What a search found there: the first line of the passage. Not part of brok's answers. */
    excerpt?: string;
    /** `memory` for a saved memory; other kinds of passage are code. */
    kind?: string;
    /** `@name` of the linked workspace a result comes from; absent for this workspace and for memories. */
    partition?: string;
}

export interface ConversationTurn {
    role: 'user' | 'assistant';
    content: string;
}

/** What to stream an answer for. */
export type AnswerRequest =
    | { kind: 'ask'; prompt: string; history?: ConversationTurn[]; collaboration?: Collaboration }
    | { kind: 'review'; staged?: boolean; base?: string }
    /** `shard` and `provider`: a `#shard` run, on a model picked for this run only. */
    | { kind: 'skill'; name: string; input: string; shard?: string; provider?: string; collaboration?: Collaboration };

export interface AnswerDone {
    provider?: string;
    model?: string;
    /** The provider that was asked, when the configured fallback answered instead. */
    fallbackFrom?: string;
    sources: SourceRef[];
    /** What the provider reported, when it did (an agent CLI never does). */
    usage?: { input: number; output: number };
}

/** One check of `brok doctor --json`. */
export interface DoctorCheck {
    status: 'ok' | 'warn' | 'fail';
    name: string;
    detail: string;
    fix?: string;
}

export interface Latency {
    count: number;
    p50_ms?: number | null;
    p95_ms?: number | null;
}

/** `brok stats --json`: the local metrics of the last `days` days. */
export interface StatsSummary {
    days: number;
    events: number;
    search: { latency: Latency; empty: number; semantic: number; with_links: number; with_memories: number };
    answers: { latency: Latency; first_token: Latency; failed: number; models: Record<string, number>; skills: Record<string, number> };
    index: { latency: Latency; files_indexed: number; last?: string | null };
    errors: { count: number; commands: Record<string, number>; recent: { at: string; command: string; message: string }[] };
}

/** Where a bug report goes: the CLI, the agent (answers, reviews, skills) or this extension. */
export type BugRepo = 'brok' | 'brok-agent' | 'vscode';

/** What to report (`brok bug`). */
export interface BugInput {
    repo: BugRepo;
    title: string;
    whatHappened?: string;
    expected?: string;
    steps?: string;
    /** Environment lines the editor adds (its versions). */
    context?: string;
}

/** `brok bug --json`: the prefilled issue form and the saved report. */
export interface BugReport {
    repo: BugRepo;
    url: string;
    file: string;
    /** `file` with the home directory as `~`. */
    file_shown?: string;
    /** Markdown, secrets masked. */
    report: string;
}

/** `brok config get --json`: the parts of brok.yml the extension edits. */
export interface BrokConfig {
    workspace: {
        submodules: boolean;
        links: Record<string, { path?: string; git?: string; branch?: string; description?: string; memory?: boolean }>;
    };
    index: { include: string[]; exclude: string[]; max_file_kb: number; max_chunk_lines: number; store: string };
    embeddings: { enabled: boolean; model: string; variant: string; dimensions: number; device: string; batch_size: number };
    search: { limit: number; cold_weight: number; link_weight: number };
    memory: { enabled: boolean; sessions: boolean; global: boolean };
    /** `fallback`: one provider, or several tried in order (brok#454). */
    llm: { default: string; providers: Record<string, LlmProvider>; fallback?: string | string[]; roles?: Record<string, string> };
    /** `shards.<name>.enabled`: a shard is on unless this says `false`. */
    shards?: Record<string, { enabled?: boolean }>;
    /** `skills.export`: Quick Skill folder per code agent (brok#444). */
    skills?: { export?: Record<string, string> };
    [section: string]: unknown;
}

/** `llm` of `brok status --json`: `model` is empty for an agent CLI on its own default, null when no model resolves. */
export interface StatusLlm {
    provider: string;
    model?: string | null;
    base_url?: string | null;
}

export interface LlmProvider {
    /** `cli`: an agent CLI brok starts (brok#441); absent: an OpenAI-compatible API. */
    kind?: 'openai' | 'cli';
    base_url: string;
    model: string;
    api_key_env?: string;
    /** Name of a secret in brok's local store that holds the key (never the key). */
    api_key_secret?: string;
    temperature?: number;
    max_tokens?: number;
    /** Estimated tokens a prompt for this model may use. */
    max_input_tokens?: number;
    /** `kind: cli`: extra arguments placed before brok's own. */
    args?: string[];
    /** `kind: cli`: `claude`, `codex`, `gemini` or `qwen`. */
    command?: string;
    /** `kind: cli`: absolute path of the executable when it is not on PATH. */
    path?: string;
}

/** A line of `brok llm models --json` (brok#442). */
export interface LlmCatalog {
    id: string;
    kind: 'api' | 'cli';
    default: boolean;
    model: string;
    source: 'reported' | 'suggested';
    models: string[];
    error?: string;
}

/** A line of `brok llm check --json` (brok#442). */
export interface LlmCheck {
    id: string;
    kind: 'api' | 'cli';
    ok: boolean;
    latency_ms?: number;
    error?: string;
    /** For an agent CLI: `login not verified`. */
    note?: string;
}

/** An agent CLI on this machine (`brok setup llm --detect --json`, brok#441). */
export interface DetectedCli {
    id: string;
    name: string;
    path: string;
    version?: string;
    models?: string[];
    login: 'ok' | 'needed' | 'unknown';
    login_command: string;
}

export interface CommandResult {
    code: number;
    stdout: string;
    stderr: string;
}

/** One code agent in `brok setup agents --status --json` (brok#443). */
export interface AgentStatus {
    id: string;
    name: string;
    detected: boolean;
    /** `null` when brok cannot tell: the agent keeps MCP servers in user settings (Codex). */
    connected: boolean | null;
    config_path: string | null;
    mcp: boolean;
    skills_dir: string | null;
    skills: number;
}

/** What to do by hand, for an agent whose MCP servers live in user settings (Codex). */
export interface AgentManual {
    file: string;
    snippet?: string;
    remove?: string;
}

/** `brok setup agents --enable <id> --json`. */
export interface AgentEnabled {
    id: string;
    status: AgentStatus | null;
    manual: AgentManual | null;
}

/** `brok setup agents --disable <id> --json`. */
export interface AgentDisabled {
    id: string;
    removed: { mcp: string | null; skills: number; skills_left: number };
    manual: AgentManual | null;
}

/** An MCP server declared in one of the workspace's agent configs. */
export interface DeclaredServer {
    name: string;
    source: string;
    transport: string;
    brok: boolean;
    status: 'available' | 'missing' | 'unchecked' | 'unparsed' | string;
}

/** `brok mcp status --json`. */
export interface McpServers {
    brok: { startable: boolean; command: string; on_path: boolean; workspace: boolean; daemon: boolean };
    servers: DeclaredServer[];
}

/** What one agent's folder received from `brok skill export --json`. */
export interface ExportSummary {
    agent: string;
    dir: string;
    shared_with?: string[];
    exported: string[];
    skipped: { skill: string; reason: string }[];
    errors: { skill: string | null; error: string }[];
}

/** One line of `brok skill export --json`. */
export type ExportEvent =
    | { type: 'progress'; agent: string; skill: string; index: number; total: number }
    | ({ type: 'summary' } & ExportSummary);
