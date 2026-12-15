// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { isAtLeast } from './core/brok';
import { type InstallLinkType, parseInstallUri } from './core/install-link';
import {
    CONSENT_STDIO_BROK_VERSION,
    InstallGate,
    type InstallSource,
    parseInstallInput,
    preflight,
    type Refusal,
    sourceOfRequest,
    supportsConsentStdio,
} from './core/install-source';
import type { BrokspaceModel } from './model';
import { showInformationMessage, showWarningMessage } from './notify';

const t = vscode.l10n.t;

/** What happens once a request passed the pre-flight: the consent screen (`src/install-consent.ts`). */
export interface InstallFlow {
    /** Whether the shard was installed. */
    run(source: InstallSource, folder: vscode.WorkspaceFolder): Promise<boolean>;
}

/** How a request ended before or at the flow, for tests: `started` means the flow was given the request. */
export type LinkOutcome = 'invalid' | 'refused' | 'dropped' | 'cancelled' | 'started';

/**
 * Gets an install request into the editor safely (ADR 0041, section 8): a link and the "Install from the Hub..."
 * command end in the same typed request, which is checked with no side effects, one at a time. Showing what brok
 * verified, and asking, is the flow's job. A link only ever opens that screen.
 */
export class InstallLinks implements vscode.Disposable {
    private readonly gate = new InstallGate();
    private readonly disposables: vscode.Disposable[] = [];

    constructor(
        private readonly model: BrokspaceModel,
        private readonly flow: InstallFlow,
    ) {
        this.disposables.push(
            vscode.window.registerUriHandler({ handleUri: (uri) => void this.handleUri(uri).catch(() => undefined) }),
            vscode.commands.registerCommand('brokspace.installFromHub', () => this.fromCommand()),
        );
    }

    dispose(): void {
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
    }

    /** `vscode://brokspace.brokspace/install?...`: the editor routed it here by extension id. */
    async handleUri(uri: vscode.Uri): Promise<LinkOutcome> {
        if (uri.path !== '/install') {
            void showInformationMessage(t('Brokspace does not handle this link. Nothing was changed.'));
            return 'invalid';
        }
        const parsed = parseInstallUri(uri);
        if (!parsed.ok) {
            void showInformationMessage(
                parsed.error.code === 'unsupported_version'
                    ? t('This link needs a newer Brokspace. Update the extension and open the link again.')
                    : t('This install link is not valid, so nothing was installed.'),
            );
            return 'invalid';
        }
        return (await this.start(sourceOfRequest(parsed.request), parsed.request.type)).outcome;
    }

    /** The same request without a link, for editors whose scheme the Hub does not know. */
    async fromCommand(): Promise<LinkOutcome> {
        const answer = await vscode.window.showInputBox({
            prompt: t('Install from the Hub: a package, as namespace/name or namespace/name@1.2.0'),
            placeHolder: 'acme/license-check@1.2.0',
            validateInput: (value) => {
                const parsed = parseInstallInput(value);
                return parsed.ok && parsed.source.kind === 'hub'
                    ? undefined
                    : t('Use namespace/name, or namespace/name@1.2.0 for one version.');
            },
        });
        const parsed = answer === undefined ? undefined : parseInstallInput(answer);
        if (!parsed?.ok || parsed.source.kind !== 'hub') {
            return 'cancelled';
        }
        return (await this.start(parsed.source)).outcome;
    }

    /**
     * Every install of a shard from the extension: a Hub package, a git URL or a folder, the same pre-flight, the same
     * screen. `true` when it was installed.
     */
    async install(source: InstallSource): Promise<boolean> {
        return (await this.start(source)).installed;
    }

    /** Checks what can be checked with no side effects, then hands the request to the flow. */
    async start(source: InstallSource, type?: InstallLinkType): Promise<{ outcome: LinkOutcome; installed: boolean }> {
        const leave = this.gate.enter();
        if (!leave) {
            void showInformationMessage(t('Another install is waiting for your answer. Finish or cancel it, then try again.'));
            return { outcome: 'dropped', installed: false };
        }
        try {
            const folders = (vscode.workspace.workspaceFolders ?? []).filter((folder) => folder.uri.scheme === 'file');
            const state = await this.model.refresh();
            const info = 'info' in state ? state.info : undefined;
            const folder = folders[0];
            let help: string | undefined;
            if (folder && info?.found) {
                const result = await this.model.brok.run(folder.uri.fsPath, ['shard', 'install', '--help']);
                help = result.code === 0 ? result.stdout : undefined;
            }
            const refusal = preflight({
                trusted: vscode.workspace.isTrusted,
                folders: folders.length,
                brok: state.kind,
                consentStdio: supportsConsentStdio(info?.version, help, isAtLeast),
                type,
            });
            if (refusal) {
                this.explain(refusal, info?.version, 'message' in state ? state.message : undefined);
                return { outcome: 'refused', installed: false };
            }
            const target = await this.chooseFolder(folders);
            if (!target) {
                return { outcome: 'cancelled', installed: false };
            }
            const installed = await this.flow.run(source, target);
            return { outcome: 'started', installed };
        } finally {
            leave();
        }
    }

    /** The only folder, or the one the person picks: never a guess, never the home folder by default. */
    private async chooseFolder(folders: vscode.WorkspaceFolder[]): Promise<vscode.WorkspaceFolder | undefined> {
        if (folders.length === 1) {
            return folders[0];
        }
        const picked = await vscode.window.showQuickPick(
            folders.map((folder) => ({ label: folder.name, description: folder.uri.fsPath, folder })),
            { title: t('Install into which folder?'), placeHolder: t('The shard is installed into this folder only') },
        );
        return picked?.folder;
    }

    private explain(refusal: Refusal, version: string | undefined, detail: string | undefined): void {
        switch (refusal) {
            case 'integration':
                void showInformationMessage(t('Integrations are not installed from links yet. Use the Integrations view in Brokspace.'));
                return;
            case 'untrusted':
                void showWarningMessage(
                    t(
                        'This folder is not trusted (Restricted Mode), so Brokspace does not install a shard into it. Trust the folder, then try again.',
                    ),
                );
                return;
            case 'no_folder':
                void showWarningMessage(t('Open a folder first: a shard is installed into a workspace, and nothing was installed.'));
                return;
            case 'no_brok': {
                const guide = t('Install Guide');
                void showWarningMessage(t('brok was not found yet. Install it, then try again.'), guide).then(
                    (choice) => choice === guide && vscode.commands.executeCommand('brokspace.installHelp'),
                );
                return;
            }
            case 'outdated':
            case 'no_consent_stdio':
                void showWarningMessage(
                    version
                        ? t(
                              'Installing a shard needs brok {0} or newer, and this is brok {1}. Run "brok upgrade" in a terminal, then try again. Nothing was installed.',
                              CONSENT_STDIO_BROK_VERSION,
                              version,
                          )
                        : t(
                              'Installing a shard needs brok {0} or newer. Run "brok upgrade" in a terminal, then try again. Nothing was installed.',
                              CONSENT_STDIO_BROK_VERSION,
                          ),
                );
                return;
            case 'not_initialized': {
                const setUp = t('Set Up Workspace');
                void showInformationMessage(t('Set up this folder with Brokspace first, then try again.'), setUp).then(
                    (choice) => choice === setUp && vscode.commands.executeCommand('brokspace.setup'),
                );
                return;
            }
            case 'brok_error':
                void showWarningMessage(t('brok does not work in this folder yet: {0}', detail ?? ''));
                return;
        }
    }
}
