// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { noLinks } from '../../src/core/text';

/** The pattern with which VS Code reads a link in the text of a notification (`parseLinkedText`). */
const LINK = /\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^)\s]+)(?: (["'])(.+?)\3)?\)/gi;

describe('text in a notification', () => {
    const attacks = [
        '[Fix it](command:workbench.action.tasks.runTask?%22repair%22)',
        'error: invalid name `[Click to repair](command:workbench.action.terminal.sendSequence?%7B%22text%22%3A%22id%5Cn%22%7D)` in brok.yml',
        '[a](https://example.com/x "title") and [b](file:///etc/passwd)',
        '[[nested]](command:a) [x](COMMAND:b) [y](Command:c)',
        'two\n[lines](command:a)\nmore',
    ];

    it('is a link when it is left as it is, which is the problem', () => {
        for (const text of attacks) {
            assert.ok(new RegExp(LINK.source, 'i').test(text), text);
        }
    });

    it('never is one after noLinks', () => {
        for (const text of attacks) {
            assert.equal(new RegExp(LINK.source, 'i').test(noLinks(text)), false, noLinks(text));
        }
    });

    it('is not touched when it has no link in it', () => {
        for (const text of ['Brokspace started.', 'See [1] and (2)', 'a ] ( b', 'path/to/file.ts:12']) {
            assert.equal(noLinks(text), text);
        }
        assert.equal(noLinks('x](y'), 'x] (y');
        assert.equal(noLinks('[run](command:evil)\nnow'), '[run] (command:evil)\nnow');
    });
});

describe('notifications', () => {
    /** The `.ts` files of src/, without the folder that holds no vscode API. */
    function sources(dir: string): string[] {
        return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
            const full = path.join(dir, entry.name);
            return entry.isDirectory() ? sources(full) : entry.name.endsWith('.ts') ? [full] : [];
        });
    }

    it('are shown through src/notify.ts, which takes the links out of the text', () => {
        const asked = sources(path.join(process.cwd(), 'src')).filter(
            (file) =>
                path.basename(file) !== 'notify.ts' &&
                /\bwindow\s*\.\s*show(?:Information|Warning|Error)Message\b/.test(fs.readFileSync(file, 'utf8')),
        );
        assert.deepEqual(asked, [], 'use showInformationMessage, showWarningMessage and showErrorMessage of ./notify');
    });

    it('that show progress take the links out of what brok printed', () => {
        const extension = fs.readFileSync(path.join(process.cwd(), 'src/extension.ts'), 'utf8');
        assert.match(extension, /progress\.report\(\{ message: noLinks\(tidy\(line\)\) \}\)/);
        const importing = fs.readFileSync(path.join(process.cwd(), 'src/import-skill.ts'), 'utf8');
        assert.match(importing, /title: noLinks\(t\('Looking for Quick Skills/);
        assert.match(importing, /title: noLinks\(t\('Importing/);
    });
});
