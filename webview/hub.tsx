// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as React from 'react';
import type { ShardDetails, ShardInfo } from '../src/core/protocol';
import {
    canRemove,
    cleanManifest,
    filterShards,
    isBuiltin,
    isEnabled,
    type Permission,
    permissionsOf,
    type ShardPreview,
    sortShards,
} from '../src/core/shards';
import { codicon, type Host, t } from './host';

const STATE_LABELS: Record<ShardInfo['state'], () => string> = {
    enabled: () => t('Enabled'),
    disabled: () => t('Disabled'),
    skills: () => t('Quick Skills only'),
    'missing-binary': () => t('Program missing'),
};

/** One line saying what a shard asks for, in the person's words. */
function permissionText(permission: Permission): string {
    // A bare "." is the workspace folder itself.
    const values = permission.values.map((value) => (value === '.' ? t('the workspace') : value)).join(', ');
    switch (permission.kind) {
        case 'network':
            return t('Uses the network');
        case 'process':
            return t('Runs the programs {0}', values);
        case 'write':
            return t('Writes to {0}', values);
        case 'secrets':
            return t('Reads the secrets {0}', values);
        case 'read':
            return t('Reads {0}', values);
        case 'env':
            return t('Reads the environment variables {0}', values);
        case 'subscribes':
            return t('Listens to {0}', values);
        case 'publishes':
            return t('Publishes to {0}', values);
    }
}

export function Permissions({ manifest }: { manifest: Parameters<typeof permissionsOf>[0] }): React.ReactElement {
    const list = permissionsOf(manifest);
    return (
        <ul className="bk-hub-permissions">
            {list.length === 0 && (
                <li className="bk-hub-permission">
                    <span className={codicon('check')} aria-hidden="true" />
                    <span>{t('Asks for nothing beyond the workspace.')}</span>
                </li>
            )}
            {list.map((permission) => (
                <li key={permission.kind} className={`bk-hub-permission ${permission.notable ? 'bk-hub-permission-notable' : ''}`}>
                    <span className={codicon(permission.notable ? 'warning' : 'circle-small-filled')} aria-hidden="true" />
                    <span>
                        {/* The warning mark and its colour are visual: a screen reader and a high-contrast theme get the word. */}
                        {permission.notable && <span className="bk-sr-only">{t('Warning:')} </span>}
                        {permissionText(permission)}
                    </span>
                </li>
            ))}
        </ul>
    );
}

function previewProblem(reason: Extract<ShardPreview, { ok: false }>['reason']): string {
    switch (reason) {
        case 'empty':
            return '';
        case 'not-a-folder':
            return t('This is not a folder on this machine.');
        case 'no-manifest':
            return t('There is no shard.json in this folder.');
        case 'invalid':
            return t('The shard.json in this folder is not valid: it needs a name and a version.');
    }
}

/** What a shard is, from the folder it would be installed from: shown before anything is installed or run. */
export function PreviewCard({
    preview,
    busy,
    onInstall,
}: {
    preview: Extract<ShardPreview, { ok: true }>;
    busy: string | undefined;
    onInstall: () => void;
}): React.ReactElement {
    return (
        <div className="bk-hub-card bk-hub-preview">
            <div className="bk-hub-card-head">
                <span className={`bk-hub-icon ${codicon('package')}`} aria-hidden="true" />
                <span className="bk-hub-name">{preview.manifest.name}</span>
                <span className="bk-hub-version">{preview.manifest.version}</span>
            </div>
            {preview.manifest.description && <p className="bk-hub-description">{preview.manifest.description}</p>}
            <h3 className="bk-hub-subtitle">{t('It asks for')}</h3>
            <Permissions manifest={preview.manifest} />
            <div className="bk-hub-actions">
                <button type="button" className="bk-button" disabled={!!busy} onClick={onInstall}>
                    {busy === 'install' ? t('Installing…') : t('Install')}
                </button>
            </div>
        </div>
    );
}

/** The facts and permissions of an installed shard; its manifest comes from brok, and is cleaned like any other. */
export function DetailsBody({ detail, fallbackSource }: { detail: ShardDetails; fallbackSource?: string | null }): React.ReactElement {
    const manifest = cleanManifest(detail.manifest);
    const source = detail.source ?? fallbackSource ?? undefined;
    return (
        <>
            <dl className="bk-hub-facts">
                {manifest?.authors?.length ? (
                    <>
                        <dt>{t('Authors')}</dt>
                        <dd>{manifest.authors.join(', ')}</dd>
                    </>
                ) : null}
                {manifest?.license ? (
                    <>
                        <dt>{t('License')}</dt>
                        <dd>{manifest.license}</dd>
                    </>
                ) : null}
                <dt>{t('Source')}</dt>
                <dd>{source === 'builtin' ? t('Built in with brok') : (source ?? t('none'))}</dd>
                {detail.binary && (
                    <>
                        <dt>{t('Program')}</dt>
                        <dd>{detail.binary}</dd>
                    </>
                )}
                {detail.skills.length > 0 && (
                    <>
                        <dt>{t('Quick Skills')}</dt>
                        <dd>{detail.skills.join(', ')}</dd>
                    </>
                )}
            </dl>
            <h3 className="bk-hub-subtitle">{t('Permissions')}</h3>
            {manifest ? <Permissions manifest={manifest} /> : <p className="bk-hub-note">{t('Its shard.json could not be read.')}</p>}
        </>
    );
}

/**
 * The Shard Hub: the shards installed in this workspace, with what each is
 * allowed to do, and a way to install one from a folder. The online catalog
 * is marked as coming soon; this page never goes to the network.
 */
export function HubApp({ host, active }: { host: Host; active: boolean }): React.ReactElement {
    const [, redraw] = React.useReducer((count: number) => count + 1, 0);
    React.useEffect(() => host.on((msg) => msg.type === 'state' && redraw()), [host]);
    // A shard installed, upgraded or removed from a terminal shows up when the tab opens, and what was read of it is read again.
    React.useEffect(() => {
        if (active) {
            setDetails({});
            setOpen(undefined);
            void host.rpc('refresh').catch(() => undefined);
        }
    }, [host, active]);

    const [query, setQuery] = React.useState('');
    const [open, setOpen] = React.useState<string | undefined>();
    const [details, setDetails] = React.useState<Record<string, ShardDetails | string>>({});
    const [busy, setBusy] = React.useState<string | undefined>();
    const [restart, setRestart] = React.useState(false);
    const [announce, setAnnounce] = React.useState('');
    const announced = React.useRef(0);
    const [source, setSource] = React.useState('');
    const [preview, setPreview] = React.useState<ShardPreview | undefined>();

    /** A live region only speaks when its text changes: the same sentence twice in a row is told apart by a trailing space. */
    const say = (text: string) => {
        announced.current += 1;
        setAnnounce(announced.current % 2 ? text : `${text}\u00a0`);
    };

    /** Typing in the field drops the preview of the old path at once: Install only ever installs what the field shows. */
    const changeSource = (value: string) => {
        setSource(value);
        setPreview(undefined);
    };

    const ready = host.state.kind === 'ready' ? host.state.status : undefined;
    const all = sortShards(ready?.shards ?? []);
    const shards = filterShards(all, query);

    // What the shards ask for is read from the folder before anything is installed. Only the newest answer is kept.
    const newest = React.useRef(0);
    React.useEffect(() => {
        const mine = ++newest.current;
        if (!source.trim()) {
            setPreview(undefined);
            return;
        }
        const timer = setTimeout(() => {
            host.rpc<ShardPreview>('previewShard', source)
                .then((result) => mine === newest.current && setPreview(result))
                .catch(() => mine === newest.current && setPreview({ ok: false, source, reason: 'invalid' }));
        }, 250);
        return () => clearTimeout(timer);
    }, [host, source]);

    // A shard that is gone from the list takes its details with it.
    React.useEffect(() => {
        if (open && !all.some((shard) => shard.name === open)) {
            setOpen(undefined);
        }
    }, [all, open]);

    // The details are cached per name and version: an upgrade reads them again.
    const detailKey = (shard: ShardInfo) => `${shard.name}@${shard.version}`;
    const toggle = (shard: ShardInfo) => {
        const next = open === shard.name ? undefined : shard.name;
        const key = detailKey(shard);
        setOpen(next);
        if (next && !details[key]) {
            host.rpc<ShardDetails>('shardInfo', next)
                .then((result) => setDetails((was) => ({ ...was, [key]: result })))
                .catch((failure) => setDetails((was) => ({ ...was, [key]: failure instanceof Error ? failure.message : String(failure) })));
        }
    };

    /** Runs one action; `busy` names it, and what `work` returns (a sentence) is announced to a screen reader. */
    const run = async (key: string, work: () => Promise<string | undefined>) => {
        setBusy(key);
        try {
            const done = await work();
            if (done) {
                say(done);
            }
        } catch (failure) {
            host.notify('error', failure instanceof Error ? failure.message : String(failure));
        } finally {
            setBusy(undefined);
        }
    };

    const setEnabled = (shard: ShardInfo) =>
        run(`toggle:${shard.name}`, async () => {
            // The extension asks before it switches off the shard that ships with brok, and says if it did.
            if ((await host.rpc<boolean>('setShardEnabled', shard.name, !isEnabled(shard))) === false) {
                return undefined;
            }
            setRestart(true);
            return isEnabled(shard) ? t('{0} is disabled.', shard.name) : t('{0} is enabled.', shard.name);
        });

    const remove = (shard: ShardInfo) =>
        run(`remove:${shard.name}`, async () => {
            if (await host.rpc<boolean>('removeShard', shard.name)) {
                setDetails((was) => Object.fromEntries(Object.entries(was).filter(([key]) => key !== detailKey(shard))));
                setRestart(true);
                return t('{0} is removed.', shard.name);
            }
            return undefined;
        });

    const install = () =>
        preview?.ok &&
        run('install', async () => {
            const name = preview.manifest.name;
            if (await host.rpc<boolean>('installShard', preview.source)) {
                changeSource('');
                setRestart(true);
                return t('{0} is installed.', name);
            }
            return undefined;
        });

    const browse = async () => {
        const folder = await host.rpc<string | undefined>('chooseShardFolder');
        if (folder) {
            changeSource(folder);
        }
    };

    return (
        <div className="bk-hub">
            <div className="bk-sr-only" role="status" aria-live="polite">
                {announce}
            </div>

            <section className="bk-hub-section" aria-labelledby="bk-hub-installed">
                <div className="bk-hub-head">
                    <h2 id="bk-hub-installed" className="bk-hub-title">
                        {t('Installed in this workspace')}
                    </h2>
                    {ready && <span className="bk-badge">{all.length}</span>}
                </div>
                <p className="bk-hub-note">{t('Shards are small programs and Quick Skill packs that react to your workspace.')}</p>
                {!ready && <p className="bk-hub-note">{t('Shards are listed once Brokspace is set up in this workspace.')}</p>}
                {restart && (
                    <div className="bk-banner" role="status">
                        <span className={codicon('info')} aria-hidden="true" />
                        <span>{t('Restart Brokspace for this change to take effect.')}</span>
                        <button
                            type="button"
                            className="bk-button bk-button-secondary"
                            onClick={() => {
                                host.command('brokspace.restart');
                                setRestart(false);
                            }}
                        >
                            {t('Restart')}
                        </button>
                    </div>
                )}
                {ready && all.length > 3 && (
                    <input
                        type="search"
                        className="theia-input bk-text bk-hub-filter"
                        value={query}
                        placeholder={t('Filter shards')}
                        aria-label={t('Filter shards')}
                        onChange={(event) => setQuery(event.target.value)}
                    />
                )}
                {ready && all.length === 0 && (
                    <p className="bk-hub-note">{t('No shard is installed yet. Install one from a folder below.')}</p>
                )}
                {ready && all.length > 0 && shards.length === 0 && <p className="bk-hub-note">{t('No installed shard matches.')}</p>}
                <ul className="bk-hub-list">
                    {shards.map((shard) => {
                        const detail = details[detailKey(shard)];
                        const expanded = open === shard.name;
                        return (
                            <li key={shard.name} className="bk-hub-card" data-shard={shard.name}>
                                <div className="bk-hub-card-head">
                                    <span
                                        className={`bk-hub-icon ${codicon(shard.state === 'missing-binary' ? 'warning' : 'extensions')}`}
                                        aria-hidden="true"
                                    />
                                    <span className="bk-hub-name">{shard.name}</span>
                                    <span className="bk-hub-version">{shard.version}</span>
                                </div>
                                <div className="bk-hub-badges">
                                    <span className={`bk-badge ${shard.state === 'enabled' ? 'bk-badge-accent' : ''}`}>
                                        {STATE_LABELS[shard.state]()}
                                    </span>
                                    {isBuiltin(shard) && <span className="bk-badge">{t('Built in')}</span>}
                                </div>
                                {shard.description && <p className="bk-hub-description">{shard.description}</p>}
                                <div className="bk-hub-actions">
                                    <button
                                        type="button"
                                        className="bk-button bk-button-secondary"
                                        aria-label={t('Details of {0}', shard.name)}
                                        aria-expanded={expanded}
                                        aria-controls={expanded ? `bk-hub-details-${shard.name}` : undefined}
                                        onClick={() => toggle(shard)}
                                    >
                                        <span className={codicon(expanded ? 'chevron-down' : 'chevron-right')} aria-hidden="true" />
                                        {t('Details')}
                                    </button>
                                    <button
                                        type="button"
                                        className="bk-button bk-button-secondary"
                                        aria-label={isEnabled(shard) ? t('Disable {0}', shard.name) : t('Enable {0}', shard.name)}
                                        disabled={!!busy}
                                        onClick={() => void setEnabled(shard)}
                                    >
                                        {busy === `toggle:${shard.name}` ? t('Working…') : isEnabled(shard) ? t('Disable') : t('Enable')}
                                    </button>
                                    {canRemove(shard) && (
                                        <button
                                            type="button"
                                            className="bk-button bk-button-secondary"
                                            aria-label={t('Remove {0}', shard.name)}
                                            disabled={!!busy}
                                            onClick={() => void remove(shard)}
                                        >
                                            {busy === `remove:${shard.name}` ? t('Working…') : t('Remove')}
                                        </button>
                                    )}
                                </div>
                                {expanded && (
                                    <div id={`bk-hub-details-${shard.name}`} className="bk-hub-details">
                                        {detail === undefined && <p className="bk-hub-note">{t('Loading…')}</p>}
                                        {typeof detail === 'string' && (
                                            <p className="bk-hub-note" role="alert">
                                                {detail}
                                            </p>
                                        )}
                                        {detail && typeof detail !== 'string' && (
                                            <DetailsBody detail={detail} fallbackSource={shard.source} />
                                        )}
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            </section>

            <section className="bk-hub-section" aria-labelledby="bk-hub-install">
                <h2 id="bk-hub-install" className="bk-hub-title">
                    {t('Install from a folder')}
                </h2>
                <div className="bk-hub-install-row">
                    <input
                        type="text"
                        className="theia-input bk-text"
                        value={source}
                        placeholder={t('Folder with a shard.json')}
                        aria-label={t('Folder with a shard.json')}
                        disabled={!ready}
                        onChange={(event) => changeSource(event.target.value)}
                    />
                    <button
                        type="button"
                        className="bk-button bk-button-secondary"
                        disabled={!ready || !!busy}
                        onClick={() => void browse()}
                    >
                        <span className={codicon('folder-opened')} aria-hidden="true" />
                        {t('Browse…')}
                    </button>
                </div>
                {preview && !preview.ok && previewProblem(preview.reason) && (
                    <p className="bk-hub-note">{previewProblem(preview.reason)}</p>
                )}
                {preview?.ok && <PreviewCard preview={preview} busy={busy} onInstall={() => void install()} />}
            </section>

            <section className="bk-hub-section" aria-labelledby="bk-hub-online">
                <div className="bk-hub-head">
                    <h2 id="bk-hub-online" className="bk-hub-title">
                        {t('Shard Hub catalog')}
                    </h2>
                    <span className="bk-badge bk-badge-accent">{t('Coming soon')}</span>
                </div>
                <div className="bk-hub-card bk-hub-soon">
                    <span className={`bk-hub-icon ${codicon('cloud')}`} aria-hidden="true" />
                    <p className="bk-hub-description">
                        {t(
                            'Browse and install shards published to the Brokspace Shard Hub. It is not available yet, and nothing is fetched from the network.',
                        )}
                    </p>
                </div>
            </section>
        </div>
    );
}
