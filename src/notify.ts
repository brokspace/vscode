// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { noLinks } from './core/text';

/**
 * The notifications of VS Code read `[label](link)` in their text as a link, commands included
 * (`command:` runs any command with the arguments it names). The text of a notification often holds brok's
 * output, or words of a repository (a name in `brok.yml`, a file name), so every message goes through
 * [`noLinks`] on its way. Use these instead of `vscode.window.showInformationMessage` and its two siblings;
 * a test fails when the window is asked directly.
 */
type Show = (message: string, ...rest: unknown[]) => Thenable<unknown>;

export const showInformationMessage = ((message: string, ...rest: unknown[]) =>
    (vscode.window.showInformationMessage as Show)(noLinks(String(message)), ...rest)) as typeof vscode.window.showInformationMessage;

export const showWarningMessage = ((message: string, ...rest: unknown[]) =>
    (vscode.window.showWarningMessage as Show)(noLinks(String(message)), ...rest)) as typeof vscode.window.showWarningMessage;

export const showErrorMessage = ((message: string, ...rest: unknown[]) =>
    (vscode.window.showErrorMessage as Show)(noLinks(String(message)), ...rest)) as typeof vscode.window.showErrorMessage;
