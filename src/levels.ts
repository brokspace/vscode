// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { message } from './core/brok';
import {
    type Collaboration,
    type Flavor,
    LEVEL_BROK_VERSION,
    type LevelCurrent,
    levelGate,
    levelLabel,
    levelSummary,
    levelTitle,
    type Support,
} from './core/levels';
import type { BrokspaceModel } from './model';

const t = vscode.l10n.t;

/** What each brok (path and version) supports, so a 0.21 or staging build is probed once. */
const support = new Map<string, Promise<Support>>();

/**
 * Whether the brok in use has levels, only the collaboration modes of brok
 * 0.21, or neither. Never throws: anything uncertain counts as neither.
 */
export function levelSupport(model: BrokspaceModel): Promise<Support> {
    const ready = model.ready;
    const root = model.root;
    if (!ready || !root) {
        return Promise.resolve('none');
    }
    const version = ready.info.version;
    const gate = levelGate(version);
    if (gate !== 'probe') {
        return Promise.resolve(gate);
    }
    const key = `${model.brok.executable}\n${version ?? ''}`;
    let known = support.get(key);
    if (!known) {
        known = model.brok.levelCurrent(root, 'levels').then(
            (): Support => 'levels',
            () =>
                model.brok.levelCurrent(root, 'modes').then(
                    (): Support => 'modes',
                    (): Support => 'none',
                ),
        );
        support.set(key, known);
    }
    return known;
}

/** The level in effect, or `undefined` when brok has none or could not say. */
export async function currentLevel(model: BrokspaceModel, flavor?: Support): Promise<LevelCurrent | undefined> {
    const root = model.root;
    const kind = flavor ?? (await levelSupport(model));
    if (!root || kind === 'none') {
        return undefined;
    }
    return model.brok.levelCurrent(root, kind).catch(() => undefined);
}

/** What to say when brok is too old for levels; with `modes`, brok 0.21 has the older collaboration modes. */
export function upgradeHint(kind: Support = 'none'): string {
    return kind === 'modes'
        ? t(
              'This brok has the older collaboration modes. Upgrade to brok {0} or newer for levels: run "brok upgrade" in a terminal.',
              LEVEL_BROK_VERSION,
          )
        : t('Levels need brok {0} or newer. Run "brok upgrade" in a terminal.', LEVEL_BROK_VERSION);
}

type Scope = 'workspace' | 'user';

/**
 * Picks and stores a level (or, with brok 0.21, a collaboration mode): the
 * level or the default, a focus, and where it applies. `level` and `scope`
 * skip their questions (`''` is the default). Resolves with whether something
 * changed; errors are shown, never thrown.
 */
export async function chooseLevel(model: BrokspaceModel, preset: { level?: string; scope?: Scope } = {}): Promise<boolean> {
    const root = model.root;
    if (!root || !model.ready) {
        void vscode.window.showInformationMessage(t('Set up this folder first, with the command "Brokspace: Set Up Workspace".'));
        return false;
    }
    const kind = await levelSupport(model);
    if (kind === 'none') {
        void vscode.window.showInformationMessage(upgradeHint());
        return false;
    }
    try {
        let level = preset.level;
        let focuses: string[] | undefined;
        if (level === undefined) {
            const list = await model.brok.levelList(root, kind);
            focuses = list.focuses;
            const current = list.levels.some((item) => item.current);
            const picked = await vscode.window.showQuickPick(
                [
                    {
                        label: t('Default'),
                        description: current ? undefined : t('in effect'),
                        detail: t('No level: the agent works as it normally would'),
                        value: '',
                    },
                    ...list.levels.map((item) => ({
                        label: kind === 'levels' ? levelTitle(item.name, t) : item.name,
                        description: item.current ? t('in effect') : undefined,
                        detail: levelSummary(item.name, t, item.summary),
                        value: item.name,
                    })),
                ],
                {
                    placeHolder:
                        kind === 'levels'
                            ? t('How much autonomy should the agent have?')
                            : t('How should the agent work with you? (older brok: upgrade for levels)'),
                    matchOnDetail: true,
                },
            );
            if (!picked) {
                return false;
            }
            level = picked.value;
        }
        let collaboration: Omit<Collaboration, 'flavor'> | undefined;
        if (level) {
            collaboration = { level };
            // Any level takes a focus; brok 0.21 gave one only to a specialist.
            const asksFocus = kind === 'levels' ? preset.level === undefined : level === 'specialist';
            if (asksFocus) {
                focuses ??= (await model.brok.levelList(root, kind)).focuses;
                const focus = await vscode.window.showQuickPick(
                    [
                        {
                            label: kind === 'levels' ? t('No focus') : t('Any domain'),
                            detail:
                                kind === 'levels'
                                    ? t('No domain gets a closer look')
                                    : t('The agent infers it from each task and says which it took'),
                            value: '',
                        },
                        ...focuses.map((name) => ({ label: name, detail: undefined, value: name })),
                    ],
                    {
                        placeHolder:
                            kind === 'levels' ? t('Focus on a domain? (optional)') : t('Which domain should the specialist focus on?'),
                    },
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
                    { label: t('Your default'), detail: t('Every workspace without a level of its own'), value: 'user' as const },
                ],
                { placeHolder: collaboration ? t('Where should this level apply?') : t('Where should the level be removed?') },
            );
            if (!picked) {
                return false;
            }
            scope = picked.value;
        }
        await model.brok.setLevel(root, kind, collaboration, scope === 'user');
        if (!collaboration && scope === 'workspace') {
            await offerToClearUserLevel(model, root, kind);
        }
        return true;
    } catch (error) {
        void vscode.window.showErrorMessage(t('Could not change the level: {0}', message(error)));
        return false;
    }
}

/**
 * With the workspace's level removed, your default still applies: brok has no
 * "no level here". Says so, and offers to remove the default.
 */
async function offerToClearUserLevel(model: BrokspaceModel, root: string, kind: Flavor): Promise<void> {
    const current = await model.brok.levelCurrent(root, kind);
    if (!current.level || current.source !== 'user') {
        return;
    }
    const remove = t('Remove my default level');
    void vscode.window
        .showInformationMessage(
            t(
                'Your default level, {0}, applies in this workspace. For Default, remove it: that changes every workspace without a level of its own.',
                levelLabel(current, kind, t) ?? current.level,
            ),
            remove,
        )
        .then(async (picked) => {
            if (picked !== remove) {
                return;
            }
            try {
                await model.brok.setLevel(root, kind, undefined, true);
                await model.refresh();
            } catch (error) {
                void vscode.window.showErrorMessage(t('Could not change the level: {0}', message(error)));
            }
        });
}
