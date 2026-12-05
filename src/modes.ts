// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { message } from './core/brok';
import { type Collaboration, MODE_BROK_VERSION, type ModeCurrent, modeGate, modeSummary } from './core/modes';
import type { BrokspaceModel } from './model';

const t = vscode.l10n.t;

/** Whether each brok (path and version) has `brok mode`, so a development build is probed once. */
const support = new Map<string, Promise<boolean>>();

/** Whether the brok in use has collaboration modes. Never throws: anything uncertain counts as no. */
export function modesSupported(model: BrokspaceModel): Promise<boolean> {
    const ready = model.ready;
    const root = model.root;
    if (!ready || !root) {
        return Promise.resolve(false);
    }
    const version = ready.info.version;
    const gate = modeGate(version);
    if (gate !== 'probe') {
        return Promise.resolve(gate === 'yes');
    }
    const key = `${model.brok.executable}\n${version ?? ''}`;
    let known = support.get(key);
    if (!known) {
        known = model.brok.modeCurrent(root).then(
            () => true,
            () => false,
        );
        support.set(key, known);
    }
    return known;
}

/** The mode in effect, or `undefined` when brok has none or could not say. */
export async function currentMode(model: BrokspaceModel): Promise<ModeCurrent | undefined> {
    const root = model.root;
    if (!root || !(await modesSupported(model))) {
        return undefined;
    }
    return model.brok.modeCurrent(root).catch(() => undefined);
}

/** What to say when brok is too old for modes. */
export function upgradeHint(): string {
    return t('Collaboration modes need brok {0} or newer. Run "brok upgrade" in a terminal.', MODE_BROK_VERSION);
}

type Scope = 'workspace' | 'user';

/**
 * Picks and stores a collaboration mode: the mode (or none), a focus for a
 * specialist, and where it applies. `mode` and `scope` skip their questions.
 * Resolves with whether something changed; errors are shown, never thrown.
 */
export async function chooseMode(model: BrokspaceModel, preset: { mode?: string; scope?: Scope } = {}): Promise<boolean> {
    const root = model.root;
    if (!root || !model.ready) {
        void vscode.window.showInformationMessage(t('Set up Brokspace in this folder first: Brokspace: Set Up Workspace.'));
        return false;
    }
    if (!(await modesSupported(model))) {
        void vscode.window.showInformationMessage(upgradeHint());
        return false;
    }
    try {
        let mode = preset.mode;
        let focuses: string[] | undefined;
        if (mode === undefined) {
            const list = await model.brok.modeList(root);
            focuses = list.focuses;
            const none = '';
            const picked = await vscode.window.showQuickPick(
                [
                    ...list.modes.map((item) => ({
                        label: item.name,
                        description: item.current ? t('in effect') : undefined,
                        detail: modeSummary(item.name, t, item.summary),
                        value: item.name,
                    })),
                    { label: t('No mode'), description: undefined, detail: t('Requests carry no collaboration policy'), value: none },
                ],
                { placeHolder: t('How should the agent work with you?'), matchOnDetail: true },
            );
            if (!picked) {
                return false;
            }
            mode = picked.value;
        }
        let collaboration: Collaboration | undefined;
        if (mode) {
            collaboration = { mode };
            if (mode === 'specialist') {
                focuses ??= (await model.brok.modeList(root)).focuses;
                const any = '';
                const focus = await vscode.window.showQuickPick(
                    [
                        { label: t('Any domain'), detail: t('The agent infers it from each task and says which it took'), value: any },
                        ...focuses.map((name) => ({ label: name, detail: undefined, value: name })),
                    ],
                    { placeHolder: t('Which domain should the specialist focus on?') },
                );
                if (!focus) {
                    return false;
                }
                collaboration.focus = focus.value || undefined;
            }
        }
        let scope = preset.scope;
        if (!scope) {
            const picked = await vscode.window.showQuickPick(
                [
                    {
                        label: t('This workspace'),
                        detail: t('On this machine only: teammates keep their own'),
                        value: 'workspace' as const,
                    },
                    { label: t('Your default'), detail: t('Every workspace without a mode of its own'), value: 'user' as const },
                ],
                { placeHolder: collaboration ? t('Where should this mode apply?') : t('Where should the mode be removed?') },
            );
            if (!picked) {
                return false;
            }
            scope = picked.value;
        }
        await model.brok.setMode(root, collaboration, scope === 'user');
        return true;
    } catch (error) {
        void vscode.window.showErrorMessage(t('Could not change the collaboration mode: {0}', message(error)));
        return false;
    }
}
