// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

const root = path.join(__dirname, '../../..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

describe('bundled schemas (brokspace/vscode#152)', () => {
    it('maps shard.json to the bundled shard manifest schema', () => {
        const entry = manifest.contributes.jsonValidation.find((item: { fileMatch: string }) => item.fileMatch === 'shard.json');
        assert.ok(entry, 'no jsonValidation entry for shard.json');
        const schema = JSON.parse(fs.readFileSync(path.join(root, entry.url), 'utf8'));
        assert.equal(schema.$id, 'https://raw.githubusercontent.com/brokspace/brok-sdk/main/shard.schema.json');
        assert.deepEqual(schema.required, ['name', 'version']);
        assert.ok(new RegExp(schema.properties.name.pattern).test('my-shard'));
        assert.ok(!new RegExp(schema.properties.name.pattern).test('Bad Name'));
    });

    it('maps brok.yml to the bundled brok configuration schema', () => {
        const entry = manifest.contributes.yamlValidation.find((item: { fileMatch: string }) => item.fileMatch === 'brok.yml');
        assert.ok(entry, 'no yamlValidation entry for brok.yml');
        const schema = JSON.parse(fs.readFileSync(path.join(root, entry.url), 'utf8'));
        assert.equal(schema.$id, 'https://raw.githubusercontent.com/brokspace/brok/staging/docs/brok.schema.json');
        assert.equal(schema.title, 'BrokConfig');
        assert.ok(schema.$defs.LlmProvider.properties.kind);
        assert.ok(schema.properties.skills);
    });

    it('packages every schema it points to', () => {
        const ignore = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8').split('\n');
        assert.ok(ignore.includes('!schemas/**'), '.vscodeignore leaves schemas/ out of the .vsix');
    });
});
