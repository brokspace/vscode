// Brokspace for VS Code. SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    checkState,
    fallbackChoices,
    filterProviders,
    isLocal,
    modelChoices,
    providerKind,
    recommendedDefault,
    sortedProviders,
    validProviderName,
} from '../../src/core/models';
import type { BrokConfig, LlmProvider } from '../../src/core/protocol';

const api = (base_url: string, model = 'm'): LlmProvider => ({ base_url, model });
const cli = (command: string): LlmProvider => ({ kind: 'cli', base_url: '', model: '', command });

const config = (providers: Record<string, LlmProvider>, def: string): BrokConfig =>
    ({ llm: { default: def, providers } }) as unknown as BrokConfig;

test('agent CLIs are CLI-based and never local', () => {
    assert.equal(providerKind(cli('claude')), 'cli');
    assert.equal(providerKind(api('http://localhost:11434/v1')), 'api');
    assert.equal(isLocal(cli('claude')), false);
    assert.equal(isLocal(api('http://127.0.0.1:1234/v1')), true);
    assert.equal(isLocal(api('https://api.openai.com/v1')), false);
    assert.equal(isLocal(api('not a url')), false);
});

test('Ollama is recommended when present, otherwise the first local server', () => {
    assert.equal(recommendedDefault({ lmstudio: api('http://localhost:1234/v1'), ollama: api('http://localhost:11434/v1') }), 'ollama');
    assert.equal(recommendedDefault({ openai: api('https://api.openai.com/v1'), lmstudio: api('http://localhost:1234/v1') }), 'lmstudio');
    assert.equal(recommendedDefault({ openai: api('https://api.openai.com/v1'), claude: cli('claude') }), undefined);
});

test('fallbacks list only local providers other than the default', () => {
    const c = config(
        {
            ollama: api('http://localhost:11434/v1'),
            lmstudio: api('http://localhost:1234/v1'),
            openai: api('https://api.openai.com/v1'),
            claude: cli('claude'),
        },
        'ollama',
    );
    assert.deepEqual(fallbackChoices(c), ['lmstudio']);
});

test('the default comes first and the picker filters by name, model or kind', () => {
    const c = config({ b: api('http://localhost:1/v1', 'qwen'), a: cli('claude'), z: api('https://x/v1', 'gpt') }, 'z');
    const sorted = sortedProviders(c);
    assert.deepEqual(
        sorted.map(([n]) => n),
        ['z', 'a', 'b'],
    );
    assert.deepEqual(
        filterProviders(sorted, 'QWEN').map(([n]) => n),
        ['b'],
    );
    assert.deepEqual(
        filterProviders(sorted, 'cli').map(([n]) => n),
        ['a'],
    );
    assert.equal(filterProviders(sorted, '  ').length, 3);
});

test('the model list keeps the configured model once', () => {
    const catalog = { id: 'o', kind: 'api' as const, default: true, model: 'a', source: 'reported' as const, models: ['a', 'b'] };
    assert.deepEqual(modelChoices(catalog, 'a'), ['a', 'b']);
    assert.deepEqual(modelChoices(catalog, 'c'), ['c', 'a', 'b']);
    assert.deepEqual(modelChoices(undefined, ''), []);
});

test('a check reads ok, unverified for a CLI, or failed', () => {
    assert.equal(checkState({ id: 'o', kind: 'api', ok: true, latency_ms: 3 }), 'ok');
    assert.equal(checkState({ id: 'c', kind: 'cli', ok: true, note: 'login not verified' }), 'unverified');
    assert.equal(checkState({ id: 'x', kind: 'api', ok: false, error: 'down' }), 'failed');
});

test('provider names', () => {
    assert.ok(validProviderName('open-router_2'));
    assert.ok(!validProviderName('-x'));
    assert.ok(!validProviderName('a b'));
});

// A rule left open swallows every rule after it into a container query, so they only apply there.
test('every webview stylesheet closes all its blocks', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const folder = path.resolve(__dirname, '..', '..', '..', 'webview');
    for (const name of fs.readdirSync(folder).filter((file) => file.endsWith('.css'))) {
        const css = fs.readFileSync(path.join(folder, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        assert.equal(css.split('{').length, css.split('}').length, `${name} has unbalanced braces`);
    }
});
