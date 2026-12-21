// Brokspace for VS Code. SPDX-License-Identifier: MIT

// The integrations the extension knows today, as descriptions for the form
// engine (`forms.ts`): Obsidian (a folder on this machine, and a vault on
// another one through the brok-obsidian shard), index sync, and the search
// store. Code agents, AI Models and linked workspaces have their own pages: a
// card points to them instead of repeating them. A connector shard will add its
// own description from its manifest (not built yet): `FormRegistry.register`.

import { type FormDescriptor, FormRegistry, type Translate } from './forms';

/** Where the brok-obsidian shard keeps the mirror of a remote vault (its README). */
export const MIRROR_VAULT = '.brokspace/shards-data/brok-obsidian/vault';
export const OBSIDIAN_SHARD = { name: 'brok-obsidian', source: 'https://github.com/brokspace/brok-obsidian' };

const slug = /^[a-z0-9_-]{3,64}$/;
const bucket = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const prefix = /^[A-Za-z0-9._/-]{0,128}$/;

export function obsidianLocal(t: Translate): FormDescriptor {
    return {
        id: 'obsidian',
        title: t('Obsidian vault'),
        summary: t('A vault on this machine, or one a sync client keeps here, as one more place to remember.'),
        icon: 'book',
        area: 'integrations',
        writer: 'config',
        configuredWhen: { not: { field: 'vault', in: ['', MIRROR_VAULT] } },
        groups: [
            { id: 'vault', label: t('Vault') },
            { id: 'notes', label: t('Notes') },
        ],
        notes: [
            {
                kind: 'info',
                text: t(
                    'The vault below is the copy of a remote vault that the brok-obsidian shard keeps. Change it under "Obsidian on another machine", not here.',
                ),
                when: { field: 'vault', in: [MIRROR_VAULT] },
            },
            {
                kind: 'info',
                text: t(
                    'brok writes only inside the folder below and never creates the vault. Outside this project, brok asks once for your approval (brok trust).',
                ),
            },
        ],
        widgets: ['vault-check'],
        fields: [
            {
                id: 'vault',
                key: 'memory.obsidian.vault',
                kind: 'path',
                group: 'vault',
                label: t('Vault folder'),
                help: t('The folder you opened in Obsidian: absolute, ~/... or relative to this workspace. It must exist.'),
                placeholder: '~/Documents/Obsidian/Main',
                format: 'path',
                pick: 'folder',
                required: true,
                needsTrust: true,
            },
            {
                id: 'folder',
                key: 'memory.obsidian.folder',
                kind: 'text',
                group: 'vault',
                label: t('Folder for Brokspace notes'),
                help: t('Inside the vault, where brok reads and writes. No "..", no absolute path.'),
                default: 'Brokspace',
                format: 'relative-folder',
                needsTrust: true,
            },
            {
                id: 'search',
                key: 'memory.obsidian.search',
                kind: 'choice',
                group: 'vault',
                label: t('What search reads'),
                default: 'folder',
                needsTrust: true,
                choices: [
                    {
                        value: 'folder',
                        label: t('Only the Brokspace folder'),
                        help: t('Notes brok and your agents saved, and the ones you add there.'),
                    },
                    {
                        value: 'vault',
                        label: t('The whole vault'),
                        help: t('Every note, read only. Secrets are masked, but exclude what an LLM should not see.'),
                    },
                ],
            },
            {
                id: 'exclude',
                key: 'memory.obsidian.exclude',
                kind: 'list',
                group: 'vault',
                label: t('Never search these'),
                help: t('Folders, notes or globs of the vault, one per line: Private, Journal/2024, *.excalidraw.md'),
                visibleWhen: { field: 'search', in: ['vault'] },
                needsTrust: true,
            },
            {
                id: 'read_only',
                key: 'memory.obsidian.read_only',
                kind: 'boolean',
                group: 'vault',
                label: t('Read only'),
                help: t('Never write into the vault. For a copy another tool keeps up to date.'),
                default: false,
                visibleWhen: { field: 'search', in: ['vault'] },
                needsTrust: true,
            },
            {
                id: 'names',
                key: 'memory.obsidian.names',
                kind: 'choice',
                group: 'notes',
                label: t('File names of new notes'),
                default: 'id',
                needsTrust: true,
                visibleWhen: { not: { field: 'read_only', in: [true] } },
                choices: [
                    { value: 'id', label: t('The memory id'), help: '20261122-use-redis.md' },
                    { value: 'title', label: t('The title'), help: 'Use Redis.md' },
                ],
            },
        ],
    };
}

export function obsidianRemote(t: Translate): FormDescriptor {
    const shard = (key: string): string => `shards.${OBSIDIAN_SHARD.name}.${key}`;
    return {
        id: 'obsidian-remote',
        title: t('Obsidian on another machine'),
        summary: t('Mirrors a vault that lives elsewhere into a read-only folder here, through the brok-obsidian shard.'),
        icon: 'cloud-download',
        area: 'integrations',
        writer: 'config',
        shard: OBSIDIAN_SHARD,
        widgets: ['shard-needed'],
        configuredWhen: { field: 'vault', in: [MIRROR_VAULT] },
        groups: [
            { id: 'server', label: t('Obsidian') },
            { id: 'mirror', label: t('The copy') },
        ],
        notes: [
            {
                kind: 'info',
                text: t(
                    'brok makes no network request itself: the shard reads the vault with the Local REST API plugin and keeps a read-only copy under .brokspace. Prefer a private tunnel (ssh -L) over opening the plugin to a network.',
                ),
            },
            {
                kind: 'info',
                text: t(
                    'The shard is on the Shard Hub as brokspace/brok-obsidian. To search from inside Obsidian, the Brokspace plugin 0.2.0 needs brok 0.38.0 or newer.',
                ),
            },
        ],
        fields: [
            { id: 'enabled', key: shard('enabled'), kind: 'const', value: true, default: true, label: '' },
            { id: 'vault', key: 'memory.obsidian.vault', kind: 'const', value: MIRROR_VAULT, label: '', needsTrust: true },
            { id: 'search', key: 'memory.obsidian.search', kind: 'const', value: 'vault', label: '', needsTrust: true },
            { id: 'read_only', key: 'memory.obsidian.read_only', kind: 'const', value: true, label: '', needsTrust: true },
            {
                id: 'url',
                key: shard('settings.url'),
                kind: 'text',
                group: 'server',
                label: t('Address of the plugin'),
                help: t('HTTPS only. The certificate of the plugin is valid for 127.0.0.1 and localhost, which suits a tunnel.'),
                default: 'https://127.0.0.1:27124',
                format: 'https-url',
            },
            {
                id: 'ca_file',
                key: shard('settings.ca_file'),
                kind: 'path',
                group: 'server',
                label: t('Certificate of the plugin'),
                help: t(
                    'The file the plugin offers at <address>/obsidian-local-rest-api.crt, saved in this workspace. Take it from your own Obsidian: whoever you trust here receives your key.',
                ),
                placeholder: '.brokspace/obsidian-ca.crt',
                format: 'path',
                pick: 'file',
                required: true,
            },
            {
                id: 'api_key',
                key: shard('env'),
                kind: 'env',
                group: 'server',
                label: t('API key'),
                help: t(
                    'The shard reads the key from this variable in the environment where brok runs, never from brok.yml. Set it before you start brok.',
                ),
                fixedEnv: 'OBSIDIAN_API_KEY',
            },
            {
                id: 'exclude',
                key: shard('settings.exclude'),
                kind: 'list',
                group: 'mirror',
                label: t('Never copy these'),
                help: t(
                    'Folders, notes or globs, one per line. A name without a slash matches at any depth. The copy is plain text under .brokspace.',
                ),
            },
            {
                id: 'interval_secs',
                key: shard('settings.interval_secs'),
                kind: 'number',
                group: 'mirror',
                label: t('Seconds between copies'),
                help: t('0 copies only when brok starts and when you ask. Otherwise at least 60.'),
                default: 900,
                zeroOr: 60,
                max: 86400,
            },
        ],
    };
}

export function indexSync(t: Translate): FormDescriptor {
    const stores = { in: ['s3', 'r2', 'minio'] };
    return {
        id: 'sync',
        title: t('Index sync'),
        summary: t('Share the index through S3, Cloudflare R2 or MinIO that you control. Nothing syncs unless you press a button.'),
        icon: 'cloud-upload',
        area: 'integrations',
        writer: 'sync',
        widgets: ['sync'],
        configuredWhen: { field: 'backend', in: ['s3', 'r2', 'minio', 'git-lfs'] },
        groups: [
            { id: 'where', label: t('Where') },
            { id: 'keys', label: t('Credentials') },
        ],
        notes: [
            {
                kind: 'info',
                text: t(
                    'Credentials are never stored. brok.yml keeps only the names of the environment variables that hold them, and brok reads them when you push or pull.',
                ),
                when: { field: 'backend', in: ['s3', 'r2', 'minio'] },
            },
            {
                kind: 'info',
                text: t('The index travels with the repository through Git LFS. Set it up or remove it in a terminal: brok setup sync.'),
                when: { field: 'backend', in: ['git-lfs'] },
            },
        ],
        fields: [
            {
                id: 'backend',
                key: 'sync.backend',
                kind: 'choice',
                group: 'where',
                label: t('Store'),
                default: 'none',
                choices: [
                    { value: 'none', label: t('Not shared'), help: t('The index stays on this machine.') },
                    { value: 's3', label: t('Amazon S3') },
                    { value: 'r2', label: t('Cloudflare R2') },
                    {
                        value: 'minio',
                        label: t('MinIO or another S3-compatible server'),
                        help: t('A server of your own, reached at a custom address.'),
                    },
                    {
                        value: 'git-lfs',
                        label: t('Git LFS'),
                        disabled: t('Git LFS is set up in a terminal: brok setup sync --backend git-lfs.'),
                    },
                ],
            },
            {
                id: 'bucket',
                key: 'sync.remote.bucket',
                kind: 'text',
                group: 'where',
                label: t('Bucket'),
                visibleWhen: { field: 'backend', in: stores.in },
                required: true,
                pattern: { regex: bucket.source, message: t('A bucket name has 3 to 63 lowercase letters, digits, dots or dashes.') },
            },
            {
                id: 'endpoint',
                key: 'sync.remote.endpoint',
                kind: 'text',
                group: 'where',
                label: t('Server address'),
                help: t(
                    'https://<account-id>.r2.cloudflarestorage.com for R2, http://host:9000 for a MinIO of your own. Use https for anything else.',
                ),
                placeholder: 'https://',
                visibleWhen: { field: 'backend', in: ['r2', 'minio'] },
                required: true,
                format: 'http-url',
            },
            {
                id: 'region',
                key: 'sync.remote.region',
                kind: 'text',
                group: 'where',
                label: t('Region'),
                help: t('"auto" for R2. us-east-1 when you are not sure.'),
                placeholder: 'us-east-1',
                visibleWhen: { field: 'backend', in: stores.in },
                pattern: { regex: '^[a-z0-9-]{2,32}$', message: t('A region is lowercase letters, digits and dashes.') },
            },
            {
                id: 'prefix',
                key: 'sync.remote.prefix',
                kind: 'text',
                group: 'where',
                label: t('Folder in the bucket'),
                default: 'brokspace',
                visibleWhen: { field: 'backend', in: stores.in },
                pattern: { regex: prefix.source, message: t('Use letters, digits, dots, dashes, underscores and slashes.') },
            },
            {
                id: 'workspace',
                key: 'sync.remote.workspace',
                kind: 'text',
                group: 'where',
                label: t('Name of this workspace'),
                help: t('Everyone who shares an index uses the same name, so commit brok.yml. Empty: the id of this clone.'),
                visibleWhen: { field: 'backend', in: stores.in },
                pattern: { regex: slug.source, message: t('3 to 64 lowercase letters, digits, dashes or underscores.') },
            },
            {
                id: 'access_key_env',
                key: 'sync.remote.access_key_env',
                kind: 'env',
                group: 'keys',
                label: t('Variable with the access key'),
                help: t('The name of an environment variable, not the key itself.'),
                default: 'AWS_ACCESS_KEY_ID',
                visibleWhen: { field: 'backend', in: stores.in },
            },
            {
                id: 'secret_key_env',
                key: 'sync.remote.secret_key_env',
                kind: 'env',
                group: 'keys',
                label: t('Variable with the secret key'),
                help: t('The name of an environment variable, not the key itself.'),
                default: 'AWS_SECRET_ACCESS_KEY',
                visibleWhen: { field: 'backend', in: stores.in },
            },
            {
                id: 'session_token_env',
                key: 'sync.remote.session_token_env',
                kind: 'env',
                group: 'keys',
                label: t('Variable with a session token (optional)'),
                help: t('Only for temporary credentials: STS, or the identity of a CI job.'),
                visibleWhen: { field: 'backend', in: stores.in },
            },
        ],
    };
}

export function searchStore(t: Translate): FormDescriptor {
    return {
        id: 'search-store',
        title: t('Search store'),
        summary: t('Where the index is kept and how large indexes are searched.'),
        icon: 'database',
        area: 'settings',
        writer: 'search-store',
        widgets: ['store-status'],
        notes: [
            {
                kind: 'warning',
                when: { field: 'store', in: ['qdrant'] },
                text: t(
                    'The server receives the vector of each chunk with an opaque id and a partition tag, and the vector of each search: never file text, paths or symbols. This is not anonymous, since vectors can be partly turned back into text: use a server you would trust with your code.',
                ),
            },
            {
                kind: 'info',
                when: { field: 'store', in: ['qdrant'] },
                text: t(
                    'The local index stays complete and is searched whenever the server cannot answer, so switching to or from a server rebuilds nothing. Changing the address starts a new collection and sends the vectors again; the old server keeps what it had.',
                ),
            },
            {
                kind: 'info',
                text: t(
                    'Changing the store rebuilds the affected parts of the index the next time brok indexes. It starts only when you say so.',
                ),
            },
        ],
        fields: [
            {
                id: 'store',
                key: 'index.store',
                kind: 'choice',
                label: t('Store'),
                default: 'auto',
                rebuild: true,
                choices: [
                    {
                        value: 'auto',
                        label: t('Automatic'),
                        help: t('New indexes use the built-in store. An index made with LanceDB keeps it while this brok has it.'),
                    },
                    {
                        value: 'arrow',
                        label: t('Built-in'),
                        help: t('Memory-mapped files, exact search, and an approximate index for large workspaces.'),
                    },
                    { value: 'lancedb', label: t('LanceDB'), help: t('Needs a brok built with LanceDB.') },
                    {
                        value: 'qdrant',
                        label: t('Vector server (Qdrant)'),
                        help: t('A search copy of the vectors on a server you run. Nothing is sent until its address is set below.'),
                    },
                ],
            },
            {
                id: 'server_url',
                key: 'store_server.url',
                virtual: 'store-server',
                kind: 'text',
                format: 'server-url',
                label: t('Server address'),
                help: t('https://host:6333. http:// only for a server on this machine. Kept on this machine, not in brok.yml.'),
                placeholder: 'https://qdrant.example.com:6333',
                requiredWhen: { field: 'store', in: ['qdrant'] },
                visibleWhen: { field: 'store', in: ['qdrant'] },
            },
            {
                id: 'server_key_env',
                key: 'store_server.api_key_env',
                virtual: 'store-server',
                kind: 'env',
                label: t('Variable with the API key (optional)'),
                help: t('The name of an environment variable, not the key itself.'),
                visibleWhen: { field: 'store', in: ['qdrant'] },
            },
            {
                id: 'ann',
                key: 'index.ann',
                kind: 'choice',
                label: t('Approximate vector index'),
                help: t(
                    'For the built-in store only. Large partitions get a graph file next to each segment; smaller ones are searched exactly.',
                ),
                default: 'auto',
                choices: [
                    { value: 'auto', label: t('Automatic') },
                    { value: 'off', label: t('Off: always search exactly') },
                ],
            },
            {
                id: 'ann_threshold',
                key: 'index.ann_threshold',
                kind: 'number',
                label: t('Chunks before the graph is used'),
                help: t('The graph is built by the next index run after a partition passes this size.'),
                default: 100000,
                min: 1000,
                max: 100000000,
                visibleWhen: { field: 'ann', in: ['auto'] },
            },
        ],
    };
}

/** The descriptions that ship with the extension. */
export function builtinForms(t: Translate): FormRegistry {
    const registry = new FormRegistry();
    for (const descriptor of [obsidianLocal(t), obsidianRemote(t), indexSync(t), searchStore(t)]) {
        registry.register(descriptor);
    }
    return registry;
}
