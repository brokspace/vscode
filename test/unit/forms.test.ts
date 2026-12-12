// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import {
    changes,
    choicesFor,
    type FormDescriptor,
    FormRegistry,
    matches,
    normalize,
    plan,
    readValues,
    schemaNode,
    stepText,
    unsupportedFields,
    validate,
    writers,
} from '../../src/core/forms';
import { builtinForms, indexSync, MIRROR_VAULT, obsidianLocal, obsidianRemote, searchStore } from '../../src/core/integrations';

const t = (text: string, ...args: (string | number)[]): string => text.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
/** The schema the extension ships, with the keys of the brok that has index sync and the approximate index added. */
const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../schemas/brok.schema.json'), 'utf8'));
Object.assign(schema.$defs.IndexConfig.properties, { ann: { type: 'string' }, ann_threshold: { type: 'integer' } });
schema.$defs.StoreBackend.oneOf.push({ const: 'qdrant', type: 'string' });
Object.assign(schema.$defs.RemoteStore.properties, {
    workspace: { type: ['string', 'null'] },
    session_token_env: { type: ['string', 'null'] },
});

/** An integration a connector shard could bring: a description, no code. */
const FAKE: FormDescriptor = {
    id: 'fake-connector',
    title: 'Fake connector',
    summary: 'A made-up one',
    icon: 'plug',
    area: 'integrations',
    writer: 'config',
    configuredWhen: { field: 'url', in: ['https://example.test'] },
    fields: [
        { id: 'url', key: 'shards.fake.settings.url', kind: 'text', label: 'URL', format: 'https-url', required: true },
        { id: 'token_env', key: 'shards.fake.settings.token_env', kind: 'env', label: 'Token variable' },
        {
            id: 'mode',
            key: 'shards.fake.settings.mode',
            kind: 'choice',
            label: 'Mode',
            default: 'a',
            choices: [
                { value: 'a', label: 'A' },
                { value: 'b', label: 'B' },
            ],
        },
        {
            id: 'depth',
            key: 'shards.fake.settings.depth',
            kind: 'number',
            label: 'Depth',
            min: 1,
            max: 9,
            visibleWhen: { field: 'mode', in: ['b'] },
        },
    ],
};

describe('the form engine', () => {
    it('adds an integration with a description only', () => {
        const registry = new FormRegistry();
        registry.register(FAKE);
        assert.equal(registry.get('fake-connector')?.title, 'Fake connector');
        assert.deepEqual(
            registry.all('integrations').map((d) => d.id),
            ['fake-connector'],
        );
        // It reads, validates, plans and writes like the built-in ones.
        const current = readValues(FAKE, { shards: { fake: { settings: {} } } });
        assert.equal(current.mode, 'a');
        const bad = validate(FAKE, { url: 'http://x.test', token_env: 'a b' }, t);
        assert.deepEqual(bad.map((p) => p.field).sort(), ['token_env', 'url']);
        const { steps } = plan(FAKE, current, { url: 'https://example.test', token_env: 'FAKE_TOKEN', mode: 'a' });
        assert.deepEqual(steps.map(stepText), [
            'brok config set shards.fake.settings.url "https://example.test"',
            'brok config set shards.fake.settings.token_env "FAKE_TOKEN"',
        ]);
        registry.unregister('fake-connector');
        assert.equal(registry.get('fake-connector'), undefined);
    });

    it('refuses a malformed description when it is registered', () => {
        const registry = new FormRegistry();
        const bad = (patch: Partial<FormDescriptor>) => () => registry.register({ ...FAKE, ...patch });
        assert.throws(bad({ id: 'Bad Id' }), /id/);
        assert.throws(bad({ writer: 'nope' }), /writer/);
        assert.throws(bad({ fields: [...FAKE.fields, FAKE.fields[0] as never] }), /repeated/);
        assert.throws(bad({ configuredWhen: { field: 'ghost', in: ['x'] } }), /ghost/);
        assert.throws(bad({ fields: [{ id: 'k', key: 'a..b', kind: 'text', label: 'k' }] }), /key/);
        assert.throws(bad({ fields: [{ id: 'k', key: 'a.b', kind: 'choice', label: 'k' }] }), /choices/);
        assert.throws(
            bad({ fields: [{ id: 'k', key: 'a.b', kind: 'text', label: 'k', pattern: { regex: '(', message: 'x' } }] }),
            /pattern/,
        );
    });

    it('registers every description that ships', () => {
        const all = builtinForms(t).all();
        assert.deepEqual(
            all.map((d) => d.id),
            ['obsidian', 'obsidian-remote', 'sync', 'search-store'],
        );
    });

    it('hides a field that depends on another and puts it back to its default', () => {
        const values = normalize(FAKE, { url: ' https://example.test ', mode: 'a', depth: 5 });
        assert.equal(values.url, 'https://example.test');
        assert.equal(values.depth, undefined);
        assert.equal(matches({ field: 'mode', in: ['b'] }, { mode: 'b' }), true);
        assert.equal(matches({ not: { field: 'mode', in: ['b'] } }, { mode: 'b' }), false);
        assert.equal(matches({ field: 'x', in: [''] }, {}), true, 'nothing counts as empty');
    });

    it('lists only what changed, and clears a field that was emptied', () => {
        const d = obsidianLocal(t);
        const current = readValues(d, {
            memory: { obsidian: { vault: '/v', folder: 'Brokspace', search: 'vault', read_only: true, names: 'id', exclude: ['A'] } },
        });
        const next = { ...current, vault: '/w', exclude: [] as string[] };
        const found = changes(d, current, next);
        assert.deepEqual(
            found.map((c) => [c.field.id, c.to]),
            [
                ['vault', '/w'],
                ['exclude', undefined],
            ],
        );
        assert.deepEqual(plan(d, current, next).steps.map(stepText), [
            'brok config set memory.obsidian.vault "/w"',
            'brok config unset memory.obsidian.exclude',
        ]);
        // Going back to the folder only also turns off what only fits the whole vault.
        const back = plan(d, current, { ...current, search: 'folder' });
        assert.deepEqual(
            back.steps.map(stepText),
            [
                'brok config unset memory.obsidian.exclude',
                'brok config set memory.obsidian.read_only false',
                'brok config set memory.obsidian.search "folder"',
            ].sort((a, b) => back.steps.map(stepText).indexOf(a) - back.steps.map(stepText).indexOf(b)),
        );
        assert.equal(back.changes.length, 3);
    });
});

describe('validation, field by field', () => {
    it('checks the vault form like brok will', () => {
        const d = obsidianLocal(t);
        assert.deepEqual(
            validate(d, { vault: '' }, t).map((p) => p.field),
            ['vault'],
        );
        for (const folder of ['../x', '/abs', '.hidden', 'a/../b', 'C:\\x', '~/x']) {
            assert.equal(
                validate(d, { vault: '/v', folder }, t).some((p) => p.field === 'folder'),
                true,
                folder,
            );
        }
        assert.deepEqual(validate(d, { vault: '/v', folder: 'Work/Brokspace' }, t), []);
    });

    it('never repeats a value in what it says', () => {
        const d = indexSync(t);
        const secret = 'AKIAIOSFODNN7EXAMPLE';
        const problems = validate(
            d,
            { backend: 's3', bucket: 'my-bucket', access_key_env: secret, secret_key_env: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
            t,
        );
        assert.deepEqual(problems.map((p) => p.field).sort(), ['access_key_env', 'secret_key_env']);
        for (const problem of problems) {
            assert.ok(!problem.message.includes(secret) && !problem.message.includes('wJalr'), problem.message);
            assert.match(problem.message, /looks like a key/);
        }
    });

    it('checks the sync form: bucket, endpoint, name, and what only some stores need', () => {
        const d = indexSync(t);
        const ok = {
            backend: 'minio',
            bucket: 'brok',
            endpoint: 'http://localhost:9000',
            region: 'us-east-1',
            prefix: 'brokspace',
            workspace: 'acme-platform',
        };
        assert.deepEqual(validate(d, ok, t), []);
        assert.deepEqual(
            validate(d, { ...ok, endpoint: '' }, t).map((p) => p.field),
            ['endpoint'],
        );
        assert.deepEqual(
            validate(d, { ...ok, endpoint: 'https://user:pass@host' }, t).map((p) => p.field),
            ['endpoint'],
        );
        assert.deepEqual(
            validate(d, { ...ok, endpoint: 'ftp://host' }, t).map((p) => p.field),
            ['endpoint'],
        );
        assert.deepEqual(
            validate(d, { ...ok, bucket: 'Bad_Bucket' }, t).map((p) => p.field),
            ['bucket'],
        );
        assert.deepEqual(
            validate(d, { ...ok, workspace: 'A' }, t).map((p) => p.field),
            ['workspace'],
        );
        // S3 needs no endpoint, and nothing is needed when nothing is shared.
        assert.deepEqual(validate(d, { backend: 's3', bucket: 'my-bucket' }, t), []);
        assert.deepEqual(validate(d, { backend: 'none' }, t), []);
        // Git LFS cannot be picked from here.
        assert.equal(validate(d, { backend: 'git-lfs' }, t, { backend: 'none' }).length, 1);
        assert.equal(validate(d, { backend: 'git-lfs' }, t, { backend: 'git-lfs' }).length, 0);
    });

    it('checks numbers and the remote Obsidian form', () => {
        const d = obsidianRemote(t);
        const base = { url: 'https://127.0.0.1:27124', ca_file: '.brokspace/obsidian-ca.crt', interval_secs: 900 };
        assert.deepEqual(validate(d, base, t), []);
        assert.deepEqual(
            validate(d, { ...base, url: 'http://127.0.0.1:27124' }, t).map((p) => p.field),
            ['url'],
        );
        assert.deepEqual(
            validate(d, { ...base, interval_secs: 30 }, t).map((p) => p.field),
            ['interval_secs'],
        );
        assert.deepEqual(validate(d, { ...base, interval_secs: 0 }, t), []);
        assert.deepEqual(
            validate(d, { ...base, ca_file: '' }, t).map((p) => p.field),
            ['ca_file'],
        );
        assert.deepEqual(
            validate(d, { ...base, exclude: ['ok', 'bad\nline'] }, t).map((p) => p.field),
            ['exclude'],
        );
    });

    it('the remote form writes the mirror, read only, and the shard settings', () => {
        const d = obsidianRemote(t);
        const current = readValues(d, {});
        const { steps } = plan(d, current, { ...current, url: 'https://127.0.0.1:27124', ca_file: 'ca.crt' });
        const text = steps.map(stepText);
        assert.ok(text.includes(`brok config set memory.obsidian.vault "${MIRROR_VAULT}"`), text.join('\n'));
        assert.ok(text.includes('brok config set memory.obsidian.read_only true'));
        assert.ok(text.includes('brok config set memory.obsidian.search "vault"'));
        assert.ok(text.includes('brok config set shards.brok-obsidian.settings.ca_file "ca.crt"'));
        // The key is read from the environment by the shard: there is nothing to write for it.
        assert.ok(!text.some((line) => /api_key|OBSIDIAN_API_KEY/.test(line)));
    });
});

describe('writing index sync', () => {
    const d = indexSync(t);
    const none = readValues(d, { sync: { backend: 'none' } });

    it('uses brok setup sync for the store, then sets the names of variables that are not the default', () => {
        const next = {
            ...none,
            backend: 'r2',
            bucket: 'team',
            endpoint: 'https://acct.r2.cloudflarestorage.com',
            region: 'auto',
            prefix: 'brokspace',
            workspace: 'acme',
            access_key_env: 'R2_ACCESS_KEY_ID',
            secret_key_env: 'R2_SECRET_ACCESS_KEY',
        };
        const steps = plan(d, none, next).steps.map(stepText);
        assert.deepEqual(steps, [
            'brok setup sync --backend=r2 --bucket=team --prefix=brokspace --region=auto --endpoint=https://acct.r2.cloudflarestorage.com --workspace-name=acme',
            'brok config set sync.remote.access_key_env "R2_ACCESS_KEY_ID"',
            'brok config set sync.remote.secret_key_env "R2_SECRET_ACCESS_KEY"',
        ]);
    });

    it('leaves the names alone when they are the defaults, and turns sync off with one command', () => {
        const on = readValues(d, {
            sync: {
                backend: 'minio',
                remote: {
                    bucket: 'b',
                    prefix: 'brokspace',
                    region: 'us-east-1',
                    endpoint: 'http://localhost:9000',
                    workspace: 'acme',
                    access_key_env: 'AWS_ACCESS_KEY_ID',
                    secret_key_env: 'AWS_SECRET_ACCESS_KEY',
                },
            },
        });
        assert.deepEqual(plan(d, on, { ...on, bucket: 'other-b' }).steps.map(stepText), [
            'brok setup sync --backend=minio --bucket=other-b --prefix=brokspace --region=us-east-1 --endpoint=http://localhost:9000 --workspace-name=acme',
        ]);
        assert.deepEqual(plan(d, on, { ...on, backend: 'none' }).steps.map(stepText), ['brok setup sync --backend=none']);
        // A variable name on its own is a config set, not a rewrite of the bucket.
        assert.deepEqual(plan(d, on, { ...on, secret_key_env: 'MY_SECRET' }).steps.map(stepText), [
            'brok config set sync.remote.secret_key_env "MY_SECRET"',
        ]);
        assert.deepEqual(plan(d, on, { ...on, session_token_env: 'AWS_SESSION_TOKEN' }).steps.map(stepText), [
            'brok config set sync.remote.session_token_env "AWS_SESSION_TOKEN"',
        ]);
    });

    it('has writers by name', () => {
        assert.deepEqual(Object.keys(writers).sort(), ['config', 'search-store', 'sync']);
    });
});

describe('what this brok knows', () => {
    it('finds keys, their values and free-form settings in the schema of brok', () => {
        assert.equal(schemaNode(schema, 'sync.remote.bucket').found, true);
        assert.equal(schemaNode(schema, 'sync.remote.nope').found, false);
        assert.deepEqual(schemaNode(schema, 'index.store').values, ['auto', 'lancedb', 'arrow', 'qdrant']);
        assert.equal(schemaNode(schema, 'shards.brok-obsidian.settings.url').found, true, 'settings are free-form');
        assert.equal(schemaNode(schema, 'shards.brok-obsidian.enabled').found, true);
        assert.equal(schemaNode(schema, 'shards.brok-obsidian.nope').found, false);
    });

    it('says which fields an older brok lacks, and offers only the values it lists', () => {
        const old = JSON.parse(JSON.stringify(schema));
        delete old.$defs.RemoteStore.properties.workspace;
        assert.deepEqual(unsupportedFields(indexSync(t), old, {}), ['workspace']);
        assert.deepEqual(unsupportedFields(indexSync(t), schema, {}), []);
        const backend = indexSync(t).fields.find((f) => f.id === 'backend');
        old.$defs.SyncBackend.oneOf = old.$defs.SyncBackend.oneOf.filter((v: { const: string }) => v.const !== 'minio');
        assert.deepEqual(
            choicesFor(backend as never, old).map((c) => c.value),
            ['none', 's3', 'r2', 'git-lfs'],
        );
        // A value only a newer brok knows is offered as it is named.
        schema.$defs.SyncBackend.oneOf.push({ const: 'future', type: 'string' });
        assert.deepEqual(
            choicesFor(backend as never, schema).map((c) => c.value),
            ['none', 's3', 'r2', 'minio', 'git-lfs', 'future'],
        );
        schema.$defs.SyncBackend.oneOf.pop();
    });

    it('says which index fields an older brok lacks, and offers the stores it lists', () => {
        const old = JSON.parse(JSON.stringify(schema));
        delete old.$defs.IndexConfig.properties.ann;
        delete old.$defs.IndexConfig.properties.ann_threshold;
        const withServer = { store_server: { url: '', api_key_env: '' } };
        assert.deepEqual(unsupportedFields(searchStore(t), old, withServer), ['ann', 'ann_threshold']);
        assert.deepEqual(unsupportedFields(searchStore(t), schema, withServer), []);
        // A brok that does not report its vector server (it has no `brok store`) lacks those fields, whatever its schema says.
        assert.deepEqual(unsupportedFields(searchStore(t), schema, {}), ['server_url', 'server_key_env']);
        const store = searchStore(t).fields.find((f) => f.id === 'store');
        assert.deepEqual(
            choicesFor(store as never, schema).map((c) => c.value),
            ['auto', 'lancedb', 'arrow', 'qdrant'],
        );
        old.$defs.StoreBackend.oneOf = old.$defs.StoreBackend.oneOf.filter((v: { const: string }) => v.const !== 'lancedb');
        assert.deepEqual(
            choicesFor(store as never, old).map((c) => c.value),
            ['auto', 'arrow', 'qdrant'],
        );
    });

    it('checks the search store form', () => {
        const d = searchStore(t);
        assert.deepEqual(validate(d, { store: 'arrow', ann: 'auto', ann_threshold: 50000 }, t), []);
        // The server is required for a vector server, and checked.
        assert.deepEqual(
            validate(d, { store: 'qdrant' }, t).map((p) => p.field),
            ['server_url'],
        );
        assert.deepEqual(validate(d, { store: 'qdrant', server_url: 'https://q.example.com:6333' }, t), []);
        assert.deepEqual(validate(d, { store: 'qdrant', server_url: 'http://127.0.0.1:6333', server_key_env: 'QDRANT_KEY' }, t), []);
        assert.deepEqual(validate(d, { store: 'qdrant', server_url: 'http://[::1]:6333' }, t), []);
        for (const bad of [
            'http://q.example.com',
            'ftp://q',
            'https://u:p@q.example.com',
            'https://q.example.com/?api-key=1',
            'q.example.com',
        ]) {
            assert.deepEqual(
                validate(d, { store: 'qdrant', server_url: bad }, t).map((p) => p.field),
                ['server_url'],
                bad,
            );
        }
        assert.deepEqual(
            validate(d, { store: 'qdrant', server_url: 'https://q.example.com', server_key_env: 'abc-123-secret' }, t).map((p) => p.field),
            ['server_key_env'],
        );
        // Not asked for while another store is chosen.
        assert.deepEqual(validate(d, { store: 'arrow', server_url: 'nonsense' }, t), []);
        assert.deepEqual(
            validate(d, { store: 'auto', ann: 'auto', ann_threshold: 10 }, t).map((p) => p.field),
            ['ann_threshold'],
        );
        // The threshold only matters while the approximate index is on: hidden, it goes back to its default.
        assert.equal(normalize(d, { store: 'auto', ann: 'off', ann_threshold: 5000 }).ann_threshold, 100000);
        const current = readValues(d, {});
        assert.deepEqual(plan(d, current, { ...current, store: 'arrow' }).steps.map(stepText), ['brok config set index.store "arrow"']);
        assert.equal(plan(d, current, { ...current, store: 'arrow' }).changes[0]?.field.rebuild, true);
    });

    it('without a schema, trusts a section the file has', () => {
        assert.deepEqual(unsupportedFields(indexSync(t), undefined, { sync: { backend: 'none' } }), []);
        assert.equal(unsupportedFields(indexSync(t), undefined, {}).length, indexSync(t).fields.length);
    });
});
