// Brokspace for VS Code. SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Brok } from '../../src/core/brok';
import {
    checkState,
    cliNameTaken,
    fallbackChoices,
    fallbackList,
    fallbackValue,
    filterProviders,
    isLocal,
    knownCliPath,
    llmName,
    loginCommand,
    modelChoices,
    movedUp,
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

// brok's `runs_here`: localhost or any loopback address, never 0.0.0.0 (config set would refuse it).
test('local means localhost or a loopback address, as brok decides', () => {
    for (const url of ['http://localhost:1/v1', 'http://127.0.0.2:1/v1', 'http://[::1]:1/v1', 'http://LOCALHOST/v1']) {
        assert.equal(isLocal(api(url)), true, url);
    }
    for (const url of ['http://0.0.0.0:1/v1', 'http://128.0.0.1/v1', 'http://127.0.0.1.example.com/v1', 'http://192.168.1.2/v1']) {
        assert.equal(isLocal(api(url)), false, url);
    }
});

// `brok status` reports an empty model for an agent CLI with its own default, and null for no model at all.
test('an agent CLI with no model name still counts as a model', () => {
    assert.equal(llmName({ provider: 'ollama', model: 'qwen2.5-coder:7b' }), 'qwen2.5-coder:7b');
    assert.equal(llmName({ provider: 'claude', model: '' }), 'claude');
    assert.equal(llmName({ provider: 'claude', model: null }), undefined);
    assert.equal(llmName({ provider: 'ollama' }), undefined);
    assert.equal(llmName({ provider: 'none', model: '' }), undefined);
    assert.equal(llmName(undefined), undefined);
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
    // Only a CLI is unverified; an API that answered with a note is still connected.
    assert.equal(checkState({ id: 'o', kind: 'api', ok: true, note: 'slow' }), 'ok');
    assert.equal(checkState({ id: 'c', kind: 'cli', ok: true }), 'unverified');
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

// The login terminal runs what the table says for the configured provider, never text from a webview.
test('the login command comes from the configuration and a fixed table', () => {
    const c = config(
        {
            claude: cli('claude'),
            codex: { ...cli('codex'), path: '/opt/tools/codex' },
            bash: { ...cli('bash'), path: '/bin/bash' },
            ollama: api('http://localhost:11434/v1'),
        },
        'claude',
    );
    assert.deepEqual(loginCommand(c, 'claude'), { provider: 'claude', program: 'claude', args: [], pinned: false });
    assert.deepEqual(loginCommand(c, 'codex'), { provider: 'codex', program: '/opt/tools/codex', args: ['login'], pinned: true });
    assert.equal(loginCommand(c, 'bash'), undefined, 'not an agent CLI');
    assert.equal(loginCommand(c, 'ollama'), undefined, 'an API provider has no login');
    assert.equal(loginCommand(c, 'rm -rf ~'), undefined);
    assert.equal(loginCommand(c, 'constructor'), undefined);
});

test('a CLI location is accepted when the user picked it or a provider names it', () => {
    const c = config({ codex: { ...cli('codex'), path: '/opt/tools/codex' }, o: { ...api('http://localhost:1/v1'), path: '/x' } }, 'codex');
    assert.equal(knownCliPath('/home/me/bin/gemini', new Set(['/home/me/bin/gemini']), c), true);
    assert.equal(knownCliPath('/opt/tools/codex', new Set(), c), true);
    assert.equal(knownCliPath('/x', new Set(), c), false);
    assert.equal(knownCliPath('/etc/passwd', new Set(), c), false);
    assert.equal(knownCliPath('/etc/passwd', new Set(), undefined), false);
});

test('a CLI is not added over a provider that already has its name', () => {
    const c = config({ gemini: api('https://example.invalid/v1'), claude: cli('claude') }, 'gemini');
    assert.equal(cliNameTaken(c, 'gemini'), true);
    assert.equal(cliNameTaken(c, 'claude'), true);
    assert.equal(cliNameTaken(c, 'codex'), false);
});

test('a fallback list keeps its order, and one name stays a name', () => {
    const with_ = (fallback?: string | string[]) => {
        const c = config({}, 'ollama');
        c.llm.fallback = fallback;
        return fallbackList(c);
    };
    assert.deepEqual(with_(), []);
    assert.deepEqual(with_(''), []);
    assert.deepEqual(with_('lmstudio'), ['lmstudio']);
    assert.deepEqual(with_(['b', 'a']), ['b', 'a']);
    assert.equal(fallbackValue([]), undefined);
    assert.equal(fallbackValue(['a']), 'a');
    assert.deepEqual(fallbackValue(['b', 'a']), ['b', 'a']);
    assert.deepEqual(movedUp(['a', 'b', 'c'], 2), ['a', 'c', 'b']);
    assert.deepEqual(movedUp(['a', 'b'], 0), ['a', 'b']);
});

/** A Brok whose commands are recorded and answer from a script, no process started. */
class FakeBrok extends Brok {
    calls: string[][] = [];
    constructor(
        private readonly state: { default: string },
        private readonly failOn: (args: string[]) => string | undefined = () => undefined,
    ) {
        super('brok');
    }
    override config(): Promise<BrokConfig> {
        return Promise.resolve(config({}, this.state.default));
    }
    protected override exec(_root: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
        this.calls.push(args);
        const failure = this.failOn(args);
        if (failure) {
            return Promise.reject(new Error(failure));
        }
        if (args[0] === 'setup') {
            this.state.default = args[2].replace('--cli=', '');
        } else if (args[0] === 'config' && args[1] === 'set') {
            this.state.default = JSON.parse(args[4]);
        }
        return Promise.resolve({ stdout: '', stderr: '' });
    }
}

test('Add keeps the default: the previous one is put back after the CLI is added', async () => {
    const state = { default: 'ollama' };
    const brok = new FakeBrok(state);
    await brok.addCli('/ws', 'claude', undefined, false);
    assert.deepEqual(brok.calls, [
        ['setup', 'llm', '--cli=claude'],
        ['config', 'set', '--', 'llm.default', '"ollama"'],
    ]);
    assert.equal(state.default, 'ollama');
});

test('Add as default leaves the CLI as the default, and passes a path and model only when given', async () => {
    const state = { default: 'ollama' };
    const brok = new FakeBrok(state);
    await brok.addCli('/ws', 'codex', '/opt/tools/codex', true, 'gpt-5');
    assert.deepEqual(brok.calls, [['setup', 'llm', '--cli=codex', '--path=/opt/tools/codex', '--model=gpt-5']]);
    assert.equal(state.default, 'codex');
});

test('Add with no previous default, or the same one, restores nothing', async () => {
    for (const previous of ['', 'claude']) {
        const brok = new FakeBrok({ default: previous });
        await brok.addCli('/ws', 'claude', undefined, false);
        assert.deepEqual(brok.calls, [['setup', 'llm', '--cli=claude']], `previous "${previous}"`);
    }
});

test('Add says so when the CLI was added but the old default could not be put back', async () => {
    const brok = new FakeBrok({ default: 'ollama' }, (args) => (args[0] === 'config' ? 'config is read-only' : undefined));
    await assert.rejects(
        brok.addCli('/ws', 'claude', undefined, false),
        /Added claude, but .*`ollama` could not be put back: config is read-only/,
    );
    assert.equal(brok.calls.length, 2);
});

test('Add reports a CLI brok refuses, and changes nothing else', async () => {
    const brok = new FakeBrok({ default: 'ollama' }, () => 'claude is not on PATH');
    await assert.rejects(brok.addCli('/ws', 'claude', undefined, false), /not on PATH/);
    assert.equal(brok.calls.length, 1);
});
