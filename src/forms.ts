// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * The editor side of the smart forms (Settings > Integrations and the search store): brok and the file system behind the
 * form engine, the environment variables the form may say are set (never their values), the sync commands, and the
 * approval text of `brok trust`. Nothing here stores or logs a secret: a field holds the name of a variable.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { message } from './core/brok';
import { type EnvState, envState } from './core/envname';
import {
    type Card,
    choicesFor,
    type FormDescriptor,
    type FormRegistry,
    matches,
    readValues,
    type SyncAction,
    type SyncResult,
    unsupportedFields,
    type Values,
    type VaultCheck,
} from './core/forms';
import { type FormIo, FormService, parseConfig, type RunResult, stripAnsi, trustText, type UndoRecord } from './core/forms-run';
import { builtinForms } from './core/integrations';
import { serverValues, storeStatus } from './core/search-store';
import { directionsOf, parseSyncJson, type SyncOutcome, type SyncStatus } from './core/sync';
import type { BrokspaceModel } from './model';
import { showWarningMessage } from './notify';
import type { HostMessage } from './webview-protocol';

const t = vscode.l10n.t;

const ENV_SAFE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Text from brok for the page: no colors, no control characters, bounded. */
function tidy(line: string): string {
    return [...stripAnsi(line)]
        .map((char) => (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? ' ' : char))
        .join('')
        .trim()
        .slice(0, 300);
}

export class FormsController implements vscode.Disposable {
    readonly registry: FormRegistry = builtinForms(t);
    private readonly emitter = new vscode.EventEmitter<void>();
    readonly onDidChange = this.emitter.event;
    private readonly disposables: vscode.Disposable[] = [this.emitter];
    private syncing: AbortController | undefined;
    /** A real push or pull is only run after a dry run of the same direction, since the settings last changed. */
    private dry: { direction: 'push' | 'pull'; text: string } | undefined;
    private schemaFor: { version: string; schema: unknown } | undefined;
    private syncFor: { version: string; has: boolean } | undefined;

    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly model: BrokspaceModel,
    ) {
        const watcher = vscode.workspace.createFileSystemWatcher('**/.brokspace/brok.yml');
        const changed = (): void => {
            this.dry = undefined;
            this.emitter.fire();
        };
        this.disposables.push(
            watcher,
            watcher.onDidChange(changed),
            watcher.onDidCreate(changed),
            watcher.onDidDelete(changed),
            model.onDidChange(() => this.emitter.fire()),
        );
    }

    dispose(): void {
        this.syncing?.abort();
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
    }

    // ------------------------------------------------------------------ the pieces

    private get root(): string {
        const root = this.model.root;
        if (!root || !this.model.ready) {
            throw new Error(t('Open a folder with Brokspace set up first.'));
        }
        return root;
    }

    private async schema(root: string): Promise<unknown> {
        const version = this.model.ready?.info.version ?? '';
        if (this.schemaFor?.version !== version) {
            this.schemaFor = { version, schema: await this.model.brok.configSchema(root) };
        }
        return this.schemaFor.schema;
    }

    private async hasSync(root: string): Promise<boolean> {
        const version = this.model.ready?.info.version ?? '';
        if (this.syncFor?.version !== version) {
            this.syncFor = { version, has: await this.model.brok.hasCommand(root, 'sync') };
        }
        return this.syncFor.has;
    }

    private async configFile(root: string): Promise<string> {
        return (await this.model.brok.configFile(root)) ?? path.join(root, '.brokspace', 'brok.yml');
    }

    private undoFile(): string {
        const folder = (this.context.storageUri ?? this.context.globalStorageUri).fsPath;
        return path.join(folder, 'integrations-undo.json');
    }

    private io(root: string): FormIo {
        const brok = this.model.brok;
        return {
            brok: (args) => brok.run(root, args),
            readConfig: async () => {
                try {
                    return await fs.promises.readFile(await this.configFile(root), 'utf8');
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                        return '';
                    }
                    throw error;
                }
            },
            writeConfig: async (text) => {
                const file = await this.configFile(root);
                const temp = `${file}.${process.pid}.tmp`;
                await fs.promises.writeFile(temp, text, 'utf8');
                await fs.promises.rename(temp, file);
            },
            scratch: async (text, args): Promise<{ result: RunResult; text: string }> => {
                const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'brokspace-preview-'));
                try {
                    await fs.promises.mkdir(path.join(folder, '.brokspace'));
                    const file = path.join(folder, '.brokspace', 'brok.yml');
                    await fs.promises.writeFile(file, text, 'utf8');
                    // Its own home: nothing of this machine's brok (approvals, secrets, state) is read or written.
                    const result = await brok.run(folder, args, undefined, undefined, { BROKSPACE_HOME: path.join(folder, 'home') });
                    return { result, text: await fs.promises.readFile(file, 'utf8') };
                } finally {
                    await fs.promises.rm(folder, { recursive: true, force: true });
                }
            },
            loadUndo: async () => {
                try {
                    const record = JSON.parse(await fs.promises.readFile(this.undoFile(), 'utf8')) as UndoRecord & { root?: string };
                    return record.root === root ? record : undefined;
                } catch {
                    return undefined;
                }
            },
            saveUndo: async (record) => {
                const file = this.undoFile();
                if (!record) {
                    await fs.promises.rm(file, { force: true });
                    return;
                }
                await fs.promises.mkdir(path.dirname(file), { recursive: true });
                await fs.promises.writeFile(file, JSON.stringify({ ...record, root }), { encoding: 'utf8', mode: 0o600 });
            },
            now: () => new Date(),
        };
    }

    private service(root: string): FormService {
        return new FormService(this.io(root), t);
    }

    private descriptor(id: string): FormDescriptor {
        const descriptor = this.registry.get(id);
        if (!descriptor) {
            throw new Error(`unknown integration ${id}`);
        }
        return descriptor;
    }

    /** The state of the environment of this editor for each variable a form names: set, empty or missing, never the value. */
    envOf(names: unknown): Record<string, EnvState> {
        const result: Record<string, EnvState> = {};
        for (const name of Array.isArray(names) ? names : []) {
            if (typeof name === 'string' && ENV_SAFE.test(name)) {
                result[name] = envState(name, process.env);
            }
        }
        return result;
    }

    /** Whether the folder exists, is a folder, looks like an Obsidian vault and can be written. Creates nothing. */
    async vault(root: string, value: string): Promise<VaultCheck> {
        const text = value.trim();
        const resolved = text.startsWith('~') ? path.join(os.homedir(), text.slice(1)) : path.resolve(root, text);
        try {
            const stat = await fs.promises.stat(resolved);
            const obsidian = await fs.promises.stat(path.join(resolved, '.obsidian')).then(
                (s) => s.isDirectory(),
                () => false,
            );
            const writable = await fs.promises.access(resolved, fs.constants.W_OK).then(
                () => true,
                () => false,
            );
            return { exists: true, folder: stat.isDirectory(), obsidian, writable };
        } catch {
            return { exists: false, folder: false, obsidian: false, writable: false };
        }
    }

    private shardInstalled(descriptor: FormDescriptor): boolean {
        const shard = descriptor.shard;
        return !shard || !!this.model.ready?.status.shards?.some((entry) => entry.name === shard.name);
    }

    // ------------------------------------------------------------------ the calls

    async call(method: string, params: unknown[], post: (msg: HostMessage) => void): Promise<unknown> {
        switch (method) {
            case 'forms.list':
                return this.list();
            case 'forms.load':
                return this.load(String(params[0]));
            case 'forms.preview': {
                const root = this.root;
                const descriptor = this.descriptor(String(params[0]));
                const config = this.withServer(parseConfig((await this.model.brok.run(root, ['config', 'get', '--json'])).stdout));
                return this.service(root).preview(descriptor, config, params[1] as Values, String(params[2]));
            }
            case 'forms.apply':
                return this.apply(String(params[0]), params[1] as Values, String(params[2]));
            case 'forms.undo': {
                const result = await this.service(this.root).undo();
                if (result.ok) {
                    await this.model.refresh();
                    this.emitter.fire();
                }
                return result;
            }
            case 'forms.env':
                return this.envOf(params[0]);
            case 'forms.vault':
                return this.vault(this.root, String(params[0] ?? ''));
            case 'forms.sync':
                return this.sync(String(params[0]) as SyncAction, post);
            case 'forms.trust':
                return this.trust();
            case 'forms.trustTerminal':
                return this.trustTerminal();
            case 'forms.rebuild':
                return this.rebuild();
            case 'forms.restart':
                await vscode.commands.executeCommand('brokspace.restart');
                return undefined;
            case 'forms.installShard':
                return vscode.commands.executeCommand('brokspace.installShard', String(params[0] ?? ''));
            case 'forms.openConfig': {
                await vscode.window.showTextDocument(vscode.Uri.file(await this.configFile(this.root)));
                return undefined;
            }
            case 'forms.pick': {
                const root = this.root;
                const folder = params[0] === 'folder';
                const picked = await vscode.window.showOpenDialog({
                    canSelectFolders: folder,
                    canSelectFiles: !folder,
                    defaultUri: vscode.Uri.file(root),
                    openLabel: t('Choose'),
                });
                const chosen = picked?.[0]?.fsPath;
                if (!chosen) {
                    return undefined;
                }
                // Inside this workspace the path is relative to it, as brok reads it; elsewhere it is the full path.
                const relative = path.relative(root, chosen);
                return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative.split(path.sep).join('/') : chosen;
            }
            case 'forms.storeStatus':
                return this.storeJson(['store', 'status', '--json']);
            case 'forms.storeTest':
                return this.storeJson(['store', 'test', '--json']);
            case 'forms.storeChecks': {
                const checks = await this.model.brok.doctor(this.root);
                return checks.filter((check) => /index|ann|store|vector|storage/i.test(check.name));
            }
            default:
                throw new Error(`unknown method ${method}`);
        }
    }

    /** What `brok store status|test --json` says (it asks the server), or what went wrong. Never a key: brok has none to say. */
    private async storeJson(args: string[]): Promise<unknown> {
        const result = await this.model.brok.run(this.root, args);
        try {
            return JSON.parse(result.stdout);
        } catch {
            throw new Error(
                tidy((result.stderr || result.stdout).trim().split(/\r?\n/).filter(Boolean).pop() ?? '') || t('brok could not answer.'),
            );
        }
    }

    /** The server this machine connected the workspace to is not in brok.yml: the form reads it from the status brok gave. */
    private withServer(config: unknown): unknown {
        const server = serverValues(this.model.ready?.status);
        return server && config && typeof config === 'object' ? { ...config, store_server: server } : config;
    }

    async list(): Promise<{ ready: boolean; cards: Card[] }> {
        const ready = this.model.ready;
        const root = this.model.root;
        if (!ready || !root) {
            return { ready: false, cards: [] };
        }
        const [config, schema] = await Promise.all([this.model.brok.config(root), this.schema(root)]);
        const cards: Card[] = [];
        for (const descriptor of this.registry.all('integrations')) {
            const values = readValues(descriptor, config);
            const unsupported = unsupportedFields(descriptor, schema, config);
            const card: Card = {
                id: descriptor.id,
                title: descriptor.title,
                summary: descriptor.summary,
                icon: descriptor.icon,
                state: 'not-set-up',
            };
            const own = descriptor.fields.filter((field) => field.kind !== 'const' && !field.fixedEnv);
            if (own.length && own.every((field) => unsupported.includes(field.id))) {
                card.state = 'unsupported';
                card.detail = t('Needs a newer brok than {0}.', ready.info.version ?? '');
            } else if (matches(descriptor.configuredWhen, values) && descriptor.configuredWhen) {
                card.state = 'configured';
                const problem = await this.problem(descriptor, values, root);
                if (problem) {
                    card.state = 'attention';
                    card.detail = problem;
                }
            } else if (descriptor.shard && !this.shardInstalled(descriptor)) {
                card.detail = t('Needs the {0} shard.', descriptor.shard.name);
            }
            cards.push(card);
        }
        return { ready: true, cards };
    }

    /** What a configured integration needs from this machine, if it lacks it. */
    private async problem(descriptor: FormDescriptor, values: Values, root: string): Promise<string | undefined> {
        if (descriptor.shard && !this.shardInstalled(descriptor)) {
            return t('The {0} shard is not installed.', descriptor.shard.name);
        }
        for (const field of descriptor.fields) {
            if (field.kind === 'env' && (field.fixedEnv || (values[field.id] && matches(field.visibleWhen, values)))) {
                const name = field.fixedEnv ?? String(values[field.id]);
                if (ENV_SAFE.test(name) && envState(name, process.env) !== 'set') {
                    return t('{0} is not set in the environment of this editor.', name);
                }
            }
        }
        if (descriptor.id === 'obsidian' && typeof values.vault === 'string' && values.vault) {
            const check = await this.vault(root, values.vault);
            if (!check.exists || !check.folder) {
                return t('The vault folder does not exist (is its sync folder mounted?).');
            }
        }
        return undefined;
    }

    async load(id: string): Promise<unknown> {
        const root = this.root;
        const descriptor = this.descriptor(id);
        const brok = this.model.brok;
        // What the server section shows is what brok says now, not what it said when the page was last refreshed.
        if (descriptor.id === 'search-store') {
            await this.model.refresh();
        }
        const [rawConfig, schema] = await Promise.all([brok.config(root), this.schema(root)]);
        const config = this.withServer(rawConfig);
        const load = await this.service(root).load(descriptor, config, schema);
        const ready = this.model.ready;
        // The words of the description, with the values this brok lists (and the store it was built with).
        const built = ready?.status.backends;
        const resolved: FormDescriptor = {
            ...descriptor,
            fields: descriptor.fields.map((field) => {
                if (field.kind !== 'choice') {
                    return field;
                }
                const choices = choicesFor(field, schema).map((choice) => {
                    if (descriptor.id !== 'search-store') {
                        return choice;
                    }
                    if (choice.value === 'lancedb' && built && !built.includes('lancedb')) {
                        return { ...choice, disabled: t('This brok was built without LanceDB: it could not search the index.') };
                    }
                    // A brok without `brok store` could not connect the server, whatever its schema says.
                    if (choice.value === 'qdrant' && ready && ready.status.store === undefined) {
                        return { ...choice, disabled: t('This brok has no vector server support: update brok.') };
                    }
                    return choice;
                });
                return { ...field, choices };
            }),
        };
        const env: Record<string, EnvState> = {};
        for (const field of resolved.fields) {
            if (field.kind === 'env') {
                const name = field.fixedEnv ?? (typeof load.values[field.id] === 'string' ? String(load.values[field.id]) : '');
                Object.assign(env, name ? this.envOf([name]) : {});
            }
        }
        const needsTrust = descriptor.fields.some((field) => field.needsTrust);
        return {
            descriptor: resolved,
            load,
            env,
            brokVersion: ready?.info.version ?? '',
            trust: needsTrust ? await this.trust() : undefined,
            shardInstalled: this.shardInstalled(descriptor),
            store: descriptor.widgets?.includes('store-status') && ready ? storeStatus(ready.status) : undefined,
            syncSupported: descriptor.widgets?.includes('sync') ? await this.hasSync(root) : undefined,
            running: !!ready?.status.daemon?.running,
        };
    }

    private async apply(id: string, values: Values, hash: string): Promise<unknown> {
        const root = this.root;
        const descriptor = this.descriptor(id);
        const config = this.withServer(parseConfig((await this.model.brok.run(root, ['config', 'get', '--json'])).stdout));
        const result = await this.service(root).apply(descriptor, config, values, hash);
        if (!result.ok) {
            return result;
        }
        this.dry = undefined;
        await this.model.refresh();
        this.emitter.fire();
        return {
            ...result,
            trust: result.notes.trust ? await this.trust() : undefined,
            running: !!this.model.ready?.status.daemon?.running,
        };
    }

    /** What `brok trust` would ask, word for word, or `undefined` when nothing waits. Approves nothing: it runs without `--yes`. */
    private async trust(): Promise<string | undefined> {
        const root = this.model.root;
        if (!root) {
            return undefined;
        }
        return trustText(await this.model.brok.run(root, ['trust']));
    }

    /** `brok trust` in a terminal: the question is brok's, and so is the answer. */
    private trustTerminal(): void {
        const root = this.root;
        const terminal = vscode.window.createTerminal({
            name: 'brok trust',
            cwd: root,
            shellPath: this.model.brok.executable,
            shellArgs: ['trust'],
        });
        terminal.show();
    }

    private async rebuild(): Promise<boolean> {
        const rebuild = t('Rebuild Index');
        const choice = await showWarningMessage(
            t('Rebuild the index now? It reads every file again and, with search by meaning, embeds it again. This can take a while.'),
            { modal: true },
            rebuild,
        );
        if (choice !== rebuild) {
            return false;
        }
        return (await vscode.commands.executeCommand('brokspace.reindex')) !== false;
    }

    // ------------------------------------------------------------------ index sync

    private async sync(action: SyncAction, post: (msg: HostMessage) => void): Promise<SyncResult> {
        if (action === 'cancel') {
            this.syncing?.abort();
            return { ok: false, kind: 'cancelled', message: t('Cancelled. Run it again to continue.') };
        }
        const root = this.root;
        if (this.syncing) {
            return { ok: false, kind: 'busy', message: t('A sync is already running.') };
        }
        const brok = this.model.brok;
        if (action === 'status') {
            const result = await brok.run(root, ['sync', 'status', '--json']);
            return this.syncAnswer<SyncStatus>(result, (status) => ({
                ok: true,
                kind: 'status',
                status,
                ...directionsOf(String(status.relation)),
            }));
        }
        const direction = action.startsWith('push') ? 'push' : 'pull';
        if (action.endsWith('-dry')) {
            const result = await brok.run(root, ['sync', direction, '--dry-run', '--json']);
            return this.syncAnswer<SyncOutcome>(result, (outcome) => {
                this.dry = {
                    direction,
                    text: t('{0} files, {1} objects would move.', outcome.transfer.files, outcome.transfer.objects_transferred),
                };
                return { ok: true, kind: 'dry', direction, outcome };
            });
        }
        if (this.dry?.direction !== direction) {
            return { ok: false, kind: 'dry-run', message: t('Run the dry run first: it shows what would move.') };
        }
        const go = direction === 'push' ? t('Push') : t('Pull');
        const sure =
            direction === 'push'
                ? t('Push the index to the remote store? {0}', this.dry.text)
                : t('Pull the index from the remote store? It replaces the local index once every file is verified. {0}', this.dry.text);
        if ((await showWarningMessage(sure, { modal: true }, go)) !== go) {
            return { ok: false, kind: 'cancelled', message: t('Nothing was changed.') };
        }
        this.syncing = new AbortController();
        try {
            // Without --json brok reports its phases on stderr: those lines are the progress.
            const result = await brok.run(root, ['sync', direction], this.syncing.signal, (line) =>
                post({ type: 'forms/progress', line: tidy(line) }),
            );
            if (this.syncing.signal.aborted) {
                return { ok: false, kind: 'cancelled', message: t('Cancelled. An interrupted {0} is safe to run again.', direction) };
            }
            if (result.code !== 0) {
                const text = tidy((result.stderr || result.stdout).trim().split(/\r?\n/).filter(Boolean).pop() ?? '');
                return { ok: false, kind: 'failed', message: text || t('brok could not finish the {0}.', direction) };
            }
            this.dry = undefined;
            await this.model.refresh();
            const last = tidy(result.stdout.trim().split(/\r?\n/).filter(Boolean).slice(0, 2).join(' · '));
            return { ok: true, kind: 'done', direction, text: last || t('Done.') };
        } finally {
            this.syncing = undefined;
        }
    }

    private syncAnswer<T>(result: RunResult, ok: (value: T) => SyncResult): SyncResult {
        const parsed = parseSyncJson<T>(result.stdout);
        if (parsed?.ok === true) {
            return ok(parsed);
        }
        if (parsed?.ok === false) {
            return { ok: false, kind: parsed.error.kind, message: tidy(parsed.error.message) };
        }
        const text = tidy((result.stderr || result.stdout).trim().split(/\r?\n/).filter(Boolean).pop() ?? '');
        return {
            ok: false,
            kind: /unrecognized subcommand/.test(text) ? 'unsupported' : 'failed',
            message: text || message(new Error('brok did not answer')),
        };
    }
}
