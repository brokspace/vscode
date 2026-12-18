// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { message } from './core/brok';
import {
    buildConsentScreen,
    buildQuarantineScreen,
    type ConsentScreen,
    errorAdvice,
    packagePageUrl,
    QUARANTINE_DOCS_URL,
    type QuarantineNotice,
    quarantineNotice,
    runApprovals,
    safeText,
} from './core/install-consent';
import { drive, FORBIDDEN_FLAGS, type InstallOutcome, installArgs, type Vote, type VoteResult } from './core/install-protocol';
import { describeSource, type InstallSource } from './core/install-source';
import { noLinks } from './core/text';
import type { InstallFlow } from './install';
import type { BrokspaceModel } from './model';
import { showErrorMessage, showInformationMessage, showWarningMessage } from './notify';

const t = vscode.l10n.t;

/**
 * The consented install (ADR 0041): `brok shard install ... --consent-stdio` as a subprocess, the consent screen
 * built from brok's `consent` event, and the person's answer as the one `decision` line. This is the only way the
 * extension installs a shard. It never passes `--yes`, `--force`, `--allow-unverified`, `--allow-build`,
 * `--accept-permission-changes`, `--hub` or `--tag`, and nothing is approved without a click on the screen.
 */
export class ConsentInstall implements InstallFlow {
    constructor(
        private readonly model: BrokspaceModel,
        private readonly output: vscode.OutputChannel,
    ) {}

    async run(source: InstallSource, folder: vscode.WorkspaceFolder): Promise<boolean> {
        const args = installArgs(source);
        if (args.some((arg) => FORBIDDEN_FLAGS.includes(arg.split('=')[0]))) {
            throw new Error('refusing to start an install with a flag that stands for a decision');
        }
        const name = safeText(describeSource(source), 120);
        this.output.appendLine(`\n${t('Installing {0}', name)}: brok ${args.join(' ')}`);
        const abort = new AbortController();
        const child = this.model.brok.startInstall(folder.uri.fsPath, args);
        let approved = false;
        let release: () => void = () => undefined;
        const ready = new Promise<void>((resolve) => {
            release = resolve;
        });
        let report: (message: string) => void = () => undefined;
        // The progress notification covers the asking, the download and the checks, and goes away when the screen opens.
        void vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: t('Checking {0}…', name), cancellable: true },
            (progress, token) => {
                token.onCancellationRequested(() => abort.abort());
                report = (message) => progress.report({ message: noLinks(safeText(message, 120)) });
                return ready;
            },
        );
        let outcome: InstallOutcome;
        try {
            outcome = await drive(
                child,
                {
                    onProgress: (message) => {
                        this.output.appendLine(`  ${safeText(message, 400)}`);
                        report(message);
                    },
                    onConsent: async (consent) => {
                        release();
                        const screen = buildConsentScreen(consent, source, folder.uri.fsPath, t);
                        const decision = await this.ask(screen);
                        approved = decision !== undefined;
                        return decision;
                    },
                },
                { signal: abort.signal, onStderr: (text) => this.output.append(text) },
            );
        } finally {
            release();
        }
        this.show(outcome, source, approved, folder);
        void this.model.refresh();
        return outcome.kind === 'installed';
    }

    /** The screen: "Do Not Install" is the focused button, Escape and closing cancel, one click per step. */
    private async ask(screen: ConsentScreen) {
        if (screen.kind === 'blocked') {
            this.output.appendLine(`  ${screen.text}`);
            void showErrorMessage(screen.text);
            return undefined;
        }
        this.output.appendLine(`\n${screen.title}\n${screen.full}`);
        return runApprovals(screen.steps, async (step) => {
            // VS Code focuses the first button and adds Cancel (Escape, the close button) itself. Listing "Do Not Install" first
            // makes that the default: Enter never installs. (With Cancel first, Enter on VS Code 1.94 to 1.149 chose Install.)
            const no: vscode.MessageItem = { title: t('Do Not Install') };
            const yes: vscode.MessageItem = { title: step.button };
            return (await showWarningMessage(step.message, { modal: true, detail: step.detail }, no, yes)) === yes;
        });
    }

    /**
     * A quarantined version: why the editor cannot install it, and the command for a terminal. Nothing here acknowledges the
     * quarantine or runs the command: brok only accepts that in a terminal (ADR 0042), and the extension never passes the flag
     * for it.
     */
    private async explainQuarantine(notice: QuarantineNotice): Promise<void> {
        const screen = buildQuarantineScreen(notice, t);
        this.output.appendLine(`\n${screen.title}\n${screen.detail}\n  ${QUARANTINE_DOCS_URL}`);
        const copy: vscode.MessageItem = { title: screen.copy };
        const docs: vscode.MessageItem = { title: screen.docs };
        const choice = await showWarningMessage(screen.title, { modal: true, detail: screen.detail }, copy, docs);
        if (choice === copy) {
            await vscode.env.clipboard.writeText(screen.command);
            void showInformationMessage(t('Command copied. Paste it in a terminal.'));
        } else if (choice === docs) {
            void vscode.env.openExternal(vscode.Uri.parse(QUARANTINE_DOCS_URL));
        }
    }

    /** `brok shard vote`, with the receipt brok kept; the result offers to take the vote back. */
    private async vote(folder: vscode.WorkspaceFolder, pkg: string, version: string, vote: Vote): Promise<void> {
        const label = `${safeText(pkg, 80)}@${safeText(version, 40)}`;
        let result: VoteResult;
        try {
            result = await this.model.brok.shardVote(folder.uri.fsPath, pkg, version, vote);
        } catch (error) {
            const reason = safeText(message(error), 300);
            this.output.appendLine(`brok shard vote ${label} ${vote}: ${reason}`);
            void showWarningMessage(t('Your vote on {0} was not recorded: {1}', label, reason));
            return;
        }
        const { installs, upvotes, downvotes } = result.stats;
        const counts = t('installs: {0}, up: {1}, down: {2}', installs, upvotes, downvotes);
        if (result.vote === 'none') {
            void showInformationMessage(t('Your vote on {0} was taken back ({1}).', label, counts));
            return;
        }
        const takeBack = t('Take Vote Back');
        const text =
            result.vote === 'up'
                ? t('Your positive vote on {0} was recorded ({1}).', label, counts)
                : t('Your negative vote on {0} was recorded ({1}).', label, counts);
        this.output.appendLine(text);
        void showInformationMessage(text, takeBack).then((choice) => {
            if (choice === takeBack) {
                void this.vote(folder, pkg, version, 'none');
            }
        });
    }

    private show(outcome: InstallOutcome, source: InstallSource, approved: boolean, folder: vscode.WorkspaceFolder): void {
        switch (outcome.kind) {
            case 'installed': {
                const { name, version } = outcome.event;
                const restart = t('Restart Brokspace');
                const text = outcome.event.restartRequired
                    ? t('{0} {1} installed. Restart Brokspace to start it.', safeText(name, 80), safeText(version, 40))
                    : t('{0} {1} installed.', safeText(name, 80), safeText(version, 40));
                this.output.appendLine(text);
                // brok kept a receipt for one vote on this version (brokspace/brok#600): offer it, never ask in a modal.
                const voteUp = t('Vote Up');
                const voteDown = t('Vote Down');
                const buttons = [...(outcome.event.restartRequired ? [restart] : []), ...(outcome.event.canVote ? [voteUp, voteDown] : [])];
                // Not awaited: a notification with a button waits for the person, and the next request must not.
                void showInformationMessage(text, ...buttons).then((choice) => {
                    if (choice === restart) {
                        void vscode.commands.executeCommand('brokspace.restart');
                    } else if (choice === voteUp || choice === voteDown) {
                        void this.vote(folder, outcome.event.package, version, choice === voteUp ? 'up' : 'down');
                    }
                });
                return;
            }
            case 'error': {
                this.output.appendLine(`  ${outcome.code}: ${safeText(outcome.message, 600)}`);
                if (outcome.code === 'declined') {
                    void showInformationMessage(t('Nothing was installed.'));
                    return;
                }
                const quarantine = quarantineNotice(outcome.code, outcome.message, source);
                if (quarantine) {
                    void this.explainQuarantine(quarantine);
                    return;
                }
                const advice = errorAdvice(outcome.code);
                const text = safeText(outcome.message, 600);
                if (advice === 'terminal') {
                    void showErrorMessage(
                        `${text} ${t('Brokspace never replaces an installed shard from here: use brok in a terminal if you mean to.')}`,
                    );
                    return;
                }
                const page =
                    source.kind === 'hub' && !process.env.BROK_HUB_URL ? packagePageUrl(`${source.namespace}/${source.name}`) : undefined;
                if (advice === 'package-page' && page) {
                    const open = t('Open the Package Page');
                    void showErrorMessage(text, open).then((choice) => {
                        if (choice === open) {
                            void vscode.env.openExternal(vscode.Uri.parse(page));
                        }
                    });
                    return;
                }
                void showErrorMessage(text);
                return;
            }
            case 'cancelled':
                void showInformationMessage(
                    outcome.afterAnswer
                        ? t('Stopped after you approved it. Run "brok shard list" in a terminal to see whether it was installed.')
                        : t('Nothing was installed.'),
                );
                return;
            case 'failed':
                this.output.appendLine(`  ${outcome.reason}: ${safeText(outcome.detail, 600)}`);
                void showErrorMessage(
                    approved
                        ? t(
                              'The install stopped without a result after you approved it ({0}). Run "brok shard list" in a terminal to see whether it was installed.',
                              safeText(outcome.detail, 200),
                          )
                        : t(
                              'The install did not finish, and nothing was installed ({0}). See the Brokspace output for details.',
                              safeText(outcome.detail, 200),
                          ),
                );
                return;
        }
    }
}
