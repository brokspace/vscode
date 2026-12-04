// How `brok mcp` reaches the AI of the editor, from what the extension knows.
// Whether the editor has started it is not known, so it is never claimed.
// No `vscode` imports here.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { McpStatus } from '../webview-protocol';

export function mcpStatus(facts: { declared: boolean; enabled: boolean; supported: boolean; ready: boolean }): McpStatus {
    if (facts.declared) {
        return 'workspace';
    }
    if (!facts.enabled) {
        return 'off';
    }
    if (!facts.supported) {
        return 'unsupported';
    }
    return facts.ready ? 'offered' : 'waiting';
}

export function declaredInWorkspace(root: string): boolean {
    try {
        return /"brokspace"\s*:/.test(fs.readFileSync(path.join(root, '.vscode', 'mcp.json'), 'utf8'));
    } catch {
        return false;
    }
}
