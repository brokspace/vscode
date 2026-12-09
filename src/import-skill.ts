// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * Brokspace: Import Skill. The user picks a folder, a `.zip`, a `SKILL.md` or
 * a git URL; `brok skill import` validates the skills in it and copies the
 * chosen ones into the workspace's `.brokspace/skills/`. A zip or a lone
 * `SKILL.md` is first unpacked into a temporary folder (src/core/skills.ts).
 * Imported files are data: nothing in them is run.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { message } from './core/brok';
import {
    type ImportCandidate,
    type ImportScan,
    importArgs,
    importedFolders,
    importFailure,
    readZip,
    sourceKind,
    stageSkillFile,
    writeFiles,
} from './core/skills';
import { noLinks } from './core/text';
import type { BrokspaceModel } from './model';
import { showErrorMessage, showInformationMessage, showWarningMessage } from './notify';

const t = vscode.l10n.t;

type Kind = 'folder' | 'zip' | 'file' | 'git';

/** Asks where the skill is. `undefined` when the user cancels. */
async function pickSource(): Promise<string | undefined> {
    const choices: (vscode.QuickPickItem & { from: Kind })[] = [
        {
            from: 'folder',
            label: `$(folder) ${t('Folder…')}`,
            detail: t('A Quick Skill folder with a SKILL.md, or a folder of Quick Skills'),
        },
        { from: 'zip', label: `$(file-zip) ${t('Zip archive…')}`, detail: t('A .zip that contains one or more Quick Skill folders') },
        { from: 'file', label: `$(markdown) ${t('SKILL.md file…')}`, detail: t('A single SKILL.md, without reference files') },
        { from: 'git', label: `$(repo) ${t('Git repository…')}`, detail: t('An https://, ssh:// or git@ URL, cloned by brok') },
    ];
    const choice = await vscode.window.showQuickPick(choices, {
        title: t('Import a Quick Skill'),
        placeHolder: t('Where is the Quick Skill?'),
    });
    if (!choice) {
        return undefined;
    }
    if (choice.from === 'git') {
        return (
            await vscode.window.showInputBox({
                title: t('Import a Quick Skill'),
                prompt: t('The URL of a git repository with Quick Skills'),
                placeHolder: 'https://github.com/someone/skills',
                validateInput: (value) =>
                    !value.trim() || sourceKind(value.trim()) === 'git' ? undefined : t('Use an https://, ssh:// or git@ URL.'),
            })
        )?.trim();
    }
    const picked = await vscode.window.showOpenDialog({
        title: t('Import a Quick Skill'),
        openLabel: t('Import'),
        canSelectFiles: choice.from !== 'folder',
        canSelectFolders: choice.from === 'folder',
        canSelectMany: false,
        filters: choice.from === 'zip' ? { [t('Zip archives')]: ['zip'] } : choice.from === 'file' ? { 'SKILL.md': ['md'] } : undefined,
    });
    return picked?.[0]?.fsPath;
}

/** A folder brok can read for `source`: the source itself, or a temporary copy of a zip or a `SKILL.md`. */
function prepare(source: string, temp: () => string): string {
    switch (sourceKind(source)) {
        case 'zip': {
            const folder = temp();
            writeFiles(folder, readZip(fs.readFileSync(source)));
            return folder;
        }
        case 'file': {
            const folder = temp();
            stageSkillFile(source, folder);
            return folder;
        }
        default:
            return source;
    }
}

/** What the user is shown for a skill found in the source. */
function describe(candidate: ImportCandidate, overrides: Map<string, string>): string {
    const notes = [t('{0} files, {1} KB', candidate.files, Math.max(1, Math.round(candidate.bytes / 1024)))];
    if (candidate.location !== '.') {
        notes.push(candidate.location);
    }
    if (candidate.exists) {
        notes.push(t('replaces the workspace Quick Skill of that name'));
    } else if (overrides.has(candidate.name)) {
        notes.push(t('overrides the {0} Quick Skill of that name', overrides.get(candidate.name) ?? ''));
    }
    return notes.join(' · ');
}

export async function importSkill(model: BrokspaceModel, arg?: unknown): Promise<void> {
    const root = model.root;
    if (!root) {
        void showWarningMessage(t('Open a folder first.'));
        return;
    }
    const source = arg instanceof vscode.Uri ? arg.fsPath : typeof arg === 'string' ? arg : await pickSource();
    if (!source) {
        return;
    }
    const temps: string[] = [];
    const temp = () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'brokspace-skill-'));
        temps.push(folder);
        return folder;
    };
    try {
        let scan: ImportScan;
        let folder: string;
        try {
            folder = prepare(source, temp);
            scan = await vscode.window.withProgress(
                {
                    location: vscode.ProgressLocation.Notification,
                    title: noLinks(t('Looking for Quick Skills in {0}…', path.basename(source))),
                },
                () => model.brok.skillImportScan(root, folder),
            );
        } catch (error) {
            const text = message(error);
            void showErrorMessage(
                /unrecognized subcommand|unexpected argument/.test(text)
                    ? t('Importing Quick Skills needs brok 0.20 or newer. Run "brok upgrade" in a terminal.')
                    : t('Cannot import from {0}: {1}', path.basename(source), text),
            );
            return;
        }
        if (!scan.skills.length) {
            const why = scan.rejected.map((r) => `${r.location}: ${r.reason}`).join('; ');
            void showErrorMessage(
                why
                    ? t('No Quick Skill can be imported from {0}: {1}', path.basename(source), why)
                    : t('No Quick Skill found in {0}.', path.basename(source)),
            );
            return;
        }

        // A built-in or shard skill of the same name keeps working until a workspace one hides it.
        const known = await model.brok.skills(root).catch(() => []);
        const overrides = new Map(known.filter((s) => s.source !== 'workspace').map((s) => [s.name, s.source]));
        let chosen = scan.skills;
        if (scan.skills.length > 1) {
            const picks = await vscode.window.showQuickPick(
                scan.skills.map((candidate) => ({
                    label: candidate.name,
                    description: describe(candidate, overrides),
                    detail: candidate.description,
                    picked: !candidate.exists,
                    candidate,
                })),
                { title: t('Import a Quick Skill'), placeHolder: t('Which Quick Skills should be imported?'), canPickMany: true },
            );
            chosen = picks?.map((pick) => pick.candidate) ?? [];
        }
        if (!chosen.length) {
            return;
        }

        const names = chosen.map((c) => c.name);
        const replacing = chosen.filter((c) => c.exists).map((c) => c.name);
        const overriding = chosen.filter((c) => !c.exists && overrides.has(c.name)).map((c) => c.name);
        const details = [
            ...chosen.map((c) => `${c.name}: ${c.description}`),
            '',
            t('Quick Skills are instructions for your coding agent. Read them before you rely on them: nothing in them is run on import.'),
        ];
        if (replacing.length) {
            details.push(t('Replaces the workspace Quick Skills {0}: their files are deleted.', replacing.join(', ')));
        }
        if (overriding.length) {
            details.push(t('Overrides the built-in or shard Quick Skills {0} in this workspace.', overriding.join(', ')));
        }
        const action = replacing.length ? t('Replace and Import') : t('Import');
        const answer = await showWarningMessage(
            t('Import {0} into this workspace?', names.join(', ')),
            { modal: true, detail: details.join('\n') },
            action,
        );
        if (answer !== action) {
            return;
        }

        const result = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: noLinks(t('Importing {0}…', names.join(', '))) },
            () => model.brok.run(root, importArgs(folder, names, replacing.length > 0)),
        );
        await model.refresh();
        const folders = importedFolders(result.stdout);
        const failed = names.filter((name) => !folders.has(name));
        if (result.code !== 0 || failed.length) {
            const why = failed.map((name) => `${name}: ${importFailure(result.stderr, name) ?? t('not imported')}`).join('; ');
            void showErrorMessage(t('Import failed. {0}', why || result.stderr.trim()));
        }
        const done = names.filter((name) => folders.has(name));
        if (!done.length) {
            return;
        }
        const reveal = t('Reveal');
        if ((await showInformationMessage(t('Imported {0} into this workspace.', done.join(', ')), reveal)) === reveal) {
            const skill = vscode.Uri.file(path.join(folders.get(done[0] ?? '') ?? '', 'SKILL.md'));
            await vscode.commands.executeCommand('revealInExplorer', skill);
            await vscode.window.showTextDocument(skill, { preview: true });
        }
    } finally {
        for (const folder of temps) {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    }
}
