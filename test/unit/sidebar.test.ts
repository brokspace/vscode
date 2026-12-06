// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { localCommand } from '../../src/core/layout';
import { isDiagnostics, loadsDiagnostics, scopeAccepts } from '../../src/webview-protocol';

// The side bar without Overview and Memory, Diagnostics with the bug report (#159).
const root = path.resolve(__dirname, '..', '..', '..');
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');
const json = (file: string) => JSON.parse(read(file));

describe('which page shows a section', () => {
    it('sends the bug report and Diagnostics to the Diagnostics tab', () => {
        assert.ok(isDiagnostics('diagnostics'));
        assert.ok(isDiagnostics('report'));
        assert.ok(isDiagnostics('links', { bug: { title: 'x' } }));
        for (const section of ['overview', 'model', 'search', 'memory', 'links', 'agents'] as const) {
            assert.ok(!isDiagnostics(section), section);
        }
    });
});

describe('the two settings pages of the side bar', () => {
    it('keeps the bug report and Diagnostics out of the Settings tab', () => {
        assert.ok(!scopeAccepts('settings', 'diagnostics'));
        assert.ok(!scopeAccepts('settings', 'report'));
        assert.ok(!scopeAccepts('settings', 'links', { bug: { title: 'hangs' } }));
        assert.ok(scopeAccepts('settings', 'links', { addLink: true }));
    });

    it('lets the Diagnostics tab take only its own sections, and the editor tab all', () => {
        assert.ok(scopeAccepts('diagnostics', 'report'));
        assert.ok(scopeAccepts('diagnostics', 'overview', { bug: { title: 'hangs' } }));
        assert.ok(!scopeAccepts('diagnostics', 'memory'));
        for (const section of ['overview', 'memory', 'diagnostics', 'report'] as const) {
            assert.ok(scopeAccepts('all', section), section);
        }
    });

    it('runs brok stats and doctor only once the Diagnostics tab is open', () => {
        assert.equal(loadsDiagnostics(false), false);
        assert.equal(loadsDiagnostics(true), true);
        assert.equal(loadsDiagnostics(undefined), true, 'the editor tab has no hidden state');
    });
});

describe('side bar restructure', () => {
    const manifest = json('package.json');
    const { views, viewsWelcome, menus, commands, keybindings } = manifest.contributes;
    const ids = [...views.brokspace, ...views['brokspace-fallback']].map((view: { id: string }) => view.id);

    it('drops the Overview and Memory views in both containers', () => {
        for (const id of ['brokspace.overview', 'brokspace.memory']) {
            assert.ok(!ids.includes(id), id);
            assert.ok(!ids.includes(`${id}.fallback`), `${id}.fallback`);
        }
        const text = JSON.stringify({ viewsWelcome, menus });
        assert.doesNotMatch(text, /brokspace\\*\.(overview|memory)\b/);
        assert.doesNotMatch(read('package.nls.json'), /"(view\.overview|view\.memory|welcome\.memory)"/);
    });

    it('keeps the setup and error messages, now on Linked Workspaces', () => {
        for (const key of ['noFolder', 'noBrok', 'outdated', 'setup', 'error']) {
            const shown = viewsWelcome.filter((w: { contents: string }) => w.contents === `%welcome.${key}%`);
            assert.deepEqual(shown.map((w: { view: string }) => w.view).sort(), ['brokspace.links', 'brokspace.links.fallback'], key);
        }
    });

    it('keeps every command and keybinding working', () => {
        const declared = new Set(commands.map((c: { command: string }) => c.command));
        for (const id of [
            'brokspace.remember',
            'brokspace.forgetMemory',
            'brokspace.addLink',
            'brokspace.showDiagnostics',
            'brokspace.reportBug',
        ]) {
            assert.ok(declared.has(id), id);
        }
        const registered = read('src/extension.ts');
        for (const { command } of keybindings as { command: string }[]) {
            assert.ok(declared.has(command) || !command.startsWith('brokspace.'), command);
            if (command.startsWith('brokspace.')) {
                assert.ok(registered.includes(`'${command}'`), `${command} is registered`);
            }
        }
    });

    it('no longer maps focus commands to removed views', () => {
        assert.equal(localCommand('brokspace.links.focus', false), 'brokspace.links.fallback.focus');
        assert.equal(localCommand('brokspace.memory.focus', false), 'brokspace.memory.focus');
    });

    it('opens the Link a Workspace form from the button and the icon', () => {
        assert.match(read('package.nls.json'), /\[Link a Workspace\]\(command:brokspace\.addLink\)/);
        assert.ok(
            menus['view/title'].some((m: { command: string; when: string }) => m.command === 'brokspace.addLink' && /links/.test(m.when)),
        );
        assert.match(
            read('src/extension.ts'),
            /'brokspace\.addLink', \(\) => requireReady\(\) && openSettings\('links', \{ addLink: true \}\)/,
        );
        assert.match(read('webview/settings.tsx'), /options\.addLink[\s\S]*?reveal\('bk-link-form'/);
    });

    it('puts Diagnostics in its own tab with the bug report inside it', () => {
        const settings = read('webview/settings.tsx');
        const nav = /const SECTIONS[\s\S]*?\];/.exec(settings)?.[0] ?? '';
        assert.doesNotMatch(nav, /'report'|'diagnostics'/, 'neither is a settings tab');
        assert.match(settings, /const DIAGNOSTICS[^=]*= \{ id: 'diagnostics'/);
        assert.match(settings, /case 'report':\s+return this\.renderDiagnostics\(\);/);
        const workspace = read('webview/workspace.tsx');
        assert.match(workspace, /id: 'diagnostics', label: t\('Diagnostics'\)/, 'a side bar tab next to Settings');
        assert.match(workspace, /scope="settings"/);
        assert.match(workspace, /scope="diagnostics"/);
        assert.match(/protected renderDiagnostics\(\)[\s\S]*?\n {4}\}/.exec(settings)?.[0] ?? '', /this\.renderReport\(\)/);
    });
});
