// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { configProblems, cursorAt, modelOf, providersIn, schemaValues, suggestions, yamlScalar } from '../../src/core/brok-yml';

const root = path.join(__dirname, '../../..');
const schema = JSON.parse(fs.readFileSync(path.join(root, 'schemas/brok.schema.json'), 'utf8'));

/** The cursor at `|` in `text`, and the text without it. */
function at(marked: string) {
    const offset = marked.indexOf('|');
    const text = marked.slice(0, offset) + marked.slice(offset + 1);
    const before = marked.slice(0, offset).split('\n');
    const cursor = cursorAt(text.split('\n'), before.length - 1, (before.at(-1) as string).length);
    return { cursor, text };
}

const CONFIG = `version: 1
llm:
  default: ollama
  providers:
    ollama:
      base_url: http://localhost:11434/v1
      model: qwen2.5-coder:7b
    lmstudio: { base_url: "http://127.0.0.1:1234/v1", model: m }
    hosted:
      base_url: https://api.example.com/v1 # not here
      model: big
    claude:
      kind: cli
      command: claude
      model: ""
`;

const values = (marked: string, shards: string[] = []) => {
    const { cursor, text } = at(marked);
    assert.ok(cursor, `no cursor in ${marked}`);
    return suggestions(cursor, text, shards).map((suggestion) => suggestion.value);
};

describe('brok.yml cursor (brokspace/vscode#152)', () => {
    it('finds the keys above a value, a key and a list item', () => {
        const { cursor } = at('llm:\n  providers:\n    ollama:\n      base_url: x\n      model: qw|en\nshards: {}\n');
        assert.deepEqual(cursor, { path: ['llm', 'providers', 'ollama', 'model'], at: 'value', start: 13, end: 17, taken: [] });
        assert.equal(modelOf(cursor as NonNullable<typeof cursor>), 'ollama');
        assert.deepEqual(at('llm:\n  # a comment\n\n  roles:\n    planner: a\n    |').cursor?.path, ['llm', 'roles']);
        assert.deepEqual(at('llm:\n  roles:\n    planner: a\n    re|\n').cursor?.taken, ['planner']);
        const item = at('llm:\n  fallback:\n    - ollama\n    - |\n    - lmstudio\n  default: x\n').cursor;
        assert.deepEqual(item?.path, ['llm', 'fallback']);
        assert.deepEqual(item?.taken.sort(), ['lmstudio', 'ollama']);
        assert.deepEqual(at('llm:\n  fallback:\n  - |\n').cursor?.path, ['llm', 'fallback']);
        assert.deepEqual(at('workspace:\n  relationships:\n    - from: a\n      kind: |\n').cursor?.path, [
            'workspace',
            'relationships',
            'kind',
        ]);
    });

    it('reads one-line lists and maps', () => {
        const list = at('llm:\n  fallback: [ollama, |, lmstudio]\n').cursor;
        assert.deepEqual(list?.path, ['llm', 'fallback']);
        assert.deepEqual(list?.taken.sort(), ['lmstudio', 'ollama']);
        assert.deepEqual(at('llm:\n  providers:\n    a: { kind: cli, command: |}\n').cursor?.path, ['llm', 'providers', 'a', 'command']);
    });

    it('offers nothing in a comment, in block text, after a value or right at the colon', () => {
        assert.equal(at('llm:\n  default: ollama # |\n').cursor, undefined);
        assert.equal(at('shards:\n  a:\n    settings:\n      prompt: >-\n        default: |\n').cursor, undefined);
        assert.equal(at('llm:\n  default: ollama |\n').cursor, undefined);
        assert.equal(at('llm:\n  default:|\n').cursor, undefined);
    });
});

describe('brok.yml suggestions', () => {
    it('offers the providers of the file for the default and the roles', () => {
        const all = ['ollama', 'lmstudio', 'hosted', 'claude'];
        assert.deepEqual(values(`${CONFIG}  roles:\n    planner: |\n`), all);
        assert.deepEqual(values(CONFIG.replace('default: ollama', 'default: |')), all);
        assert.deepEqual(values(CONFIG.replace('default: ollama', 'default: ol|')), all);
    });

    it('offers only providers on this machine as a fallback, each once', () => {
        assert.deepEqual(values(`${CONFIG}  fallback: |\n`), ['ollama', 'lmstudio']);
        assert.deepEqual(values(`${CONFIG}  fallback: [ollama, |]\n`), ['lmstudio']);
        assert.deepEqual(values(`${CONFIG}  fallback:\n    - lmstudio\n    - |\n`), ['ollama']);
    });

    it('offers agent CLIs, roles and installed shards', () => {
        assert.deepEqual(values('llm:\n  providers:\n    x:\n      kind: cli\n      command: |\n'), ['claude', 'codex', 'gemini', 'qwen']);
        assert.deepEqual(values('llm:\n  roles:\n    planner: a\n    |\n'), ['primary', 'reviewer', 'synthesizer']);
        assert.deepEqual(values('shards:\n  brok-agent:\n    enabled: true\n  |\n', ['brok-agent', 'other']), ['other']);
        assert.deepEqual(values('search:\n  limit: |\n'), []);
    });

    it('reads what it can of a half-typed file', () => {
        assert.deepEqual(Object.keys(providersIn('llm:\n  default: [\n  providers:\n    a:\n      model: m\n')), ['a']);
        assert.deepEqual(providersIn(': : :\n\t- ['), {});
    });

    it('quotes a model only when YAML would read it otherwise', () => {
        assert.equal(yamlScalar('qwen2.5-coder:7b'), 'qwen2.5-coder:7b');
        assert.equal(yamlScalar('org/model@v1'), 'org/model@v1');
        assert.equal(yamlScalar('a b'), '"a b"');
        assert.equal(yamlScalar('@x'), '"@x"');
    });
});

describe('brok.yml values of the bundled schema', () => {
    const fixed = (marked: string) => schemaValues(at(marked).cursor as never, schema).map((suggestion) => suggestion.value);

    it('lists enums and booleans, through references and lists', () => {
        assert.deepEqual(fixed('llm:\n  providers:\n    a:\n      kind: |\n'), ['openai', 'cli']);
        assert.deepEqual(fixed('index:\n  store: |\n'), ['auto', 'lancedb', 'arrow']);
        assert.deepEqual(fixed('memory:\n  enabled: |\n'), ['true', 'false']);
        assert.ok(fixed('sync:\n  backend: |\n').includes('git-lfs'));
        assert.ok(fixed('workspace:\n  relationships:\n    - kind: |\n').includes('depends_on'));
        assert.deepEqual(fixed('llm:\n  default: |\n'), []);
    });
});

describe('brok.yml problems', () => {
    const codes = (text: string) => configProblems(text).map(({ code, args }) => `${code} ${args[0]}`);

    it('accepts a file whose references all exist', () => {
        assert.deepEqual(codes(`${CONFIG}  fallback: [ollama, lmstudio]\n  roles:\n    planner: claude\n    shard:x: ollama\n`), []);
        assert.deepEqual(codes('llm:\n  default: ollama\n'), []);
        const anchored =
            'llm:\n  providers:\n    a:\n      base_url: &u http://localhost:1/v1\n    b:\n      base_url: *u\n  fallback: b\n';
        assert.deepEqual(codes(anchored), []);
        assert.deepEqual(codes('llm: [\n'), []);
    });

    it('points at each reference brok would refuse', () => {
        const text = `${CONFIG.replace('default: ollama', 'default: nope')}  fallback:\n    - hosted\n    - ollama\n    - ollama\n    - gone\n    - claude\n  roles:\n    editor: ollama\n    reviewer: gone\n`;
        assert.deepEqual(codes(text), [
            'default-unknown nope',
            'fallback-remote hosted',
            'fallback-repeated ollama',
            'fallback-unknown gone',
            'fallback-remote claude',
            'role-unknown editor',
            'role-provider-unknown reviewer',
        ]);
        const [first] = configProblems(text);
        assert.equal(text.slice(first?.start, first?.end), 'nope');
    });
});
