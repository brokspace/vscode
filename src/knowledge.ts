// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as path from 'node:path';
import * as vscode from 'vscode';
import { message } from './core/brok';
import { confirmationText, dismissible, type Features, NO_FEATURES, notificationText, oneLine, snapshot } from './core/knowledge';
import { workspaceFile } from './core/paths';
import type { BrokInfo, Memory } from './core/protocol';
import type { BrokspaceModel } from './model';
import type { KnowledgeState } from './webview-protocol';

const t = vscode.l10n.t;

export const KNOWLEDGE_SETTING = 'engineeringKnowledge.enabled';
const CONFIRM_SCHEME = 'brokspace-confirm';
/** A language of its own, so the memory to read wraps (`configurationDefaults` in package.json). */
const CONFIRM_LANGUAGE = 'brokspace-confirm';

function enabled(): boolean {
    return vscode.workspace.getConfiguration('brokspace').get<boolean>(KNOWLEDGE_SETTING, true);
}

/**
 * Whether Engineering Knowledge is offered here: on in the settings, and in
 * the brok that is installed. Asks brok once for each brok it finds.
 */
export class Knowledge implements vscode.Disposable {
    private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
    readonly onDidChange = this.onDidChangeEmitter.event;
    private readonly disposables: vscode.Disposable[] = [this.onDidChangeEmitter];
    private _state: KnowledgeState = { ...NO_FEATURES, enabled: enabled() };
    /** The brok that was asked: another one, or an upgrade, is asked again. */
    private asked: { info: BrokInfo; version?: string } | undefined;
    private probing: Promise<void> = Promise.resolve();
    readonly actions: KnowledgeActions;

    constructor(private readonly model: BrokspaceModel) {
        this.actions = new KnowledgeActions(model);
        this.disposables.push(
            this.actions,
            model.onDidChange(() => this.update()),
            vscode.workspace.onDidChangeConfiguration((e) => {
                if (e.affectsConfiguration(`brokspace.${KNOWLEDGE_SETTING}`)) {
                    this.update();
                }
            }),
        );
        this.setContext();
    }

    dispose(): void {
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
    }

    get state(): KnowledgeState {
        return this._state;
    }

    /** The state once a question to brok under way is answered. */
    async settled(): Promise<KnowledgeState> {
        await this.probing;
        return this._state;
    }

    private update(): void {
        const ready = this.model.ready;
        const root = this.model.root;
        if (!enabled() || !ready || !root) {
            this.asked = undefined;
            this.set({ ...NO_FEATURES, enabled: enabled() });
            return;
        }
        const asked = { info: ready.info, version: ready.status.version };
        if (this.asked?.info === asked.info && this.asked.version === asked.version) {
            return;
        }
        this.asked = asked;
        this.probing = this.model.brok.knowledgeFeatures(root).then(
            (features) => {
                if (this.asked === asked) {
                    const all = features.decisions && features.review && features.pack;
                    this.set({ ...features, enabled: true, missing: all ? undefined : (asked.version ?? ready.info.version ?? '') });
                }
            },
            () => {
                // Not an answer: ask again at the next status.
                if (this.asked === asked) {
                    this.asked = undefined;
                }
            },
        );
    }

    private set(state: KnowledgeState): void {
        if (JSON.stringify(state) !== JSON.stringify(this._state)) {
            this._state = state;
            this.setContext();
            this.onDidChangeEmitter.fire();
        }
    }

    private setContext(): void {
        for (const feature of ['decisions', 'review', 'pack'] as (keyof Features)[]) {
            void vscode.commands.executeCommand('setContext', `brokspace.knowledge.${feature}`, this._state[feature]);
        }
    }

    /** Said when a command is asked for and cannot run. */
    explainUnavailable(): void {
        void vscode.window.showInformationMessage(
            this._state.enabled
                ? t('This needs a newer brok, in a folder set up with Brokspace. Try "brok upgrade" in a terminal.')
                : t('Engineering Knowledge is turned off (brokspace.engineeringKnowledge.enabled).'),
        );
    }
}

/**
 * The actions on engineering knowledge that need the editor. Confirming and
 * dismissing are asked here, in the editor's own windows, after the memory is
 * shown: a page of the extension can ask for the question, never answer it.
 */
export class KnowledgeActions implements vscode.TextDocumentContentProvider, vscode.Disposable {
    private readonly shown = new Map<string, string>();
    private readonly registration: vscode.Disposable;
    private opened = 0;

    constructor(private readonly model: BrokspaceModel) {
        this.registration = vscode.workspace.registerTextDocumentContentProvider(CONFIRM_SCHEME, this);
    }

    dispose(): void {
        this.registration.dispose();
    }

    provideTextDocumentContent(uri: vscode.Uri): string {
        return this.shown.get(uri.toString()) ?? '';
    }

    /** Opens the whole memory, asks, reads it again and only then confirms. `true` when confirmed. */
    async confirm(scope: string, id: string): Promise<boolean> {
        const root = this.model.root;
        if (!root) {
            return false;
        }
        const brok = this.model.brok;
        const memory = await brok.memory(root, scope, id);
        const uri = vscode.Uri.from({ scheme: CONFIRM_SCHEME, path: `/${t('Memory to confirm')} ${++this.opened}.txt` });
        this.shown.set(uri.toString(), confirmationText(memory, t));
        try {
            const document = await vscode.workspace.openTextDocument(uri);
            await vscode.window.showTextDocument(await vscode.languages.setTextDocumentLanguage(document, CONFIRM_LANGUAGE), {
                preview: false,
            });
            const no = { label: t('Not now'), detail: t('Nothing changes.') };
            const yes = { label: t('Confirm: it still holds'), detail: t('You have read the memory that is open in the editor.') };
            // The safe answer comes first, so a stray Enter confirms nothing.
            const answer = await vscode.window.showQuickPick([no, yes], {
                title: t('Confirm "{0}"?', oneLine(memory.title).slice(0, 80)),
                placeHolder: t('Read it in the editor first'),
                ignoreFocusOut: true,
            });
            if (answer !== yes || !(await this.unchanged(root, memory))) {
                return false;
            }
            await brok.confirmMemory(root, scope, id);
        } finally {
            await this.close(uri);
        }
        void vscode.window.showInformationMessage(t('Confirmed: {0}', notificationText(memory.title)));
        return true;
    }

    /** Says what would stop being reported, and dismisses it only when the person agrees. */
    async dismiss(scope: string, id: string): Promise<boolean> {
        const root = this.model.root;
        if (!root) {
            return false;
        }
        const brok = this.model.brok;
        const memory = await brok.memory(root, scope, id);
        const kinds = dismissible(memory.signals);
        if (!kinds.length) {
            void vscode.window.showInformationMessage(t('There is nothing to dismiss about this memory.'));
            return false;
        }
        const reasons = (memory.signals ?? [])
            .filter((signal) => kinds.includes(signal.kind))
            .map((signal) => `- ${oneLine(signal.evidence ? `${signal.reason} (${signal.evidence})` : signal.reason).slice(0, 200)}`);
        const dismiss = t('Dismiss');
        const answer = await vscode.window.showWarningMessage(
            t('Stop reporting this about "{0}"?', oneLine(memory.title).slice(0, 120)),
            {
                modal: true,
                detail: [...reasons, '', t('Only for you, on this machine: the file is not changed. A new change is reported again.')].join(
                    '\n',
                ),
            },
            dismiss,
        );
        if (answer !== dismiss || !(await this.unchanged(root, memory))) {
            return false;
        }
        await brok.dismissMemory(root, scope, id, kinds);
        return true;
    }

    /** Read again right before the call: brok takes no word of what the person saw. */
    private async unchanged(root: string, shown: Memory): Promise<boolean> {
        const now = await this.model.brok.memory(root, shown.scope, shown.id);
        if (snapshot(now) === snapshot(shown)) {
            return true;
        }
        void vscode.window.showWarningMessage(t('This memory changed while you were reading it, so nothing was done. Look at it again.'));
        return false;
    }

    private async close(uri: vscode.Uri): Promise<void> {
        const tabs = vscode.window.tabGroups.all
            .flatMap((group) => group.tabs)
            .filter((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString());
        await vscode.window.tabGroups.close(tabs).then(undefined, () => undefined);
        this.shown.delete(uri.toString());
    }

    /** The folder evidence paths are relative to: brok's workspace root. */
    private base(): string | undefined {
        return this.model.ready?.status.root ?? this.model.root;
    }

    /** Opens evidence or a pack item at its lines, only inside the workspace. */
    async openEvidence(file: unknown, start?: unknown, end?: unknown): Promise<void> {
        const root = this.base();
        const found = root ? workspaceFile(root, file) : undefined;
        if (!found) {
            void vscode.window.showInformationMessage(t('Only files that exist inside this workspace are opened from here.'));
            return;
        }
        const first = typeof start === 'number' && start > 0 ? Math.floor(start) - 1 : undefined;
        const last = typeof end === 'number' && end > 0 ? Math.floor(end) - 1 : undefined;
        try {
            await vscode.window.showTextDocument(vscode.Uri.file(found), {
                preview: true,
                selection: first === undefined ? undefined : new vscode.Range(first, 0, Math.max(first, last ?? first), 10_000),
            });
        } catch (error) {
            void vscode.window.showErrorMessage(notificationText(message(error)));
        }
    }

    /** The file of a decision. One that comes with the repository is opened only inside it. */
    async openDecision(ref: string): Promise<void> {
        const root = this.model.root;
        const base = this.base();
        if (!root || !base) {
            return;
        }
        const decision = await this.model.brok.decision(root, ref);
        if (decision.scope === 'adr' || decision.scope === 'shared') {
            await this.openEvidence(path.relative(base, decision.path));
        } else {
            await vscode.window.showTextDocument(vscode.Uri.file(decision.path), { preview: true });
        }
    }
}
