// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import {
    containerCommand,
    hasSecondarySidebar,
    localCommand,
    NO_SECONDARY_SIDEBAR,
    openChatCommands,
    runFirst,
    viewId,
} from '../../src/core/layout';

interface View {
    id: string;
    when?: string;
    [key: string]: unknown;
}

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../package.json'), 'utf8'));
const { viewsContainers, views, viewsWelcome, menus, keybindings, commands } = manifest.contributes;
const rest = ({ id: _id, when: _when, ...other }: View) => other;
const condition = (when: string | undefined) => (when ?? '').split(' && ').slice(1).join(' && ');

describe('where the views are', () => {
    it('uses the Secondary Side Bar from VS Code 1.106', () => {
        for (const version of ['1.106.0', '1.149.0-insider', '2.0.0']) {
            assert.ok(hasSecondarySidebar(version), version);
        }
        for (const version of ['1.94.0', '1.105.1', '']) {
            assert.ok(!hasSecondarySidebar(version), version);
        }
    });

    it('contributes one container for each case, never both at once', () => {
        assert.deepEqual(
            viewsContainers.secondarySidebar.map((c: View) => [c.id, c.when]),
            [['brokspace', `!${NO_SECONDARY_SIDEBAR}`]],
        );
        assert.deepEqual(
            viewsContainers.activitybar.map((c: View) => [c.id, c.when]),
            [['brokspace-fallback', NO_SECONDARY_SIDEBAR]],
        );
        assert.equal(containerCommand(true), 'workbench.view.extension.brokspace');
        assert.equal(containerCommand(false), 'workbench.view.extension.brokspace-fallback');
    });

    it('gives older editors the same views, in the same order and with the same conditions', () => {
        const primary: View[] = views.brokspace;
        const fallback: View[] = views['brokspace-fallback'];
        assert.equal(primary[0]?.id, 'brokspace.chat');
        assert.deepEqual(
            fallback.map((v) => v.id),
            primary.map((v) => viewId(v.id, false)),
        );
        assert.deepEqual(fallback.map(rest), primary.map(rest));
        for (const [index, view] of primary.entries()) {
            assert.ok(view.when?.startsWith(`!${NO_SECONDARY_SIDEBAR}`), view.id);
            assert.ok(fallback[index]?.when?.startsWith(NO_SECONDARY_SIDEBAR), view.id);
            assert.equal(condition(fallback[index]?.when), condition(view.when), view.id);
        }
    });

    it('puts Integrations directly below Quick Skills, in both containers', () => {
        for (const [set, suffix] of [
            [views.brokspace as View[], ''],
            [views['brokspace-fallback'] as View[], '.fallback'],
        ] as const) {
            const ids = set.map((v) => v.id);
            assert.equal(ids[ids.indexOf(`brokspace.skills${suffix}`) + 1], `brokspace.integrations${suffix}`);
            assert.equal(set.find((v) => v.id === `brokspace.integrations${suffix}`)?.visibility, 'collapsed');
        }
        assert.equal(localCommand('brokspace.integrations.focus', false), 'brokspace.integrations.fallback.focus');
    });

    it('gives both sets their welcome texts and menus', () => {
        const welcome = (view: string) => viewsWelcome.filter((w: View) => w.view === view).map(({ view: _, ...w }: View) => w);
        for (const view of views.brokspace as View[]) {
            assert.deepEqual(welcome(viewId(view.id, false)), welcome(view.id), view.id);
        }
        for (const item of [...menus['view/title'], ...menus['view/item/context']]) {
            const pattern = /view =~ \/(.+?)\/(?= |$)/.exec(item.when)?.[1];
            assert.ok(pattern, item.when);
            const matched = (views.brokspace as View[]).filter((v) => new RegExp(pattern).test(v.id));
            assert.equal(matched.length, 1, item.when);
            assert.ok(new RegExp(pattern).test(viewId(matched[0]?.id ?? '', false)), item.when);
        }
    });

    it('never names a view of one set only in a keybinding or a menu', () => {
        const conditions = [...keybindings, ...Object.values(menus).flat()].map((item) => (item as View).when ?? '');
        for (const when of conditions) {
            assert.doesNotMatch(when, /(view|focusedView) == brokspace\./, when);
        }
        // The shortcut of the chat uses a key the chat view sets itself.
        const newChat = keybindings.find((k: { command: string }) => k.command === 'brokspace.newChat');
        assert.match(newChat.when, /^brokspace\.chatFocused \|\| /);
    });

    it('translates every view command the webviews send', () => {
        const folder = path.join(__dirname, '../../../webview');
        const sent = fs
            .readdirSync(folder)
            .filter((name) => name.endsWith('.tsx'))
            .flatMap(
                (name) =>
                    fs.readFileSync(path.join(folder, name), 'utf8').match(/brokspace\.\w+\.focus|workbench\.view\.extension\.[\w-]+/g) ??
                    [],
            );
        // The header revamp left this one; a new one must be added here so it is checked on purpose.
        assert.deepEqual([...new Set(sent)].sort(), ['workbench.view.extension.brokspace']);
        for (const command of sent) {
            assert.equal(localCommand(command, true), command);
            const older = localCommand(command, false);
            assert.match(older, /fallback/, command);
        }
        assert.equal(localCommand('brokspace.doctor', false), 'brokspace.doctor');
    });

    it('has a Brokspace button on every editor that opens the side bar', () => {
        const open = commands.find((c: { command: string }) => c.command === 'brokspace.open');
        for (const theme of ['light', 'dark']) {
            const icon = path.join(__dirname, '../../..', open.icon[theme]);
            // Editors draw these as images, where `currentColor` would be black on a dark theme.
            assert.doesNotMatch(fs.readFileSync(icon, 'utf8'), /currentColor/, icon);
        }
        assert.deepEqual(
            menus['editor/title'].map((item: { command: string; group: string }) => [item.command, item.group.split('@')[0]]),
            [['brokspace.open', 'navigation']],
        );
    });

    it('opens the chat, then its container, and says when neither exists', async () => {
        assert.deepEqual(openChatCommands(true), ['brokspace.chat.focus', 'workbench.view.extension.brokspace']);
        assert.deepEqual(openChatCommands(false), ['brokspace.chat.fallback.focus', 'workbench.view.extension.brokspace-fallback']);
        const tried: string[] = [];
        const editor = (known: string[]) => async (command: string) => {
            tried.push(command);
            if (!known.includes(command)) {
                throw new Error(`command '${command}' not found`);
            }
        };
        assert.equal(await runFirst(openChatCommands(true), editor(['brokspace.chat.focus'])), 'brokspace.chat.focus');
        assert.equal(
            await runFirst(openChatCommands(true), editor(['workbench.view.extension.brokspace'])),
            'workbench.view.extension.brokspace',
        );
        assert.equal(await runFirst(openChatCommands(true), editor([])), undefined);
        assert.equal(
            await runFirst(['a'], () => {
                throw new Error('thrown, not rejected');
            }),
            undefined,
        );
        assert.equal(tried.length, 5);
    });
});
