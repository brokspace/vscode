// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

// The Chat view is the Assistant, with three header shortcuts in place of the Tools menu (#158).
const root = path.resolve(__dirname, '..', '..', '..');
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');
const json = (file: string) => JSON.parse(read(file));

describe('Assistant', () => {
    const manifest = json('package.json');
    const views = [...manifest.contributes.views.brokspace, ...manifest.contributes.views['brokspace-fallback']];

    it('is the name of the view in both languages', () => {
        assert.equal(json('package.nls.json')['view.chat'], 'Assistant');
        assert.equal(json('package.nls.pt-br.json')['view.chat'], 'Assistente');
    });

    it('has its own theme-aware icon in both side bars', () => {
        for (const id of ['brokspace.chat', 'brokspace.chat.fallback']) {
            assert.equal(views.find((view: { id: string }) => view.id === id)?.icon, 'media/assistant.svg', id);
        }
        const svg = read('media/assistant.svg');
        assert.match(svg, /currentColor/);
        assert.doesNotMatch(svg, /#[0-9a-f]{3,6}\b/i, 'a fixed colour would not follow the theme');
    });

    const chat = read('webview/chat.tsx');
    const head = chat.slice(chat.indexOf('<header className="bk-chat-head">'), chat.indexOf('</header>'));

    it('has Getting started, Session history and New session in the header, in that order', () => {
        const labels = [...head.matchAll(/aria-label=\{t\('([^']+)'\)\}/g)].map((match) => match[1]);
        assert.deepEqual(labels, ['Assistant actions', 'Getting started', 'Session history', 'New session']);
        const icons = [...head.matchAll(/codicon\('([^']+)'\)/g)].map((match) => match[1]);
        assert.deepEqual(icons, ['rocket', 'history', 'comment-add']);
        for (const label of ['Getting started', 'Session history', 'New session']) {
            assert.ok(head.includes(`title={t('${label}')}`), `${label} has a tooltip`);
        }
    });

    it('has no Tools menu or standalone plus any more', () => {
        assert.doesNotMatch(head, /PopMenu|bk-tools|codicon\('add'\)/);
        assert.doesNotMatch(read('webview/style.css'), /bk-tools/);
    });

    it('keeps what the Tools menu held reachable from the command palette', () => {
        const commands = new Set(manifest.contributes.commands.map((command: { command: string }) => command.command));
        for (const id of [
            'brokspace.search',
            'brokspace.doctor',
            'brokspace.getStarted',
            'brokspace.settings',
            'brokspace.openChatInEditor',
            'brokspace.showHistory',
            'brokspace.newChat',
        ]) {
            assert.ok(commands.has(id), id);
        }
        for (const id of ['brokspace.skills', 'brokspace.shards', 'brokspace.overview']) {
            assert.ok(
                views.some((view: { id: string }) => view.id === id),
                `${id} has a view to focus`,
            );
        }
    });
});
