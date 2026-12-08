// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { Brok } from '../../src/core/brok';
import { validProviderName } from '../../src/core/models';
import type { BrokConfig, DetectedCli, LlmCatalog, LlmProvider } from '../../src/core/protocol';
import {
    connectionKey,
    filterShardModels,
    modelDestination,
    newProviderName,
    planShardModel,
    providerConnections,
    type ShardModelList,
    shardModelList,
} from '../../src/core/shard-models';

const api = (base_url: string, model = 'm', more: Partial<LlmProvider> = {}): LlmProvider => ({ base_url, model, ...more });
const cli = (command: string, model = '', more: Partial<LlmProvider> = {}): LlmProvider => ({
    kind: 'cli',
    base_url: '',
    model,
    command,
    ...more,
});
const LOCAL = 'http://127.0.0.1:11434/v1';
const HOSTED = 'https://api.example.invalid/v1';
const config = (providers: Record<string, LlmProvider>, byDefault = 'ollama') => ({ llm: { default: byDefault, providers } }) as BrokConfig;
const found = (id: string, models: string[] = []): DetectedCli => ({
    id,
    name: id.toUpperCase(),
    path: `/bin/${id}`,
    models,
    login: 'unknown',
    login_command: id,
});
const catalog = (models: string[], more: Partial<LlmCatalog> = {}): LlmCatalog => ({
    id: 'x',
    kind: 'api',
    default: false,
    model: '',
    source: 'reported',
    models,
    ...more,
});
const offered = (list: ShardModelList) => list.groups.map((g) => [g.name, g.options.map((o) => `${o.pick.entry ?? '+'}:${o.pick.model}`)]);

describe('the models of a shard', () => {
    it('lists what each provider reports, grouped by connection, the local one to recommend first', () => {
        const providers = {
            claude: cli('claude'),
            hosted: api(HOSTED, 'big', { api_key_env: 'KEY' }),
            ollama: api(LOCAL, 'qwen:7b'),
            'ollama-llama': api(LOCAL, 'llama3'),
        };
        const c = config(providers);
        const catalogs = new Map([
            [
                connectionKey(providers.ollama),
                catalog(['llama3:latest', 'nomic-embed-text:latest', 'org/Model: v2 final', 'qwen:7b', 'gpt-oss:120b-cloud']),
            ],
            [connectionKey(providers.hosted), catalog(['big', 'small', 'bge-reranker'])],
            [connectionKey(providers.claude), catalog(['sonnet', 'opus', '--yolo'], { kind: 'cli', source: 'suggested' })],
        ]);
        const list = shardModelList(c, catalogs, []);
        assert.equal(list.recommended, 'ollama');
        assert.deepEqual(offered(list), [
            // `llama3` and `llama3:latest` are one model; embeddings answer nothing.
            ['ollama', ['ollama:qwen:7b', 'ollama-llama:llama3', '+:org/Model: v2 final', '+:gpt-oss:120b-cloud']],
            ['claude', ['claude:', '+:sonnet', '+:opus']],
            ['hosted', ['hosted:big', '+:small']],
        ]);
        assert.deepEqual(
            list.groups[0].options.map((o) => o.where),
            ['local', 'local', 'local', 'cloud'],
        );
        assert.equal(list.groups[2].host, 'api.example.invalid');
        assert.equal(new Set(list.groups.flatMap((g) => g.options.map((o) => o.value))).size, 9);
    });

    it('offers only the configured entries of a provider that could not list, or has not yet', () => {
        const providers = { ollama: api(LOCAL), codex: cli('codex', 'o3', { args: ['--x'] }) };
        const blocked = new Map([
            [connectionKey(providers.ollama), catalog(['m'], { source: 'suggested', error: 'does not answer' })],
            [connectionKey(providers.codex), catalog(['o3'], { kind: 'cli', source: 'suggested', error: 'run `brok trust`' })],
        ]);
        for (const catalogs of [blocked, new Map<string, LlmCatalog>()]) {
            assert.deepEqual(offered(shardModelList(config(providers), catalogs, [])), [
                ['ollama', ['ollama:m']],
                ['codex', ['codex:o3']],
            ]);
        }
    });

    it('says a cloud model of a local server leaves the machine, and never recommends it', () => {
        assert.equal(modelDestination(api(LOCAL, 'qwen3-coder:480b-cloud')), 'cloud');
        assert.equal(modelDestination(api(LOCAL, 'kimi-k2:cloud')), 'cloud');
        assert.equal(modelDestination(api(LOCAL, 'cloudy:7b')), 'local');
        assert.equal(modelDestination(api(HOSTED)), 'remote');
        assert.equal(modelDestination(cli('claude')), 'cli');
        assert.equal(shardModelList(config({ ollama: api(LOCAL, 'x:cloud') }), new Map(), []).recommended, undefined);
    });

    it('offers a detected CLI and its models only when adding it replaces nothing and the default stays', () => {
        const detected = [found('claude', ['sonnet']), found('codex'), found('gemini'), found('unknown')];
        const providers = { ollama: api(LOCAL), mine: cli('claude'), gemini: api(HOSTED) };
        const added = shardModelList(config(providers), new Map(), detected).groups.filter((g) => g.detected);
        assert.deepEqual(
            added.map((g) => [g.command, g.options.map((o) => o.pick.model)]),
            [['codex', ['']]],
        );
        assert.deepEqual(shardModelList(config({}), new Map(), detected).groups, []);
        const claude = shardModelList(config({ ollama: api(LOCAL) }), new Map(), [found('claude', ['sonnet'])]).groups[1];
        assert.deepEqual(
            claude.options.map((o) => [o.pick.base, o.pick.connection, o.pick.model]),
            [
                ['claude', '', ''],
                ['claude', '', 'sonnet'],
            ],
        );
    });

    it('filters a long list, and keeps the picked one', () => {
        const providers = { ollama: api(LOCAL, 'a') };
        const catalogs = new Map([[connectionKey(providers.ollama), catalog(['a', 'qwen', 'Qwen2', 'llama'])]]);
        const { groups } = shardModelList(config(providers), catalogs, []);
        assert.deepEqual(
            filterShardModels(groups, 'qwen', 'ollama')[0].options.map((o) => o.pick.model),
            ['a', 'qwen', 'Qwen2'],
        );
        assert.deepEqual(filterShardModels(groups, 'zzz', ''), []);
        assert.equal(filterShardModels(groups, ' ', '')[0].options.length, 4);
    });

    it('names a new provider validly, whatever the model is called, and never one that is taken', () => {
        const taken = { ollama: api(LOCAL), 'ollama-a-b': api(LOCAL) };
        assert.equal(newProviderName(taken, 'ollama', 'meta/Llama 3.2: big'), 'ollama-meta-Llama-3-2-big');
        assert.equal(newProviderName(taken, 'ollama', 'a/b'), 'ollama-a-b-2');
        assert.equal(newProviderName(taken, 'ollama', 'a:b'), 'ollama-a-b-2');
        assert.equal(newProviderName({}, 'claude', ''), 'claude-default');
        assert.equal(newProviderName({}, 'my.server', '模型'), 'my-server');
        assert.equal(newProviderName({}, '..', ''), 'model-default');
        const long = 'x'.repeat(100);
        const first = newProviderName({}, 'ollama', long);
        const second = newProviderName({ [first]: api(LOCAL) }, 'ollama', long);
        assert.ok(validProviderName(first) && validProviderName(second) && first !== second, `${first} ${second}`);
    });

    it('adds a copy of the connection for a new model, and changes no entry', () => {
        const providers = {
            hosted: api(HOSTED, 'big', { api_key_env: 'KEY', api_key_secret: 's', temperature: 0.2, max_input_tokens: 9 }),
        };
        const connection = connectionKey(providers.hosted);
        const plan = planShardModel(config(providers, 'hosted'), { base: 'hosted', connection, model: 'small' });
        assert.deepEqual(plan, {
            name: 'hosted-small',
            add: { base_url: HOSTED, model: 'small', api_key_env: 'KEY', api_key_secret: 's', temperature: 0.2 },
        });
        const pinned = cli('claude', 'opus', { path: '/opt/claude', args: ['--a'] });
        const added = planShardModel(config({ mine: pinned }, 'mine'), { base: 'mine', connection: connectionKey(pinned), model: '' });
        assert.deepEqual(added, { name: 'claude-default', add: { ...pinned, model: '' } });
        assert.equal(providerConnections(config({ ...providers, 'a-hosted': api(HOSTED) }, 'hosted')).length, 2);
    });

    it('reuses an entry that already holds the model, and refuses a pick brok.yml no longer matches', () => {
        const providers = { ollama: api(LOCAL, 'a'), other: api(LOCAL, 'b:latest') };
        const connection = connectionKey(providers.ollama);
        const c = config(providers);
        assert.deepEqual(planShardModel(c, { base: 'ollama', connection, model: 'b' }), { name: 'other' });
        assert.deepEqual(planShardModel(c, { entry: 'ollama', base: 'ollama', connection, model: 'a' }), { name: 'ollama' });
        // Moved to another server, another model, or removed.
        const moved = config({ ollama: api(HOSTED, 'a') });
        assert.equal(planShardModel(moved, { entry: 'ollama', base: 'ollama', connection, model: 'a' }), undefined);
        assert.equal(planShardModel(moved, { base: 'ollama', connection, model: 'z' }), undefined);
        assert.equal(planShardModel(c, { entry: 'ollama', base: 'ollama', connection, model: 'z' }), undefined);
        assert.equal(planShardModel(c, { base: 'gone', connection, model: 'a' }), undefined);
        assert.equal(planShardModel(c, { base: 'toString', connection, model: 'a' }), undefined);
    });
});

describe('naming the model of a shard', { skip: process.platform === 'win32' }, () => {
    /** A brok that keeps brok.yml as JSON and notes every command that writes it. */
    const fake = (start: BrokConfig) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-pick-'));
        const store = path.join(dir, 'config.json');
        const log = path.join(dir, 'log');
        fs.writeFileSync(store, JSON.stringify(start));
        const brok = path.join(dir, 'brok');
        fs.writeFileSync(
            brok,
            `#!${process.execPath}
const fs = require('fs');
const [a, b, ...rest] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(${JSON.stringify(store)}));
if (a === 'config' && b === 'get') { console.log(JSON.stringify(config)); process.exit(0); }
fs.appendFileSync(${JSON.stringify(log)}, [a, b, ...rest].join(' ') + '\\n');
if (a === 'config' && b === 'set') {
    const [, key, value] = rest;
    const [, section, name] = key.split('.');
    (config.llm[section] ??= {})[name] = JSON.parse(value);
    if (section !== 'providers' && section !== 'roles') config.llm[section] = JSON.parse(value);
}
if (a === 'setup') {
    const command = rest[0].slice('--cli='.length);
    config.llm.providers[command] = { kind: 'cli', command, model: (rest[1] ?? '').slice('--model='.length) };
    config.llm.default = command;
}
fs.writeFileSync(${JSON.stringify(store)}, JSON.stringify(config));
`,
            { mode: 0o755 },
        );
        return {
            dir,
            brok: new Brok(brok),
            config: () => JSON.parse(fs.readFileSync(store, 'utf8')) as BrokConfig,
            writes: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []),
        };
    };

    it('adds the entry, names it and keeps the default, one pick at a time', async () => {
        const providers = { ollama: api(LOCAL, 'a') };
        const f = fake(config(providers));
        const connection = connectionKey(providers.ollama);
        // Two models whose names read the same: the second must not replace the first.
        const names = await Promise.all([
            f.brok.setShardModel(f.dir, 'one', { base: 'ollama', connection, model: 'x/y' }),
            f.brok.setShardModel(f.dir, 'two', { base: 'ollama', connection, model: 'x:y' }),
        ]);
        assert.deepEqual(names, ['ollama-x-y', 'ollama-x-y-2']);
        const { llm } = f.config();
        assert.equal(llm.default, 'ollama');
        assert.deepEqual(llm.providers.ollama, providers.ollama);
        assert.equal(llm.providers['ollama-x-y'].model, 'x/y');
        assert.equal(llm.providers['ollama-x-y-2'].model, 'x:y');
        assert.deepEqual(llm.roles, { 'shard:one': 'ollama-x-y', 'shard:two': 'ollama-x-y-2' });
        fs.rmSync(f.dir, { recursive: true, force: true });
    });

    it('adds a detected CLI with the model through brok setup llm, and keeps the default', async () => {
        const f = fake(config({ ollama: api(LOCAL) }));
        assert.equal(await f.brok.setShardModel(f.dir, 'one', { base: 'claude', connection: '', model: 'opus' }), 'claude');
        assert.equal(f.writes()[0], 'setup llm --cli=claude --model=opus');
        assert.equal(f.config().llm.default, 'ollama');
        assert.equal(f.config().llm.roles?.['shard:one'], 'claude');
        // Added since the page was drawn: nothing is replaced.
        const before = f.writes().length;
        assert.equal(await f.brok.setShardModel(f.dir, 'one', { base: 'claude', connection: '', model: '' }), undefined);
        assert.equal(await f.brok.setShardModel(f.dir, 'one', { base: 'sh', connection: '', model: '' }), undefined);
        assert.equal(f.writes().length, before);
        fs.rmSync(f.dir, { recursive: true, force: true });
    });

    it('writes nothing for a pick that no longer matches', async () => {
        const f = fake(config({ ollama: api(LOCAL) }));
        const stale = connectionKey(api(HOSTED));
        assert.equal(await f.brok.setShardModel(f.dir, 'one', { base: 'ollama', connection: stale, model: 'z' }), undefined);
        assert.deepEqual(f.writes(), []);
        fs.rmSync(f.dir, { recursive: true, force: true });
    });
});
