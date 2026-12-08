// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { message } from './core/brok';
import type { Memory, MemoryInput, ReviewReport } from './core/protocol';
import { type SessionTurn, sessionMemory } from './core/text';
import type { Knowledge } from './knowledge';
import type { BrokspaceModel } from './model';

/**
 * Brokspace's memories (`brok memory`): loaded when first needed, reloaded
 * after every change made here and when brok's status says the counts
 * changed (memories saved by coding agents, the CLI or another window).
 */
export class MemoryStore implements vscode.Disposable {
    protected readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
    readonly onDidChange = this.onDidChangeEmitter.event;
    protected readonly disposables: vscode.Disposable[] = [this.onDidChangeEmitter];

    protected _memories: Memory[] = [];
    protected _error: string | undefined;
    protected loaded = false;
    protected loading: Promise<void> | undefined;
    protected counts = '';
    protected _review: ReviewReport | undefined;
    protected _reviewError: string | undefined;

    constructor(
        protected readonly model: BrokspaceModel,
        readonly knowledge: Knowledge,
    ) {
        this.disposables.push(
            // A brok that can review, or the setting turned on: what is shown is read again.
            knowledge.onDidChange(() => {
                if (this.loaded) {
                    void this.refresh();
                } else {
                    this.onDidChangeEmitter.fire();
                }
            }),
            model.onDidChange((state) => {
                if (state.kind !== 'ready') {
                    return;
                }
                const counts = JSON.stringify(state.status.memory?.counts ?? {});
                if (this.loaded && counts !== this.counts) {
                    void this.reload();
                }
                this.counts = counts;
            }),
        );
    }

    dispose(): void {
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
    }

    get memories(): Memory[] {
        return this._memories;
    }

    get error(): string | undefined {
        return this._error;
    }

    /** What brok says may be out of date; `undefined` until read, or with a brok that cannot say. */
    get review(): ReviewReport | undefined {
        return this._review;
    }

    get reviewError(): string | undefined {
        return this._reviewError;
    }

    get isLoaded(): boolean {
        return this.loaded;
    }

    /** Whether brok says global memories are off because the workspace is isolated. */
    get isolated(): boolean {
        return !!this.model.ready?.status.isolated;
    }

    /** Whether brok keeps memories in this workspace. */
    get enabled(): boolean {
        return this.model.ready?.status.memory?.enabled !== false;
    }

    ensureLoaded(): Promise<void> {
        return this.loaded ? Promise.resolve() : this.reload();
    }

    reload(): Promise<void> {
        this.loading ??= this.doReload().finally(() => {
            this.loading = undefined;
        });
        return this.loading;
    }

    /** A read that starts now: one already under way may be from before a change. */
    async refresh(): Promise<void> {
        await this.loading?.catch(() => undefined);
        await this.reload();
    }

    protected async doReload(): Promise<void> {
        const root = this.model.root;
        if (!root || !this.model.ready || !this.enabled) {
            this._memories = [];
        } else {
            try {
                this._memories = await this.model.brok.memories(root);
                this._error = undefined;
            } catch (error) {
                this._error = message(error);
            }
        }
        this.loaded = true;
        this.onDidChangeEmitter.fire();
        await this.reloadReview(root);
    }

    /** After the list, which stays quick: reviewing reads the files the memories are about. */
    protected async reloadReview(root: string | undefined): Promise<void> {
        const had = this._review || this._reviewError;
        if (!root || !this.model.ready || !this.enabled || !this.knowledge.state.review) {
            this._review = undefined;
            this._reviewError = undefined;
            if (had) {
                this.onDidChangeEmitter.fire();
            }
            return;
        }
        try {
            this._review = await this.model.brok.memoryReview(root);
            this._reviewError = undefined;
        } catch (error) {
            this._review = undefined;
            this._reviewError = message(error);
        }
        this.onDidChangeEmitter.fire();
    }

    async save(memory: MemoryInput): Promise<Memory | undefined> {
        const root = this.model.root;
        if (!root) {
            return undefined;
        }
        const saved = await this.model.brok.saveMemory(root, memory);
        await this.refresh();
        return saved;
    }

    async forget(memory: Pick<Memory, 'id' | 'scope'>): Promise<void> {
        const root = this.model.root;
        if (root) {
            await this.model.brok.forgetMemory(root, memory.id, memory.scope);
            await this.refresh();
        }
    }

    /**
     * Saves (or updates) the memory of a chat session, unless turned off here
     * (`brokspace.chat.saveSessions`) or in brok.yml (`memory.sessions`).
     */
    async saveSession(sessionId: string, turns: SessionTurn[]): Promise<void> {
        const memory = sessionMemory(sessionId, turns);
        if (!memory || !this.model.ready || !this.sessionsEnabled) {
            return;
        }
        await this.save(memory);
    }

    /** Whether chats are saved: on in `brokspace.chat.saveSessions` and not turned off by brok's `memory` settings. */
    get sessionsEnabled(): boolean {
        const memory = this.model.ready?.status.memory;
        return (
            memory?.enabled !== false &&
            memory?.sessions !== false &&
            vscode.workspace.getConfiguration('brokspace').get<boolean>('chat.saveSessions', true)
        );
    }
}
