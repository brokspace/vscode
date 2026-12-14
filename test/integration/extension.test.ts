// Brokspace for VS Code. SPDX-License-Identifier: MIT
//
// The extension in a real VS Code (`npm run test:integration`, .vscode-test.mjs):
// it activates, registers its commands, and with a brok 0.4+ (BROK_TEST_PATH)
// sets up the test workspace and shows it as ready.

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

const ID = 'brokspace.brokspace';

async function until<T>(check: () => T | undefined | Promise<T | undefined>, ms = 60_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = await check();
        if (value) {
            return value;
        }
        if (Date.now() > end) {
            throw new Error('timed out');
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
}

suite('Brokspace for VS Code', () => {
    test('activates and registers its commands', async () => {
        const extension = vscode.extensions.getExtension(ID);
        assert.ok(extension, 'installed');
        await extension.activate();
        const commands = await vscode.commands.getCommands(true);
        for (const id of [
            'brokspace.search',
            'brokspace.openChat',
            'brokspace.settings',
            'brokspace.remember',
            'brokspace.addLink',
            'brokspace.reportBug',
            'brokspace.showDiagnostics',
            'brokspace.commitMessage',
            'brokspace.nextStep',
            'brokspace.whatsNew',
            'brokspace.checkForUpdate',
            'brokspace.cancelTask',
            'brokspace.openAgents',
            'brokspace.newAgent',
            'brokspace.pauseRun',
            'brokspace.resumeRun',
            'brokspace.stopRun',
            'brokspace.installFromHub',
        ]) {
            assert.ok(commands.includes(id), `${id} is registered`);
        }
    });

    test('opens Diagnostics in the side bar and the Assistant in an editor tab', async () => {
        // Settings and Diagnostics open in the side bar (#159), not in an editor tab.
        await vscode.commands.executeCommand('brokspace.settings', 'diagnostics');
        await vscode.commands.executeCommand('brokspace.openChatInEditor');
        const labels = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => tab.label));
        // Tabs show up once the editor has laid the panels out.
        await until(() => (labels().some((label) => /Brokspace/.test(label)) ? true : undefined), 15_000).catch(() => undefined);
        assert.deepEqual(
            labels()
                .filter((label) => /Brokspace/.test(label))
                .sort(),
            ['Brokspace Assistant'],
            labels().join(', '),
        );
    });

    test('opens the chat in the sidebar without failing', async () => {
        // The chat is the first view of the Brokspace container; focusing it must resolve its webview.
        await vscode.commands.executeCommand('brokspace.openChat');
        // The VS Code under test has a Secondary Side Bar (1.106 or newer).
        await vscode.commands.executeCommand('brokspace.chat.focus');
    });

    test('sets up a workspace with brok', async function (this: Mocha.Context) {
        const brok = process.env.BROK_TEST_PATH;
        if (!brok) {
            this.skip();
        }
        const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        assert.ok(root, 'the test workspace is open');
        await vscode.workspace.getConfiguration('brokspace').update('brokPath', brok, vscode.ConfigurationTarget.Global);
        if (!fs.existsSync(path.join(root, '.brokspace', 'brok.yml'))) {
            const { execFileSync } = await import('node:child_process');
            execFileSync(brok, ['init', '--yes', '--skip-model', '--no-agent', '--no-llm', '--no-integrations', '--no-index'], {
                cwd: root,
            });
            execFileSync(brok, ['config', 'set', 'embeddings.enabled', 'false'], { cwd: root });
            execFileSync(brok, ['index'], { cwd: root });
        }
        const api = vscode.extensions.getExtension<{ state(): string }>(ID)?.exports;
        assert.ok(api, 'the extension exposes its state to tests');
        await until(async () => {
            await vscode.commands.executeCommand('brokspace.refresh');
            return api.state() === 'ready' ? true : undefined;
        });
        assert.equal(api.state(), 'ready');
    });

    test('a malformed install link changes nothing', async () => {
        const extension = vscode.extensions.getExtension<{ handleInstallLink(uri: vscode.Uri): Promise<string> }>(ID);
        assert.ok(extension);
        const api = await extension.activate();
        const digest = `sha256:${'0123456789abcdef'.repeat(4)}`;
        const link = (query: string, path = '/install') => vscode.Uri.parse(`vscode://brokspace.brokspace${path}?${query}`);
        for (const uri of [
            link(`v=1&package=acme%2Fx&version=latest&digest=${digest}`),
            link(`v=1&package=acme%2Fx&version=1.0.0&digest=${digest}&yes=1`),
            link(`v=1&package=acme%252Fx&version=1.0.0&digest=${digest}`),
            link('v=2&anything=1'),
            link(`v=1&package=acme%2Fx&version=1.0.0&digest=${digest}`, '/other'),
            link(''),
        ]) {
            assert.equal(await api.handleInstallLink(uri), 'invalid', uri.toString());
        }
        const before = fs.existsSync(path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '', '.brokspace', 'shards'));
        assert.equal(before, false, 'no shard folder appeared');
    });
});
