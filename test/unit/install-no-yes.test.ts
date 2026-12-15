// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

const root = path.join(__dirname, '../../..');
const sources = (dir: string): string[] =>
    fs
        .readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' })
        .filter((file) => /\.tsx?$/.test(file))
        .map((file) => path.join(dir, file));

describe('no shard install approves with --yes (#221)', () => {
    const files = [...sources('src'), ...sources('webview')].map((file) => ({
        file,
        text: fs.readFileSync(path.join(root, file), 'utf8'),
    }));

    it('has no argument list for `shard install` that holds --yes or -y', () => {
        const list = /\[[^\]]*'shard'\s*,\s*'install'[^\]]*\]/g;
        for (const { file, text } of files) {
            for (const match of text.matchAll(list)) {
                assert.doesNotMatch(
                    match[0],
                    /'--yes'|'-y'|--yes|--force|--allow-unverified|--allow-quarantined|--allow-build|--accept-permission-changes/,
                    `${file}: ${match[0]}`,
                );
            }
            assert.doesNotMatch(text, /shard install[^\n`]*(--yes|\s-y\b)/, file);
        }
    });

    it('only shows `--allow-quarantined` as text for a terminal, and never passes it (ADR 0042)', () => {
        const mentions = files
            .filter(({ text }) => text.includes('allow-quarantined'))
            .map(({ file }) => file.replaceAll(path.sep, '/'))
            .sort();
        // The forbidden list, and the command the notice shows (a string for the person to copy, never an argument).
        assert.deepEqual(mentions, ['src/core/install-consent.ts', 'src/core/install-protocol.ts']);
        const consent = files.find(({ file }) => file.replaceAll(path.sep, '/') === 'src/core/install-consent.ts')?.text ?? '';
        assert.doesNotMatch(consent, /'--allow-quarantined'|"--allow-quarantined"/);
    });

    it('starts a shard install in one place only: the consented flow', () => {
        const starters = files
            .filter(({ text }) => /'shard'\s*,\s*'install'/.test(text))
            .map(({ file }) => file.replaceAll(path.sep, '/'))
            .sort();
        // The argv of the flow, and the `--help` that tells whether this brok has --consent-stdio.
        assert.deepEqual(starters, ['src/core/install-protocol.ts', 'src/install.ts']);
        const spawns = files
            .filter(({ text }) => text.includes('startInstall('))
            .map(({ file }) => file.replaceAll(path.sep, '/'))
            .sort();
        assert.deepEqual(spawns, ['src/core/brok.ts', 'src/install-consent.ts']);
    });
});
