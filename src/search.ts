// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { resolveHitPath } from './core/paths';
import type { SearchHit } from './core/protocol';

/** Opens a hit's file with its lines selected. */
export async function openHit(root: string, hit: Pick<SearchHit, 'path' | 'start_line' | 'end_line'>, side = false): Promise<void> {
    const uri = vscode.Uri.file(resolveHitPath(root, hit.path));
    const start = Math.max(0, hit.start_line - 1);
    const end = Math.max(start, hit.end_line - 1);
    await vscode.window.showTextDocument(uri, {
        selection: new vscode.Range(start, 0, end, 0),
        viewColumn: side ? vscode.ViewColumn.Beside : undefined,
        preview: !side,
    });
}

/** What the active editor has selected, when it is one short line: a search the person already typed in the code. */
export function selectedQuery(): string | undefined {
    const editor = vscode.window.activeTextEditor;
    const text = editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection).trim() : '';
    return text && !text.includes('\n') && text.length <= 120 ? text : undefined;
}
