// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * Messages between the extension and its webviews (settings, chat). Types
 * only: the webview bundle imports this file too, so nothing here may use
 * the VS Code API.
 */

import type { ActivityStep } from './core/activity';
import type { AssistantAgents } from './core/assistant-agents';
import type { Route } from './core/composer';
import type { Features } from './core/knowledge';
import type { LevelState } from './core/levels';
import type { Progress, StepId } from './core/onboarding';
import type { TaskDetail } from './core/progress';
import type { BrokInfo, BrokStatus, BugInput, ExportEvent, Memory, ReviewReport, SourceRef } from './core/protocol';
import type { ReviewView } from './core/review';
import type { RunRecord } from './core/runs';
import type { UsageView } from './core/usage';

export type BrokspaceState =
    | { kind: 'loading' }
    | { kind: 'no-folder'; info?: BrokInfo }
    /** `folder`: whether a folder is open (assumed when absent). */
    | { kind: 'no-brok'; info: BrokInfo; folder?: boolean }
    | { kind: 'outdated'; info: BrokInfo; folder?: boolean }
    | { kind: 'not-initialized'; info: BrokInfo }
    | { kind: 'ready'; info: BrokInfo; status: BrokStatus }
    | { kind: 'error'; info: BrokInfo; message: string };

export type { TaskDetail };

/** An action of the checklist that is under way. */
export type Busy = 'install' | 'setup';

/** How `brok mcp` reaches the AI of the editor (core/mcp.ts). */
export type McpStatus =
    /** The extension offers the server to the editor. */
    | 'offered'
    /** `.vscode/mcp.json` already declares it, so the extension does not. */
    | 'workspace'
    /** `brokspace.mcp.enabled` is off. */
    | 'off'
    /** The editor has no API to register it. */
    | 'unsupported'
    /** The folder is not ready for brok yet. */
    | 'waiting';

export type Page = 'settings' | 'chat' | 'workspace' | 'agents' | 'usage' | 'integrations';

export type SettingsSection = 'overview' | 'model' | 'search' | 'memory' | 'links' | 'agents' | 'brokagents' | 'diagnostics' | 'report';

/** Diagnostics holds the bug report: `report`, or a bug to fill in, opens it. */
export function isDiagnostics(section: SettingsSection, options: ShowOptions = {}): boolean {
    return section === 'diagnostics' || section === 'report' || !!options.bug;
}

/**
 * What one settings page shows: `all` in the editor tab (the settings, then
 * Diagnostics apart); in the side bar, `settings` and `diagnostics` are two
 * tabs of their own.
 */
export type SettingsScope = 'all' | 'settings' | 'diagnostics';

/** In the side bar, each of the two pages takes only its own sections. */
export function scopeAccepts(scope: SettingsScope, section: SettingsSection, options: ShowOptions = {}): boolean {
    return scope === 'all' || (scope === 'diagnostics') === isDiagnostics(section, options);
}

/** A hidden Diagnostics tab (`active` false) waits to be opened before it runs brok stats and doctor. */
export function loadsDiagnostics(active: boolean | undefined): boolean {
    return active !== false;
}

/** Whether Engineering Knowledge shows: the setting, and what the installed brok can do. */
export interface KnowledgeState extends Features {
    enabled: boolean;
    /** The version of a brok that lacks some of it: the page says so, once. */
    missing?: string;
}

/** The parts of Settings > Memory. */
export type MemoryTab = 'memories' | 'decisions' | 'review';

export interface ShowOptions {
    memoryTab?: MemoryTab;
    addLink?: boolean;
    addMemory?: boolean;
    bug?: Partial<BugInput>;
}

/** One piece of attached context as the composer shows it (never its content). */
export interface ContextChip {
    id: string;
    kind: 'file' | 'selection' | 'diagnostics' | 'diff' | 'agents' | 'pack';
    label: string;
    persistent: boolean;
    chars: number;
    truncated: boolean;
    redactions: number;
    external: boolean;
    /** Left out of the next question: the total budget is used up. */
    omitted: boolean;
    /** What a Context Pack holds. */
    pack?: PackSummary;
}

/** A Context Pack as the composer lists it: what is in it and how fresh the index was. Untrusted text, shown as text. */
export interface PackSummary {
    indexStatus: string;
    staleFiles: string[];
    notes: string[];
    omitted: number;
    /** brok gave each item's text, so items can be pinned and dropped. */
    arrangeable: boolean;
    /** The engine that picked the code. */
    engine: 'lexical' | 'graph';
    /** In the order shown and sent; `index` is the item's place in brok's pack. */
    items: {
        index: number;
        section: string;
        ref: string;
        title: string;
        standing?: string;
        status?: string;
        why: string[];
        open: boolean;
        pocket?: string;
        stale: boolean;
        pinned: boolean;
        dropped: boolean;
    }[];
    /**
     * Installed Pocket Contexts: all of them, active or not, with why, when brok can list them (`installedKnown`);
     * else those the pack used. `index` names the pocket for `context/openPocket`.
     */
    pockets: { index?: number; name: string; active: boolean; reasons: string[]; used: number; leftOut: number; sources: number }[];
    /** brok listed every installed pocket (`brok shard list --json`). */
    installedKnown: boolean;
    /** The other engine's pack of the same task, shown beside it (setting `brokspace.pack.compareEngines`). */
    compare?: { engine: 'lexical' | 'graph'; items: { section: string; ref: string; why: string[]; pocket?: string; shared: boolean }[] };
    /** Why the side-by-side view is missing. */
    compareNote?: string;
}

export type ContextSource = 'file' | 'selection' | 'pick' | 'diagnostics' | 'tabs' | 'folder' | 'diff' | 'agents' | 'pack';

/** One question of the chat panel and its answer. */
export interface ChatTurn {
    id: string;
    question: string;
    kind: 'ask' | 'review' | 'skill' | 'search' | 'remember' | 'level' | 'agent' | 'agents';
    answer: string;
    sources: SourceRef[];
    /** `provider/model` that answered. */
    model?: string;
    /** The provider that did not answer, when a fallback answered. */
    fallbackFrom?: string;
    /** Tokens the provider reported for this answer; absent when it reported none (an agent CLI never does). */
    usage?: { input: number; output: number };
    /** Answered from the local index (no LLM). */
    local?: boolean;
    done?: boolean;
    cancelled?: boolean;
    error?: string;
    /** What was attached to this question. */
    context?: string[];
    /** The Assistant chose between searching and asking, and the other choice was open to it: the turn offers it. */
    auto?: boolean;
    /** What the assistant did to answer: the steps of this turn. */
    steps?: ActivityStep[];
    /** A `#shard` run: Retry asks the same model again (absent: the default one). */
    shard?: { agent?: string };
    /** Brok Agents runs this turn follows (`/agent`, `/agents`): drawn live while the run is known, `answer` otherwise. */
    agents?: { ids: string[] };
    /** `/pr`: the review drawn step by step, while it is the current one. */
    review?: ReviewView;
}

/** What the Brok Agents page draws: the runs and what limits them. */
export interface AgentsView {
    runs: RunRecord[];
    /** `agents.max_concurrent`: runs that work at once; the rest wait. */
    limit: number;
    /** Following the bus: false while brok is stopped. */
    connected: boolean;
    /** Why no agent can start now, in words; absent when one can. */
    unavailable?: string;
    /** `unavailable` is only that brok is stopped: the page offers to start it. */
    canStart?: boolean;
    /** Entries of `llm.providers` a run can ask. */
    providers: string[];
    /** The provider a run uses when none is chosen. */
    defaultProvider: string;
    /** The default model chosen in Settings, when it is one of `providers`. */
    chosenProvider: string;
}

export type HostMessage =
    | { type: 'agents/state'; view: AgentsView }
    /** The token usage the Usage view draws. */
    | { type: 'usage/state'; view: UsageView }
    /** The named runs, for the Assistant: the strip above the message box and the runs in the conversation. */
    | { type: 'assistant/agents'; agents: AssistantAgents }
    /** Select this run (when given) and, with `form`, open the New agent form. */
    | { type: 'agents/show'; run?: string; form?: boolean }
    | { type: 'state'; state: BrokspaceState; root?: string }
    | { type: 'memories'; memories: Memory[]; loaded: boolean; error?: string; review?: ReviewReport; reviewError?: string }
    | { type: 'knowledge/state'; knowledge: KnowledgeState }
    | { type: 'rpc'; id: number; result?: unknown; error?: string }
    /** A line of what `brok sync push` or `pull` reports while it runs. */
    | { type: 'forms/progress'; line: string }
    /** brok.yml or brok changed: a form that is open reads it again. */
    | { type: 'forms/changed' }
    /** A command asked for this integration: the page opens its form. */
    | { type: 'forms/open'; id: string }
    | { type: 'show'; section: SettingsSection; options: ShowOptions }
    /** A line of `brok skill export --json`, while the settings page exports. */
    | { type: 'agents/export'; event: ExportEvent }
    | { type: 'context/state'; items: ContextChip[]; limit: number }
    | { type: 'editor/state'; file?: string; selection: boolean; sendWith: 'enter' | 'ctrlEnter' }
    | { type: 'chat/state'; turns: ChatTurn[] }
    /** A command or shortcut asked for the chat: the sidebar leaves other tabs and focuses the message box. */
    | { type: 'chat/reveal' }
    /** A command asked for the message box: on `route`, with `draft` typed in. The sidebar shows the Assistant. */
    | { type: 'composer/set'; route: Route; draft?: string }
    /** A command or the editor chat asked for the saved sessions: the sidebar shows its History tab. */
    | { type: 'history/reveal' }
    /** A command asked for the Shard Hub: the sidebar shows its tab. */
    | { type: 'hub/reveal' }
    | { type: 'chat/turn'; turn: ChatTurn }
    | { type: 'chat/progress'; id: string; text: string }
    | { type: 'chat/chunk'; id: string; text: string }
    | { type: 'chat/steps'; id: string; steps: ActivityStep[] }
    | { type: 'chat/done'; turn: ChatTurn }
    /** The review of a `/pr` turn changed: a finding opened, dismissed or commented. */
    | { type: 'chat/review'; id: string; review?: ReviewView }
    /** Levels: what brok supports, the stored level and this conversation's `/level`. */
    | { type: 'level/state'; level: LevelState }
    | { type: 'onboarding/state'; progress: Progress; mcpEnabled: boolean; busy?: Busy; task?: TaskDetail };

export type WebviewMessage =
    | { type: 'ready' }
    /** The Usage view: its period (7 or 30 days), and a refresh. */
    | { type: 'usage/period'; days: number }
    | { type: 'usage/refresh' }
    /** The side bar view gained or lost the keyboard focus. */
    | { type: 'focus'; focused: boolean }
    | { type: 'rpc'; id: number; method: string; params?: unknown[] }
    | { type: 'command'; command: string; args?: unknown[] }
    | { type: 'open'; path: string; line?: number; endLine?: number }
    | { type: 'openFile'; path: string }
    | { type: 'openExternal'; url: string }
    /** `route`: what to do with text that is no slash command (the Assistant decides when absent). */
    /** `shard`: the page read `text` as a `#shard` run, with the model picked for it. */
    | { type: 'chat/send'; text: string; route?: Route; shard?: { agent?: string } }
    /** `task`: for a Context Pack, what the message box says; asked for when empty. */
    | { type: 'context/add'; source: ContextSource; task?: string }
    /** Opens the file of the `index`th item of the attached Context Pack. */
    | { type: 'context/openPackItem'; id: string; index: number }
    /** Pins, unpins, drops or restores the `index`th item of the attached Context Pack. */
    | { type: 'context/packItem'; id: string; index: number; action: 'pin' | 'unpin' | 'drop' | 'restore' }
    /** Opens the sources (`POCKET.md`, items) of the `index`th installed pocket shown with the attached Context Pack. */
    | { type: 'context/openPocket'; id: string; index: number }
    /** Copies the attached Context Pack, as it would be sent, to the clipboard. */
    | { type: 'context/copyPack'; id: string }
    | { type: 'context/remove'; id: string }
    | { type: 'context/pin'; id: string }
    | { type: 'chat/cancel' }
    | { type: 'chat/new' }
    | { type: 'onboarding/acknowledge' }
    | { type: 'onboarding/skip'; step: StepId }
    | { type: 'onboarding/resume'; step: StepId }
    | { type: 'onboarding/dismiss' }
    | { type: 'onboarding/reopen' }
    | { type: 'task/cancel' };
