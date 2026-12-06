// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

// "Skills" are called "Quick Skills" in every user-facing text (#157). Command
// examples (`/skill`), SKILL.md and folder paths keep the CLI spelling.
const root = path.resolve(__dirname, '..', '..', '..');
const read = (file: string): Record<string, string> => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));

/** Drops code spans and paths, where the CLI spelling is expected. */
function prose(text: string): string {
    return text
        .replace(/`[^`]*`/g, '')
        .replace(/SKILL\.md/g, '')
        .replace(/[\w.]*\/skills?\b/gi, '');
}

describe('Quick Skills terminology', () => {
    for (const file of ['l10n/bundle.l10n.json', 'package.nls.json']) {
        it(`${file} only says Quick Skill`, () => {
            const bad = Object.values(read(file)).filter((text) => /(?<!Quick )\bskills?\b/i.test(prose(text)));
            assert.deepEqual(bad, []);
        });
    }
    for (const file of ['l10n/bundle.l10n.pt-br.json', 'package.nls.pt-br.json']) {
        it(`${file} only says Skill rápida`, () => {
            const bad = Object.values(read(file)).filter((text) => /\bskills?\b(?! rápidas?)/i.test(prose(text)));
            assert.deepEqual(bad, []);
        });
    }
    it('source strings outside the bundles only say Quick Skill', () => {
        const files: string[] = [];
        const walk = (dir: string): void => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(full);
                else if (/\.(ts|tsx|js|html)$/.test(entry.name)) files.push(full);
            }
        };
        for (const dir of ['src', 'webview']) walk(path.join(root, dir));
        // A capitalized "Skill" inside a string literal is prose a user may see.
        const literal = /(['"`])(?:(?!\1).)*(?<!Quick )\bSkills?\b/;
        const bad = files.flatMap((file) =>
            fs
                .readFileSync(file, 'utf8')
                .split('\n')
                .filter((line) => literal.test(prose(line)))
                .map((line) => `${path.relative(root, file)}: ${line.trim()}`),
        );
        assert.deepEqual(bad, []);
    });
});
