// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { declaredInWorkspace, mcpStatus } from '../../src/core/mcp';

describe('how brok mcp reaches the editor', () => {
    const all = { declared: false, enabled: true, supported: true, ready: true };

    it('says offered only when nothing is in the way', () => {
        assert.equal(mcpStatus(all), 'offered');
        assert.equal(mcpStatus({ ...all, ready: false }), 'waiting');
        assert.equal(mcpStatus({ ...all, supported: false }), 'unsupported');
        assert.equal(mcpStatus({ ...all, enabled: false }), 'off');
        // The workspace file works whatever the extension does.
        assert.equal(mcpStatus({ declared: true, enabled: false, supported: false, ready: false }), 'workspace');
    });

    it('reads the declaration of the workspace', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brok-mcp-'));
        assert.equal(declaredInWorkspace(root), false);
        fs.mkdirSync(path.join(root, '.vscode'));
        fs.writeFileSync(path.join(root, '.vscode', 'mcp.json'), '{ "servers": { "brokspace": { "command": "brok" } } }');
        assert.equal(declaredInWorkspace(root), true);
        fs.rmSync(root, { recursive: true });
    });
});
