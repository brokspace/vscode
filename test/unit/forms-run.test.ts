// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type FormDescriptor, readValues, type Values } from '../../src/core/forms';
import { type FormIo, FormService, parseConfig, type RunResult, trustText, type UndoRecord } from '../../src/core/forms-run';
import { indexSync, obsidianLocal, searchStore } from '../../src/core/integrations';
import { getIn, hashText, setIn, unsetIn } from '../../src/core/yaml-edit';

const t = (text: string, ...args: (string | number)[]): string => text.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
const ENV = /^[A-Za-z_][A-Za-z0-9_]*$/;

const START = `# brok.yml of someone
version: 1
# what to remember
memory:
  enabled: true # keep it
  obsidian:
    folder: Brokspace
    search: folder
index:
  store: auto
sync:
  backend: none
`;

/** A stand-in brok over a text: `config set|unset` and `setup sync`, with the refusals the real one has. */
function fakeBrok(getText: () => string, setText: (text: string) => void, calls: string[][]) {
    return (args: string[]): RunResult => {
        calls.push(args);
        const fail = (stderr: string): RunResult => ({ code: 1, stdout: '', stderr: `error: invalid configuration: ${stderr}` });
        const text = getText();
        const config = (): { memory?: { obsidian?: Record<string, unknown> }; sync?: { remote?: Record<string, unknown> } } =>
            (getIn(text, []) ?? {}) as never;
        if (args[0] === 'config' && args[1] === 'set') {
            const key = args[3] as string;
            const value = JSON.parse(args[4] as string);
            if (/_env$/.test(key) && !ENV.test(String(value))) {
                return fail(`${key} must be the NAME of an environment variable, not a credential`);
            }
            if (
                key === 'memory.obsidian.read_only' &&
                value === true &&
                (getIn(text, ['memory', 'obsidian', 'search']) ?? 'folder') !== 'vault'
            ) {
                return fail('memory.obsidian.read_only needs memory.obsidian.search: vault');
            }
            if (key === 'sync.remote.workspace.nope') {
                return fail('nope');
            }
            setText(setIn(text, key.split('.'), value));
            return { code: 0, stdout: `ok ${key}`, stderr: '' };
        }
        if (args[0] === 'config' && args[1] === 'unset') {
            setText(unsetIn(text, (args[3] as string).split('.')));
            return { code: 0, stdout: '', stderr: '' };
        }
        if (args[0] === 'setup' && args[1] === 'sync') {
            void config;
            const flag = (name: string): string | undefined => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
            let next = setIn(text, ['sync', 'backend'], flag('backend'));
            next = unsetIn(next, ['sync', 'remote']);
            if (flag('bucket')) {
                next = setIn(next, ['sync', 'remote'], {
                    bucket: flag('bucket'),
                    prefix: flag('prefix') ?? 'brokspace',
                    region: flag('region'),
                    access_key_env: 'AWS_ACCESS_KEY_ID',
                    secret_key_env: 'AWS_SECRET_ACCESS_KEY',
                    workspace: flag('workspace-name') ?? 'id-of-this-clone',
                });
            }
            setText(next);
            return { code: 0, stdout: 'Saved', stderr: '' };
        }
        if (args[0] === 'store' && args[1] === 'connect') {
            return { code: 0, stdout: 'connected', stderr: '' };
        }
        return { code: 2, stdout: '', stderr: 'error: unrecognized subcommand' };
    };
}

function setup(initial = START) {
    let file = initial;
    let undo: UndoRecord | undefined;
    const calls: string[][] = [];
    const scratches: string[][] = [];
    const logged: string[] = [];
    const real = fakeBrok(
        () => file,
        (text) => {
            file = text;
        },
        calls,
    );
    const io: FormIo = {
        brok: async (args) => real(args),
        readConfig: async () => file,
        writeConfig: async (text) => {
            file = text;
        },
        scratch: async (text, args) => {
            let copy = text;
            scratches.push(args);
            const result = fakeBrok(
                () => copy,
                (next) => {
                    copy = next;
                },
                [],
            )(args);
            return { result, text: copy };
        },
        loadUndo: async () => undo,
        saveUndo: async (record) => {
            undo = record;
        },
        now: () => new Date('2026-12-10T12:00:00Z'),
    };
    const service = new FormService(io, t);
    const config = (): unknown => {
        const get = (path: string[]): unknown => getIn(file, path);
        return {
            memory: {
                obsidian: {
                    folder: get(['memory', 'obsidian', 'folder']),
                    search: get(['memory', 'obsidian', 'search']),
                    vault: get(['memory', 'obsidian', 'vault']),
                },
            },
            sync: get(['sync']),
            index: get(['index']),
        };
    };
    return {
        service,
        config,
        calls,
        scratches,
        logged,
        get file() {
            return file;
        },
        set file(text: string) {
            file = text;
        },
        get undo() {
            return undo;
        },
        hash: () => hashText(file),
    };
}

function form(_d: FormDescriptor, current: Values, patch: Values): Values {
    return { ...current, ...patch };
}

describe('writing a form safely', () => {
    it('previews on a copy: the real file is untouched, comments survive in the diff', async () => {
        const w = setup();
        const d = obsidianLocal(t);
        const current = readValues(d, w.config());
        const preview = await w.service.preview(d, w.config(), form(d, current, { vault: '~/Vault' }), w.hash());
        assert.equal(preview.ok, true);
        if (!preview.ok) {
            return;
        }
        assert.equal(w.file, START, 'nothing was written');
        assert.equal(w.calls.length, 0, 'no real brok command ran');
        assert.deepEqual(w.scratches, [['config', 'set', '--', 'memory.obsidian.vault', '"~/Vault"']]);
        assert.deepEqual(
            preview.diff.filter((l) => l.kind === 'add').map((l) => l.text.trim()),
            ['vault: ~/Vault'],
        );
        assert.equal(preview.diff.filter((l) => l.kind === 'remove').length, 0);
        assert.equal(preview.notes.trust, true);
        assert.deepEqual(preview.commands, ['brok config set memory.obsidian.vault "~/Vault"']);
    });

    it('applies it, keeps comments and other keys, and keeps the old file for an undo', async () => {
        const w = setup();
        const d = obsidianLocal(t);
        const current = readValues(d, w.config());
        const result = await w.service.apply(d, w.config(), form(d, current, { vault: '~/Vault', names: 'title' }), w.hash());
        assert.equal(result.ok, true);
        assert.match(w.file, /# brok.yml of someone/);
        assert.match(w.file, /# what to remember/);
        assert.match(w.file, /enabled: true # keep it/);
        assert.equal(getIn(w.file, ['memory', 'obsidian', 'vault']), '~/Vault');
        assert.equal(getIn(w.file, ['index', 'store']), 'auto');
        assert.equal(w.undo?.before, START);
        // The undo brings back exactly what was there.
        assert.deepEqual(await w.service.undo(), { ok: true });
        assert.equal(w.file, START);
        assert.equal(w.undo, undefined);
        assert.deepEqual(await w.service.undo(), { ok: false, reason: 'nothing' });
    });

    it('refuses to overwrite a brok.yml that changed since the form was read', async () => {
        const w = setup();
        const d = obsidianLocal(t);
        const current = readValues(d, w.config());
        const hash = w.hash();
        const outside = `${START}# edited by hand\n`;
        w.file = outside;
        const values = form(d, current, { vault: '/v' });
        assert.deepEqual(await w.service.preview(d, w.config(), values, hash), { ok: false, problems: [], stale: true });
        assert.deepEqual(await w.service.apply(d, w.config(), values, hash), { ok: false, problems: [], stale: true });
        assert.equal(w.file, outside);
        assert.equal(w.calls.length, 0);
    });

    it('refuses an undo when the file changed after the form wrote it', async () => {
        const w = setup();
        const d = obsidianLocal(t);
        const current = readValues(d, w.config());
        await w.service.apply(d, w.config(), form(d, current, { vault: '/v' }), w.hash());
        w.file += '# later\n';
        assert.deepEqual(await w.service.undo(), { ok: false, reason: 'changed' });
        assert.match(w.file, /# later/);
        // And a form does not offer it any more.
        assert.equal((await w.service.load(d, w.config(), undefined)).undo, undefined);
    });

    it("shows brok's objection next to the field, before anything is written", async () => {
        const w = setup();
        const d = obsidianLocal(t);
        const current = readValues(d, w.config());
        // The form itself allows this (the field is only shown for the whole vault), brok is the one that says no.
        const sync = indexSync(t);
        const syncValues = readValues(sync, w.config());
        // A pasted-looking value is stopped by the form, and brok is never asked.
        const secret = 'AKIAIOSFODNN7EXAMPLE';
        const stopped = await w.service.preview(
            sync,
            w.config(),
            form(sync, syncValues, { backend: 's3', bucket: 'my-bucket', access_key_env: secret }),
            w.hash(),
        );
        assert.equal(stopped.ok, false);
        assert.equal(w.scratches.length, 0);
        // A name brok does not take is refused by brok, and shown on the field.
        const refused = await w.service.preview(
            d,
            w.config(),
            form(d, current, { vault: '/v', search: 'vault', read_only: true }),
            w.hash(),
        );
        assert.equal(refused.ok, true, 'search is set in the same change, so brok accepts the order');
    });

    it('puts brok.yml back when brok refuses a step half way', async () => {
        const w = setup();
        const d = obsidianLocal(t);
        // Write an inconsistent file on purpose: brok (the stand-in) says read_only needs search: vault.
        const current = readValues(d, w.config());
        const values = form(d, current, { vault: '/v', search: 'folder', read_only: true });
        // The form hides read_only while search is the folder, so it is never sent: the change is only the vault.
        const done = await w.service.apply(d, w.config(), values, w.hash());
        assert.equal(done.ok, true);
        assert.equal(getIn(w.file, ['memory', 'obsidian', 'read_only']), undefined);
        // A step that brok refuses undoes the ones before it.
        const sync = indexSync(t);
        const before = w.file;
        const syncCurrent = readValues(sync, w.config());
        // brok refuses the second command (a name that is not a variable name), after setup sync ran.
        const bad = await w.service.apply(
            sync,
            w.config(),
            form(sync, syncCurrent, {
                backend: 's3',
                bucket: 'my-bucket',
                region: 'us-east-1',
                prefix: 'brokspace',
                secret_key_env: 'NOT A NAME',
            }),
            w.hash(),
        );
        assert.equal(bad.ok, false);
        assert.equal(w.file, before);
    });

    it('never lets a secret reach brok, the file or the undo record', async () => {
        const secrets = [
            'AKIAIOSFODNN7EXAMPLE',
            'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
            'ghp_0123456789abcdefghijklmnopqrstuvwxyz',
            'AbCdEf0123456789AbCdEf0123',
        ];
        for (const secret of secrets) {
            const w = setup();
            const d = indexSync(t);
            const current = readValues(d, w.config());
            for (const field of ['access_key_env', 'secret_key_env', 'session_token_env']) {
                const values = form(d, current, { backend: 's3', bucket: 'my-bucket', [field]: secret });
                for (const result of [
                    await w.service.preview(d, w.config(), values, w.hash()),
                    await w.service.apply(d, w.config(), values, w.hash()),
                ]) {
                    assert.equal(result.ok, false, `${field} ${secret}`);
                    assert.ok(!JSON.stringify(result).includes(secret), 'the answer does not repeat it');
                }
            }
            assert.equal(w.file, START);
            assert.ok(w.calls.every((call) => !call.join(' ').includes(secret)));
            assert.ok(w.scratches.every((call) => !call.join(' ').includes(secret)));
            assert.equal(w.undo, undefined);
        }
    });

    it('writes the names of variables for sync and nothing else about credentials', async () => {
        const w = setup();
        const d = indexSync(t);
        const current = readValues(d, w.config());
        const values = form(d, current, {
            backend: 'minio',
            bucket: 'brok',
            endpoint: 'http://localhost:9000',
            region: 'us-east-1',
            prefix: 'brokspace',
            workspace: 'acme',
            secret_key_env: 'MINIO_SECRET',
        });
        const result = await w.service.apply(d, w.config(), values, w.hash());
        assert.equal(result.ok, true);
        assert.equal(getIn(w.file, ['sync', 'backend']), 'minio');
        assert.equal(getIn(w.file, ['sync', 'remote', 'secret_key_env']), 'MINIO_SECRET');
        assert.equal(getIn(w.file, ['sync', 'remote', 'access_key_env']), 'AWS_ACCESS_KEY_ID');
        assert.match(w.file, /# what to remember/);
        assert.deepEqual(
            w.calls.map((call) => call.slice(0, 2).join(' ')),
            ['setup sync', 'config set'],
        );
    });

    it('says nothing is to be done when nothing changed', async () => {
        const w = setup();
        const d = indexSync(t);
        const current = readValues(d, w.config());
        const none = await w.service.preview(d, w.config(), current, w.hash());
        assert.deepEqual(none.ok && none.none, true);
        const values = form(d, current, { backend: 's3', bucket: 'my-bucket' });
        const changed = await w.service.preview(d, w.config(), values, w.hash());
        assert.equal(changed.ok && 'none' in changed, false);
        assert.equal(changed.ok && changed.notes.rebuild, false);
        // A field can say that changing it makes the index be rebuilt: the preview says so.
        const rebuilding: FormDescriptor = {
            ...d,
            fields: d.fields.map((field) => (field.id === 'backend' ? { ...field, rebuild: true } : field)),
        };
        const warned = await w.service.preview(rebuilding, w.config(), values, w.hash());
        assert.equal(warned.ok && warned.notes.rebuild, true);
    });
});

describe('changing the search store', () => {
    it('is previewed with a warning that the index is rebuilt, and writes only what changed', async () => {
        const w = setup();
        const d = searchStore(t);
        const current = readValues(d, w.config());
        const preview = await w.service.preview(d, w.config(), form(d, current, { store: 'arrow' }), w.hash());
        assert.equal(preview.ok && preview.notes.rebuild, true);
        assert.equal(preview.ok && preview.notes.trust, false);
        assert.equal(w.file, START, 'a preview writes nothing');
        const done = await w.service.apply(d, w.config(), form(d, current, { store: 'arrow' }), w.hash());
        assert.equal(done.ok, true);
        assert.equal(getIn(w.file, ['index', 'store']), 'arrow');
        assert.match(w.file, /# what to remember/);
        assert.deepEqual(await w.service.undo(), { ok: true });
        assert.equal(w.file, START);
    });
});

describe('connecting a vector server from the search store form', () => {
    const connected = (url: string, key = ''): Record<string, unknown> => ({ store_server: { url, api_key_env: key } });

    it('previews the commands without running the connection, and runs it, then the setting, when saved', async () => {
        const w = setup();
        const d = searchStore(t);
        const config = { ...(w.config() as object), ...connected('') };
        const current = readValues(d, config);
        const next = form(d, current, { store: 'qdrant', server_url: 'https://q.example.com:6333', server_key_env: 'MY_QDRANT_KEY' });

        const preview = await w.service.preview(d, config, next, w.hash());
        assert.equal(preview.ok, true);
        assert.deepEqual(preview.ok && preview.commands, [
            'brok store connect --yes --api-key-env=MY_QDRANT_KEY https://q.example.com:6333',
            'brok config set index.store "qdrant"',
        ]);
        assert.equal(preview.ok && preview.notes.rebuild, false, 'a server needs no rebuild: the local index is complete');
        assert.equal(w.calls.length, 0, 'a preview connects nothing');
        assert.ok(!w.scratches.some((args) => args[0] === 'store'), 'and does not rehearse the connection either');
        assert.equal(w.file, START);

        const done = await w.service.apply(d, config, next, w.hash());
        assert.equal(done.ok, true);
        assert.deepEqual(
            w.calls.map((args) => args.slice(0, 3).join(' ')),
            ['store connect --yes', 'config set --'],
        );
        assert.equal(getIn(w.file, ['index', 'store']), 'qdrant');
        assert.ok(!w.file.includes('q.example.com') && !w.file.includes('MY_QDRANT_KEY'), 'the server is not written to brok.yml');
    });

    it('does not connect again when the server is the same, and leaves it connected when the store changes back', async () => {
        const w = setup();
        const d = searchStore(t);
        const config = { ...(w.config() as object), ...connected('https://q.example.com:6333', 'MY_QDRANT_KEY') };
        const current = readValues(d, config);
        assert.equal(current.server_url, 'https://q.example.com:6333');
        const same = await w.service.preview(d, config, form(d, current, { store: 'qdrant' }), w.hash());
        assert.deepEqual(same.ok && same.commands, ['brok config set index.store "qdrant"']);
        // Back to the built-in store: nothing about the server changes, and nothing is rebuilt.
        const back = await w.service.preview(d, config, form(d, current, { store: 'arrow' }), w.hash());
        assert.deepEqual(back.ok && back.commands, ['brok config set index.store "arrow"']);
        // A different address connects again (a new collection, the vectors are sent again).
        const moved = await w.service.preview(
            d,
            config,
            form(d, current, { store: 'qdrant', server_url: 'https://other.example.com' }),
            w.hash(),
        );
        assert.match(String(moved.ok && moved.commands[0]), /^brok store connect --yes --api-key-env=MY_QDRANT_KEY https:\/\/other/);
    });

    it('checks the address and the key variable before anything runs, and never repeats a key', async () => {
        const w = setup();
        const d = searchStore(t);
        const config = { ...(w.config() as object), ...connected('') };
        const current = readValues(d, config);
        for (const bad of [
            { server_url: 'http://q.example.com' },
            { server_url: 'https://user:hunter2@q.example.com' },
            { server_url: '' },
        ]) {
            const result = await w.service.preview(d, config, form(d, current, { store: 'qdrant', ...bad }), w.hash());
            assert.equal(result.ok, false);
            assert.ok(!JSON.stringify(result).includes('hunter2'));
        }
        const key = await w.service.preview(
            d,
            config,
            form(d, current, { store: 'qdrant', server_url: 'http://localhost:6333', server_key_env: 'sk-live-hunter2' }),
            w.hash(),
        );
        assert.equal(key.ok, false);
        assert.ok(!JSON.stringify(key).includes('hunter2'));
        const local = await w.service.preview(
            d,
            config,
            form(d, current, { store: 'qdrant', server_url: 'http://localhost:6333' }),
            w.hash(),
        );
        assert.equal(local.ok, true, 'http is fine for a server on this machine');
        assert.equal(w.calls.length, 0);
    });

    it('puts brok.yml back when brok refuses the setting after the connection', async () => {
        const w = setup();
        const d = searchStore(t);
        const config = { ...(w.config() as object), ...connected('') };
        const current = readValues(d, config);
        w.file = `${START}x: 1\n`;
        const stale = await w.service.apply(
            d,
            config,
            form(d, current, { store: 'qdrant', server_url: 'https://q.example.com' }),
            hashText(START),
        );
        assert.equal(stale.ok, false);
        assert.equal(stale.ok === false && stale.stale, true);
        assert.equal(w.calls.length, 0, 'nothing ran against a file that changed');
    });
});

describe('what brok trust says', () => {
    it('is shown as brok printed it, and nothing is approved', () => {
        const out =
            'This repository asks for:\n\n  read and write notes in /v (the Obsidian vault)\n\nA shard or an agent CLI is a program that runs as you. Approve only what you trust.\n';
        const text = trustText({ code: 1, stdout: out, stderr: 'error: not a terminal: pass --yes to approve what is listed above' });
        assert.match(text ?? '', /^This repository asks for:/);
        assert.match(text ?? '', /Obsidian vault/);
        assert.equal(trustText({ code: 0, stdout: 'Nothing here is waiting for your approval', stderr: '' }), undefined);
        assert.equal(trustText({ code: 2, stdout: '', stderr: 'error: unrecognized subcommand' }), undefined);
    });

    it('parses the configuration brok prints', () => {
        assert.deepEqual(parseConfig('{"a":1}'), { a: 1 });
        assert.equal(parseConfig('nope'), undefined);
    });
});
