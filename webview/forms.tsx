// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as React from 'react';
import type { EnvState } from '../src/core/envname';
import { checkEnvName } from '../src/core/envname';
import {
    type ApplyResult,
    type Card,
    type Condition,
    type DiffLine,
    type Field,
    isRequired,
    isVisible,
    type LoadResult,
    matches,
    type Preview,
    type Problem,
    type SyncResult,
    type Values,
    type VaultCheck,
    validate,
} from '../src/core/forms';
import { formatBytes } from '../src/core/sync';
import { codicon, type Host, t } from './host';

type Result<T> = { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; value: T };

const STATE_WORDS: Record<Card['state'], () => string> = {
    unsupported: () => t('Not in this brok'),
    'not-set-up': () => t('Not set up'),
    configured: () => t('Configured'),
    attention: () => t('Needs attention'),
};

const STATE_ICON: Record<Card['state'], string> = {
    unsupported: 'circle-slash',
    'not-set-up': 'circle-outline',
    configured: 'check',
    attention: 'warning',
};

const same = (a: Values, b: Values): boolean => JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------------ the Integrations page

/** The cards of the Integrations view; a card opens its form. */
export function IntegrationsApp({ host }: { host: Host }): React.ReactElement {
    const [cards, setCards] = React.useState<Result<{ ready: boolean; cards: Card[] }>>({ state: 'loading' });
    const [open, setOpen] = React.useState<string | undefined>();
    const inEditor = host.boot.page === 'integrations' && window.innerWidth > 640;
    const load = React.useCallback(() => {
        host.rpc<{ ready: boolean; cards: Card[] }>('forms.list').then(
            (value) => setCards({ state: 'ready', value }),
            (error: Error) => setCards({ state: 'error', error: error.message }),
        );
    }, [host]);
    React.useEffect(() => {
        load();
        return host.on((msg) => {
            if (msg.type === 'forms/open') {
                setOpen(msg.id);
            } else if (msg.type === 'forms/changed' || msg.type === 'state') {
                load();
            }
        });
    }, [host, load]);
    return (
        <div className={`bk-integrations ${inEditor ? 'bk-integrations-wide' : ''}`}>
            {open ? (
                <SmartForm
                    host={host}
                    id={open}
                    onBack={() => {
                        setOpen(undefined);
                        load();
                    }}
                    heading
                />
            ) : (
                <CardList host={host} cards={cards} onOpen={setOpen} />
            )}
        </div>
    );
}

function CardList({
    host,
    cards,
    onOpen,
}: {
    host: Host;
    cards: Result<{ ready: boolean; cards: Card[] }>;
    onOpen: (id: string) => void;
}): React.ReactElement {
    if (cards.state === 'loading') {
        return <p className="bk-muted">{t('Loading…')}</p>;
    }
    if (cards.state === 'error') {
        return (
            <p role="alert" className="bk-field-error">
                {cards.error}
            </p>
        );
    }
    if (!cards.value.ready) {
        return <p className="bk-muted">{t('Open a folder where Brokspace is set up to connect other tools.')}</p>;
    }
    return (
        <>
            <p className="bk-muted bk-int-intro">
                {t(
                    'Connect Brokspace to other tools. Settings are written to brok.yml, and keys never are: only the names of the variables that hold them.',
                )}
            </p>
            <ul className="bk-int-cards" aria-label={t('Integrations')}>
                {cards.value.cards.map((card) => (
                    <li key={card.id}>
                        <button type="button" className={`bk-int-card bk-int-${card.state}`} onClick={() => onOpen(card.id)}>
                            <span className={`bk-int-icon ${codicon(card.icon)}`} aria-hidden="true" />
                            <span className="bk-int-body">
                                <span className="bk-int-title">{card.title}</span>
                                <span className="bk-int-state">
                                    <span className={codicon(STATE_ICON[card.state])} aria-hidden="true" /> {STATE_WORDS[card.state]()}
                                </span>
                                {card.detail && <span className="bk-int-detail">{card.detail}</span>}
                                <span className="bk-int-summary">{card.summary}</span>
                            </span>
                        </button>
                    </li>
                ))}
            </ul>
            <p className="bk-muted bk-int-also">
                {t('AI Models, code agents and linked workspaces are in Settings.')}{' '}
                <button type="button" className="bk-link-button" onClick={() => host.command('brokspace.settings', 'model')}>
                    {t('Open Settings')}
                </button>
            </p>
        </>
    );
}

// ------------------------------------------------------------------ the form

const NOTE_ICON = { info: 'info', warning: 'warning' } as const;

/** One integration's form: reads brok.yml, previews, writes, and says what comes next. */
export function SmartForm({
    host,
    id,
    onBack,
    heading,
}: {
    host: Host;
    id: string;
    onBack?: () => void;
    /** Draw the title and the way back: in a page of its own, not inside Settings. */
    heading?: boolean;
}): React.ReactElement {
    const [data, setData] = React.useState<Result<LoadResult>>({ state: 'loading' });
    const [values, setValues] = React.useState<Values>({});
    const [base, setBase] = React.useState<Values>({});
    const [problems, setProblems] = React.useState<Record<string, string>>({});
    const [summary, setSummary] = React.useState<string | undefined>();
    const [preview, setPreview] = React.useState<Extract<Preview, { ok: true }> | undefined>();
    const [applied, setApplied] = React.useState<(ApplyResult & { ok: true }) | undefined>();
    const [message, setMessage] = React.useState<string | undefined>();
    const [outside, setOutside] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [env, setEnv] = React.useState<Record<string, EnvState>>({});
    const [trust, setTrust] = React.useState<string | undefined>();
    const busyRef = React.useRef(false);
    const hashRef = React.useRef('');
    const dirtyRef = React.useRef(false);

    const take = React.useCallback((result: LoadResult) => {
        hashRef.current = result.load.hash;
        setData({ state: 'ready', value: result });
        setValues(result.load.values);
        setBase(result.load.values);
        setEnv(result.env);
        setTrust(result.trust);
        setOutside(false);
    }, []);

    const load = React.useCallback(
        (quiet = false) => {
            host.rpc<LoadResult>('forms.load', id).then(
                (result) => {
                    if (quiet && (result.load.hash === hashRef.current || dirtyRef.current)) {
                        if (result.load.hash !== hashRef.current) {
                            setOutside(true);
                        }
                        return;
                    }
                    take(result);
                },
                (error: Error) => setData({ state: 'error', error: error.message }),
            );
        },
        [host, id, take],
    );

    React.useEffect(() => {
        load();
        return host.on((msg) => {
            if ((msg.type === 'forms/changed' || msg.type === 'state') && !busyRef.current) {
                load(true);
            }
        });
    }, [host, load]);

    dirtyRef.current = !same(values, base);
    const descriptor = data.state === 'ready' ? data.value.descriptor : undefined;
    const unsupported = data.state === 'ready' ? data.value.load.unsupported : [];

    // The variables named in the form: the editor says whether each is set, never what it holds.
    React.useEffect(() => {
        if (!descriptor) {
            return;
        }
        const names = descriptor.fields
            .filter((field) => field.kind === 'env' && !field.fixedEnv)
            .map((field) => String(values[field.id] ?? '').trim())
            .filter((name) => name && checkEnvName(name) === undefined);
        if (!names.length) {
            return;
        }
        const timer = setTimeout(() => {
            host.rpc<Record<string, EnvState>>('forms.env', names).then(
                (next) => setEnv((was) => ({ ...was, ...next })),
                () => undefined,
            );
        }, 250);
        return () => clearTimeout(timer);
    }, [descriptor, values, host]);

    if (data.state === 'loading') {
        return <p className="bk-muted">{t('Loading…')}</p>;
    }
    if (data.state === 'error') {
        return (
            <div>
                {onBack && <BackButton onBack={onBack} />}
                <p role="alert" className="bk-field-error">
                    {data.error}
                </p>
            </div>
        );
    }
    const form = data.value;
    const desc = form.descriptor;
    const dirty = !same(values, base);

    const set = (field: Field, value: Values[string]): void => {
        setValues((was) => ({ ...was, [field.id]: value }));
        setProblems((was) => {
            const { [field.id]: _gone, ...rest } = was;
            return rest;
        });
        setPreview(undefined);
        setApplied(undefined);
        setMessage(undefined);
        setSummary(undefined);
    };

    const checked = (): Problem[] => validate(desc, values, t, base);

    const review = async (): Promise<void> => {
        setMessage(undefined);
        setApplied(undefined);
        const local = checked();
        if (local.length) {
            showProblems(local);
            return;
        }
        setBusy(true);
        busyRef.current = true;
        try {
            const result = await host.rpc<Preview>('forms.preview', id, values, hashRef.current);
            if (!result.ok) {
                if (result.stale) {
                    setOutside(true);
                    setSummary(t('brok.yml changed outside this form. Reload it before saving.'));
                } else {
                    showProblems(result.problems, result.error);
                }
                return;
            }
            if (result.none) {
                setMessage(t('Nothing to change.'));
                return;
            }
            setProblems({});
            setSummary(undefined);
            setPreview(result);
        } catch (error) {
            setSummary((error as Error).message);
        } finally {
            setBusy(false);
            busyRef.current = false;
        }
    };

    const showProblems = (list: Problem[], error?: string): void => {
        const map: Record<string, string> = {};
        for (const problem of list) {
            map[problem.field] ??= problem.message;
        }
        setProblems(map);
        const count = Object.keys(map).length;
        setSummary(count ? (count === 1 ? t('1 field needs attention.') : t('{0} fields need attention.', count)) : error);
        if (count) {
            const first = desc.fields.find((field) => map[field.id]);
            window.setTimeout(() => document.getElementById(`bk-f-${first?.id}`)?.focus(), 0);
        }
    };

    const save = async (): Promise<void> => {
        setBusy(true);
        busyRef.current = true;
        try {
            const result = await host.rpc<ApplyResult>('forms.apply', id, values, hashRef.current);
            if (!result.ok) {
                setPreview(undefined);
                if (result.stale) {
                    setOutside(true);
                    setSummary(t('brok.yml changed outside this form. Nothing was written. Reload it first.'));
                } else {
                    showProblems(
                        result.problems,
                        result.error
                            ? result.restored
                                ? t('brok refused it, and brok.yml is as it was: {0}', result.error)
                                : result.error
                            : undefined,
                    );
                }
                return;
            }
            setPreview(undefined);
            setApplied(result);
            setTrust(result.trust);
            const fresh = await host.rpc<LoadResult>('forms.load', id);
            take({ ...fresh, trust: result.trust ?? fresh.trust });
        } catch (error) {
            setSummary((error as Error).message);
        } finally {
            setBusy(false);
            busyRef.current = false;
        }
    };

    const undo = async (): Promise<void> => {
        const result = await host.rpc<{ ok: boolean; reason?: string }>('forms.undo');
        setApplied(undefined);
        setPreview(undefined);
        if (result.ok) {
            setMessage(t('brok.yml is back as it was before the last change.'));
            load();
        } else {
            setSummary(
                result.reason === 'changed'
                    ? t('brok.yml changed since this form wrote it, so it was not put back. Open the file to review it.')
                    : t('There is nothing to undo.'),
            );
        }
    };

    const visibleGroups = (desc.groups ?? [{ id: '', label: '' }]).map((group) => ({
        group,
        fields: desc.fields.filter((field) => (field.group ?? desc.groups?.[0]?.id ?? '') === group.id && isVisible(field, values)),
    }));
    const ungrouped = desc.groups ? desc.fields.filter((field) => !field.group && isVisible(field, values)) : [];

    return (
        <form
            className="bk-form"
            noValidate
            onSubmit={(event) => {
                event.preventDefault();
                void review();
            }}
        >
            {heading && (
                <div className="bk-form-head">
                    {onBack && <BackButton onBack={onBack} />}
                    <h2 className="bk-form-title">
                        <span className={codicon(desc.icon)} aria-hidden="true" />
                        <span>{desc.title}</span>
                    </h2>
                    <button
                        type="button"
                        className="bk-icon-button"
                        title={t('Open in an editor tab')}
                        aria-label={t('Open in an editor tab')}
                        onClick={() => host.command('brokspace.openIntegrationsInEditor', id)}
                    >
                        <span className={codicon('link-external')} aria-hidden="true" />
                    </button>
                </div>
            )}
            <p className="bk-muted bk-form-summary">{desc.summary}</p>

            {outside && (
                <div className="bk-banner bk-banner-warning" role="alert">
                    <span className={codicon('warning')} aria-hidden="true" />
                    <span>
                        {dirty
                            ? t('brok.yml changed outside this form. Your edits are kept, but nothing is saved until you reload.')
                            : t('brok.yml changed outside this form.')}
                    </span>
                    <button type="button" className="theia-button secondary bk-compact" onClick={() => load()}>
                        {t('Reload')}
                    </button>
                </div>
            )}

            {desc.widgets?.includes('shard-needed') && !form.shardInstalled && desc.shard && (
                <div className="bk-banner bk-banner-warning">
                    <span className={codicon('warning')} aria-hidden="true" />
                    <span>{t('This needs the {0} shard, which is not installed.', desc.shard.name)}</span>
                    <button
                        type="button"
                        className="theia-button secondary bk-compact"
                        onClick={() =>
                            void host.rpc('forms.installShard', desc.shard?.source).then(
                                () => load(),
                                () => undefined,
                            )
                        }
                    >
                        {t('Install…')}
                    </button>
                </div>
            )}

            {(desc.notes ?? [])
                .filter((note) => matches(note.when as Condition | undefined, values))
                .map((note) => (
                    <p key={note.text} className={`bk-note bk-note-${note.kind}`}>
                        <span className={codicon(NOTE_ICON[note.kind])} aria-hidden="true" /> {note.text}
                    </p>
                ))}

            {trust && <TrustBlock host={host} text={trust} onChecked={setTrust} />}

            {[...visibleGroups, { group: { id: '', label: '' }, fields: ungrouped }].map(({ group, fields }) =>
                fields.length ? (
                    <fieldset className="bk-form-group" key={group.id || 'rest'}>
                        {group.label && <legend>{group.label}</legend>}
                        {fields.map((field) => (
                            <FieldRow
                                key={field.id}
                                host={host}
                                field={field}
                                values={values}
                                problem={problems[field.id]}
                                disabled={unsupported.includes(field.id) || busy}
                                unsupported={unsupported.includes(field.id) ? form.brokVersion : undefined}
                                env={env}
                                onChange={(value) => set(field, value)}
                            />
                        ))}
                    </fieldset>
                ) : null,
            )}

            {desc.widgets?.includes('vault-check') && (
                <VaultWidget host={host} value={String(values.vault ?? '')} readOnly={values.read_only === true} />
            )}
            {desc.widgets?.includes('sync') && (
                <SyncWidget
                    host={host}
                    supported={form.syncSupported !== false}
                    dirty={dirty}
                    configured={matches(desc.configuredWhen, base)}
                />
            )}
            {desc.widgets?.includes('store-status') && form.store && <StoreWidget host={host} form={form} />}

            <div aria-live="polite" className="bk-form-live">
                {summary && (
                    <p role="alert" className="bk-field-error">
                        {summary}
                    </p>
                )}
                {message && <p className="bk-muted">{message}</p>}
            </div>

            {preview ? (
                <PreviewPanel preview={preview} busy={busy} onSave={() => void save()} onBack={() => setPreview(undefined)} />
            ) : (
                <div className="bk-buttons">
                    <button type="submit" className="theia-button" disabled={busy || !dirty || outside}>
                        {t('Review changes')}
                    </button>
                    {dirty && (
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={busy}
                            onClick={() => {
                                setValues(base);
                                setProblems({});
                                setSummary(undefined);
                            }}
                        >
                            {t('Discard')}
                        </button>
                    )}
                    <button type="button" className="theia-button secondary" onClick={() => void host.rpc('forms.openConfig')}>
                        {t('Open brok.yml')}
                    </button>
                </div>
            )}

            {applied && <AppliedPanel host={host} applied={applied} onUndo={() => void undo()} />}
            {!applied && form.load.undo && (
                <p className="bk-muted bk-undo">
                    {t('Last change made here: {0}.', form.load.undo.title)}{' '}
                    <button type="button" className="bk-link-button" onClick={() => void undo()}>
                        {t('Undo')}
                    </button>
                </p>
            )}
        </form>
    );
}

function BackButton({ onBack }: { onBack: () => void }): React.ReactElement {
    return (
        <button type="button" className="bk-icon-button" title={t('All integrations')} aria-label={t('All integrations')} onClick={onBack}>
            <span className={codicon('arrow-left')} aria-hidden="true" />
        </button>
    );
}

// ------------------------------------------------------------------ fields

const ENV_WORDS: Record<EnvState, () => string> = {
    set: () => t('Set in the environment of this editor.'),
    empty: () => t('Exists in the environment of this editor, but is empty.'),
    missing: () => t('Not set in the environment of this editor.'),
};

function FieldRow({
    host,
    field,
    values,
    problem,
    disabled,
    unsupported,
    env,
    onChange,
}: {
    host: Host;
    field: Field;
    values: Values;
    problem?: string;
    disabled: boolean;
    unsupported?: string;
    env: Record<string, EnvState>;
    onChange: (value: Values[string]) => void;
}): React.ReactElement {
    const id = `bk-f-${field.id}`;
    const value = values[field.id];
    const described =
        [field.help ? `${id}-help` : '', problem ? `${id}-err` : '', unsupported !== undefined ? `${id}-old` : '']
            .filter(Boolean)
            .join(' ') || undefined;
    const common = {
        disabled,
        'aria-describedby': described,
        'aria-invalid': problem ? true : undefined,
        'aria-required': isRequired(field, values) || undefined,
    };
    const label = (
        <label htmlFor={id} className="bk-field-label">
            {field.label}
            {isRequired(field, values) && <span className="bk-required"> {t('(required)')}</span>}
        </label>
    );
    let input: React.ReactNode;
    switch (field.kind) {
        case 'boolean':
            input = (
                <label className="bk-check">
                    <input type="checkbox" {...common} checked={value === true} onChange={(event) => onChange(event.target.checked)} />
                    <span>{field.label}</span>
                </label>
            );
            break;
        case 'choice': {
            const choices = field.choices ?? [];
            if (choices.length <= 3) {
                input = (
                    <div role="radiogroup" aria-label={field.label} aria-describedby={described} className="bk-radios" id={id}>
                        {choices.map((choice) => (
                            <label key={choice.value} className="bk-radio">
                                <input
                                    type="radio"
                                    name={id}
                                    value={choice.value}
                                    checked={value === choice.value}
                                    disabled={disabled || (!!choice.disabled && value !== choice.value)}
                                    onChange={() => onChange(choice.value)}
                                />
                                <span>
                                    {choice.label}
                                    {choice.help && <span className="bk-muted bk-radio-help"> {choice.help}</span>}
                                    {choice.disabled && <span className="bk-muted bk-radio-help"> {choice.disabled}</span>}
                                </span>
                            </label>
                        ))}
                    </div>
                );
            } else {
                input = (
                    <select id={id} {...common} value={String(value ?? '')} onChange={(event) => onChange(event.target.value)}>
                        {choices.map((choice) => (
                            <option key={choice.value} value={choice.value} disabled={!!choice.disabled && value !== choice.value}>
                                {choice.label}
                            </option>
                        ))}
                    </select>
                );
            }
            break;
        }
        case 'number':
            input = (
                <input
                    id={id}
                    type="number"
                    {...common}
                    inputMode="numeric"
                    min={field.min}
                    max={field.max}
                    value={value === undefined ? '' : String(value)}
                    onChange={(event) => onChange(event.target.value === '' ? undefined : Number(event.target.value))}
                />
            );
            break;
        case 'list':
            input = (
                <textarea
                    id={id}
                    {...common}
                    rows={3}
                    spellCheck={false}
                    value={Array.isArray(value) ? value.join('\n') : ''}
                    onChange={(event) => onChange(event.target.value.split('\n'))}
                />
            );
            break;
        default:
            input = field.fixedEnv ? (
                <code id={id} className="bk-env-name">
                    {field.fixedEnv}
                </code>
            ) : (
                <div className="bk-input-row">
                    <input
                        id={id}
                        type="text"
                        {...common}
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        placeholder={field.placeholder}
                        value={typeof value === 'string' ? value : ''}
                        onChange={(event) => onChange(event.target.value)}
                    />
                    {field.kind === 'path' && field.pick && (
                        <button
                            type="button"
                            className="theia-button secondary bk-compact"
                            disabled={disabled}
                            onClick={() =>
                                void host.rpc<string | undefined>('forms.pick', field.pick).then(
                                    (picked) => picked && onChange(picked),
                                    () => undefined,
                                )
                            }
                        >
                            {t('Browse…')}
                        </button>
                    )}
                </div>
            );
    }
    const name = field.fixedEnv ?? (field.kind === 'env' && typeof value === 'string' ? value.trim() : '');
    const state = name && checkEnvName(name) === undefined ? env[name] : undefined;
    return (
        <div className="bk-field" data-field={field.id}>
            {field.kind === 'boolean' ? null : field.kind === 'choice' && (field.choices?.length ?? 0) <= 3 ? (
                <span id={`${id}-legend`} className="bk-field-label">
                    {field.label}
                </span>
            ) : (
                label
            )}
            {input}
            {field.kind === 'env' && state !== undefined && (
                <p className={`bk-env bk-env-${state}`}>
                    <span className={codicon(state === 'set' ? 'check' : 'warning')} aria-hidden="true" /> <code>{name}</code>:{' '}
                    {ENV_WORDS[state]()}
                </p>
            )}
            {field.kind === 'env' && state !== undefined && state !== 'set' && (
                <p className="bk-help">
                    {t(
                        'Export it in your shell profile, then restart the editor. brok reads it when it runs; its value is never shown here or stored.',
                    )}
                </p>
            )}
            {field.help && (
                <p id={`${id}-help`} className="bk-help">
                    {field.help}
                </p>
            )}
            {unsupported !== undefined && (
                <p id={`${id}-old`} className="bk-help">
                    {t('Needs a newer brok than {0}.', unsupported)}
                </p>
            )}
            {problem && (
                <p id={`${id}-err`} role="alert" className="bk-field-error">
                    <span className={codicon('error')} aria-hidden="true" /> {problem}
                </p>
            )}
        </div>
    );
}

// ------------------------------------------------------------------ preview, result, trust

function DiffView({ lines }: { lines: DiffLine[] }): React.ReactElement {
    return (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls must be reachable with the keyboard
        <pre className="bk-diff" role="region" tabIndex={0} aria-label={t('Changes to brok.yml')}>
            {lines.map((line, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a diff are never reordered
                <span key={`${index}-${line.kind}`} className={`bk-diff-${line.kind}`}>
                    {line.kind === 'gap' ? '…' : `${line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '} ${line.text}`}
                    {'\n'}
                </span>
            ))}
        </pre>
    );
}

function PreviewPanel({
    preview,
    busy,
    onSave,
    onBack,
}: {
    preview: Extract<Preview, { ok: true }>;
    busy: boolean;
    onSave: () => void;
    onBack: () => void;
}): React.ReactElement {
    return (
        <section className="bk-preview" aria-label={t('Review')}>
            <h3>{t('What will change')}</h3>
            <ul className="bk-changes">
                {preview.changes.map((change) => (
                    <li key={change.field}>
                        <strong>{change.label}</strong>: {change.from ? <s>{change.from}</s> : <em>{t('not set')}</em>} →{' '}
                        {change.to ? <code>{change.to}</code> : <em>{t('not set')}</em>}
                    </li>
                ))}
            </ul>
            <DiffView lines={preview.diff} />
            <details>
                <summary>{t('Commands brok will run')}</summary>
                <pre className="bk-commands">{preview.commands.join('\n')}</pre>
            </details>
            {preview.notes.trust && (
                <p className="bk-note bk-note-info">
                    <span className={codicon('info')} aria-hidden="true" />{' '}
                    {t('brok may ask for your approval after this change (brok trust). The extension never approves for you.')}
                </p>
            )}
            {preview.notes.rebuild && (
                <p className="bk-note bk-note-warning">
                    <span className={codicon('warning')} aria-hidden="true" />{' '}
                    {t('The index is rebuilt by the next index run after this change. Nothing starts until you ask.')}
                </p>
            )}
            <div className="bk-buttons">
                <button type="button" className="theia-button" disabled={busy} onClick={onSave}>
                    {t('Save to brok.yml')}
                </button>
                <button type="button" className="theia-button secondary" disabled={busy} onClick={onBack}>
                    {t('Back to the form')}
                </button>
            </div>
        </section>
    );
}

function AppliedPanel({
    host,
    applied,
    onUndo,
}: {
    host: Host;
    applied: ApplyResult & { ok: true };
    onUndo: () => void;
}): React.ReactElement {
    return (
        <section className="bk-applied" role="status" aria-label={t('Saved')}>
            <p>
                <span className={codicon('check')} aria-hidden="true" /> {t('Saved to brok.yml.')}{' '}
                <button type="button" className="bk-link-button" onClick={onUndo}>
                    {t('Undo')}
                </button>
            </p>
            {applied.diff.length > 0 && (
                <details>
                    <summary>{t('Show what changed')}</summary>
                    <DiffView lines={applied.diff} />
                </details>
            )}
            {applied.notes.rebuild && (
                <p className="bk-note bk-note-warning">
                    <span className={codicon('warning')} aria-hidden="true" /> {t('The index needs a rebuild to use this.')}{' '}
                    <button type="button" className="theia-button secondary bk-compact" onClick={() => void host.rpc('forms.rebuild')}>
                        {t('Rebuild Index…')}
                    </button>
                </p>
            )}
            {applied.running && (
                <p className="bk-note bk-note-info">
                    <span className={codicon('info')} aria-hidden="true" />{' '}
                    {t('brok is running and uses the old settings until it restarts.')}{' '}
                    <button type="button" className="theia-button secondary bk-compact" onClick={() => void host.rpc('forms.restart')}>
                        {t('Restart brok')}
                    </button>
                </p>
            )}
        </section>
    );
}

/** What `brok trust` asks, word for word. The extension shows it and never answers it. */
function TrustBlock({
    host,
    text,
    onChecked,
}: {
    host: Host;
    text: string;
    onChecked: (text: string | undefined) => void;
}): React.ReactElement {
    return (
        <section className="bk-trust" aria-label={t('Waiting for your approval')}>
            <p>
                <span className={codicon('shield')} aria-hidden="true" /> <strong>{t('brok waits for your approval')}</strong>
            </p>
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls must be reachable with the keyboard */}
            <pre className="bk-commands" role="region" aria-label={t('What brok trust asks')} tabIndex={0}>
                {text}
            </pre>
            <p className="bk-help">
                {t(
                    'Nothing is read or written there until you approve it. The extension does not approve for you: run brok trust and answer its question.',
                )}
            </p>
            <div className="bk-buttons">
                <button type="button" className="theia-button secondary bk-compact" onClick={() => void host.rpc('forms.trustTerminal')}>
                    {t('Run brok trust in a terminal')}
                </button>
                <button
                    type="button"
                    className="theia-button secondary bk-compact"
                    onClick={() => void host.rpc<string | undefined>('forms.trust').then(onChecked, () => undefined)}
                >
                    {t('Check again')}
                </button>
            </div>
        </section>
    );
}

// ------------------------------------------------------------------ widgets

function VaultWidget({ host, value, readOnly }: { host: Host; value: string; readOnly: boolean }): React.ReactElement {
    const [check, setCheck] = React.useState<VaultCheck | undefined>();
    // biome-ignore lint/correctness/useExhaustiveDependencies: a new path makes an earlier answer stale
    React.useEffect(() => setCheck(undefined), [value]);
    const line = (ok: boolean, text: string): React.ReactElement => (
        <li>
            <span className={codicon(ok ? 'check' : 'warning')} aria-hidden="true" /> {text}
        </li>
    );
    return (
        <section className="bk-widget">
            <div className="bk-buttons">
                <button
                    type="button"
                    className="theia-button secondary bk-compact"
                    disabled={!value.trim()}
                    onClick={() => void host.rpc<VaultCheck>('forms.vault', value).then(setCheck, () => undefined)}
                >
                    {t('Check the vault')}
                </button>
            </div>
            <div aria-live="polite">
                {check && (
                    <ul className="bk-int-checks">
                        {line(
                            check.exists && check.folder,
                            check.exists && check.folder
                                ? t('The folder exists.')
                                : t('There is no such folder. brok never creates a vault.'),
                        )}
                        {check.exists &&
                            line(
                                check.obsidian,
                                check.obsidian
                                    ? t('It has an .obsidian folder: it is an Obsidian vault.')
                                    : t('It has no .obsidian folder: Obsidian has not opened it yet.'),
                            )}
                        {check.exists &&
                            !readOnly &&
                            line(check.writable, check.writable ? t('brok can write there.') : t('brok cannot write there.'))}
                    </ul>
                )}
            </div>
        </section>
    );
}

const RELATION: Record<string, () => string> = {
    'in-sync': () => t('In sync'),
    'local-ahead': () => t('This machine is ahead'),
    'remote-ahead': () => t('The remote is ahead'),
    diverged: () => t('Both changed'),
    unrelated: () => t('Never synced with this remote'),
    'local-empty': () => t('No local index yet'),
    'remote-empty': () => t('Nothing published yet'),
    unknown: () => t('Not known (an index run holds it)'),
};

function SyncWidget({
    host,
    supported,
    dirty,
    configured,
}: {
    host: Host;
    supported: boolean;
    dirty: boolean;
    configured: boolean;
}): React.ReactElement | null {
    const [status, setStatus] = React.useState<Extract<SyncResult, { kind: 'status' }> | undefined>();
    const [dry, setDry] = React.useState<Extract<SyncResult, { kind: 'dry' }> | undefined>();
    const [lines, setLines] = React.useState<string[]>([]);
    const [running, setRunning] = React.useState<string | undefined>();
    const [error, setError] = React.useState<string | undefined>();
    const [done, setDone] = React.useState<string | undefined>();

    React.useEffect(
        () =>
            host.on((msg) => {
                if (msg.type === 'forms/progress') {
                    setLines((was) => [...was.slice(-40), msg.line]);
                } else if (msg.type === 'forms/changed') {
                    setDry(undefined);
                }
            }),
        [host],
    );

    const run = async (action: string): Promise<void> => {
        setError(undefined);
        setDone(undefined);
        setRunning(action);
        if (!action.endsWith('-dry') && action !== 'status') {
            setLines([]);
        }
        try {
            const result = await host.rpc<SyncResult>('forms.sync', action);
            if (!result.ok) {
                setError(result.message);
            } else if (result.kind === 'status') {
                setStatus(result);
                setDry(undefined);
            } else if (result.kind === 'dry') {
                setDry(result);
            } else {
                setDone(result.text);
                setDry(undefined);
                void run('status');
            }
        } catch (caught) {
            setError((caught as Error).message);
        } finally {
            setRunning(undefined);
        }
    };

    if (!configured) {
        return null;
    }
    if (!supported) {
        return (
            <p className="bk-note bk-note-info">
                <span className={codicon('info')} aria-hidden="true" />{' '}
                {t('Push and pull need a newer brok. The settings above are saved all the same.')}
            </p>
        );
    }
    const idle = running === undefined;
    const direct = (direction: 'push' | 'pull'): boolean => (status ? status[direction] : true);
    return (
        <section className="bk-widget bk-sync" aria-label={t('Sync')}>
            <h3>{t('Sync')}</h3>
            {dirty && <p className="bk-help">{t('Save the settings first: these buttons use what is in brok.yml.')}</p>}
            <div className="bk-buttons">
                <button
                    type="button"
                    className="theia-button secondary bk-compact"
                    disabled={!idle || dirty}
                    onClick={() => void run('status')}
                >
                    {t('Check status')}
                </button>
                {(['push', 'pull'] as const).map((direction) => (
                    <button
                        key={direction}
                        type="button"
                        className="theia-button secondary bk-compact"
                        disabled={!idle || dirty || !direct(direction)}
                        onClick={() => void run(`${direction}-dry`)}
                    >
                        {direction === 'push' ? t('Dry run push') : t('Dry run pull')}
                    </button>
                ))}
            </div>
            <div aria-live="polite">
                {status && (
                    <dl className="bk-sync-status">
                        <dt>{t('State')}</dt>
                        <dd>{RELATION[String(status.status.relation)]?.() ?? String(status.status.relation)}</dd>
                        <dt>{t('Remote')}</dt>
                        <dd>
                            {status.status.remote_generation != null
                                ? t(
                                      'generation {0}, {1} files, {2}',
                                      status.status.remote_generation,
                                      status.status.remote_files ?? 0,
                                      formatBytes(status.status.remote_bytes ?? 0),
                                  )
                                : t('nothing published yet')}
                        </dd>
                        <dt>{t('Here')}</dt>
                        <dd>
                            {status.status.local_files != null
                                ? t('{0} files, {1}', status.status.local_files, formatBytes(status.status.local_bytes ?? 0))
                                : t('not read (brok is writing the index)')}
                        </dd>
                    </dl>
                )}
                {status && <p className="bk-help">{status.status.advice}</p>}
                {status?.status.warnings.map((warning) => (
                    <p key={warning} className="bk-help">
                        {warning}
                    </p>
                ))}
                {dry && (
                    <div className="bk-dry">
                        <p>
                            <strong>{dry.direction === 'push' ? t('Dry run of a push') : t('Dry run of a pull')}</strong>:{' '}
                            {dry.outcome.outcome === 'up-to-date'
                                ? t('already up to date.')
                                : t(
                                      '{0} objects ({1}) would move, {2} are already there.',
                                      dry.outcome.transfer.objects_transferred,
                                      formatBytes(dry.outcome.transfer.bytes_transferred),
                                      dry.outcome.transfer.objects_reused,
                                  )}
                        </p>
                        {dry.outcome.warnings.map((warning) => (
                            <p key={warning} className="bk-help">
                                {warning}
                            </p>
                        ))}
                        {dry.outcome.outcome !== 'up-to-date' && (
                            <div className="bk-buttons">
                                <button
                                    type="button"
                                    className="theia-button bk-compact"
                                    disabled={!idle}
                                    onClick={() => void run(dry.direction)}
                                >
                                    {dry.direction === 'push' ? t('Push now') : t('Pull now')}
                                </button>
                            </div>
                        )}
                    </div>
                )}
                {running && !running.endsWith('-dry') && running !== 'status' && (
                    <div className="bk-buttons">
                        <button
                            type="button"
                            className="theia-button secondary bk-compact"
                            onClick={() => void host.rpc('forms.sync', 'cancel')}
                        >
                            {t('Cancel')}
                        </button>
                    </div>
                )}
                {lines.length > 0 && (
                    // biome-ignore lint/a11y/noNoninteractiveTabindex: a log that scrolls must be reachable with the keyboard
                    <pre className="bk-commands bk-log" role="log" aria-label={t('Progress')} tabIndex={0}>
                        {lines.join('\n')}
                    </pre>
                )}
                {done && (
                    <p role="status">
                        <span className={codicon('check')} aria-hidden="true" /> {done}
                    </p>
                )}
                {error && (
                    <p role="alert" className="bk-field-error">
                        <span className={codicon('error')} aria-hidden="true" /> {error}
                    </p>
                )}
            </div>
        </section>
    );
}

function StoreWidget({ host, form }: { host: Host; form: LoadResult }): React.ReactElement | null {
    const store = form.store;
    const [checks, setChecks] = React.useState<{ status: string; name: string; detail: string; fix?: string }[] | undefined>();
    const [error, setError] = React.useState<string | undefined>();
    const [health, setHealth] = React.useState<{ ok: boolean; text: string } | undefined>();
    const server = store?.server;
    // What identifies the server and its key: asked again when either changes.
    const serverKey = server?.active ? `${server.url} ${server.keyVariable ?? ''}` : undefined;
    // Asking the server takes a moment and a network: only when a server is in use, and when the page opens.
    React.useEffect(() => {
        if (!serverKey) {
            setHealth(undefined);
            return;
        }
        let current = true;
        host.rpc<{ server?: { health?: { reachable: boolean; error?: string; version?: string; points?: number } } }>(
            'forms.storeStatus',
        ).then(
            (answer) => {
                const h = answer.server?.health;
                if (current && h) {
                    setHealth(
                        h.reachable && !h.error
                            ? { ok: true, text: h.version ? t('reachable (Qdrant {0})', h.version) : t('reachable') }
                            : { ok: false, text: h.error ?? t('not reachable') },
                    );
                }
            },
            () => current && setHealth({ ok: false, text: t('brok could not check the server.') }),
        );
        return () => {
            current = false;
        };
    }, [host, serverKey]);
    if (!store) {
        return null;
    }
    const hint = (kind: string): string | undefined =>
        ({
            large: t(
                'Over 100,000 chunks in the built-in store: search compares every vector, so it slows down and uses more memory as it grows.',
            ),
            convert: t(
                'Part of the index was made with LanceDB and is still read as it is. Rebuilding converts it to the built-in store (it embeds again).',
            ),
            'ann-off': t('The approximate vector index is off, so a large partition is searched exactly.'),
            'ann-pending': t('The approximate vector index is on and will be built by the next index run.'),
        })[kind];
    return (
        <section className="bk-widget bk-store" aria-label={t('Search store now')}>
            <h3>{t('In use now')}</h3>
            {store.parts.length === 0 ? (
                <p className="bk-muted">{t('Not indexed yet.')}</p>
            ) : (
                <ul className="bk-store-parts">
                    {store.parts.map((part) => (
                        <li key={`${part.tier}:${part.path}`}>
                            <strong>{part.path === '.' ? t('this workspace') : part.path}</strong>
                            <span className="bk-muted">
                                {' '}
                                {part.backend}, {t('{0} chunks', part.chunks.toLocaleString(host.boot.language))}
                            </span>
                            {part.ann && (
                                <span className="bk-muted bk-store-ann">
                                    {part.ann.active
                                        ? t(
                                              'approximate index in use ({0} graphs, {1}{2})',
                                              part.ann.graphs,
                                              formatBytes(part.ann.bytes),
                                              part.ann.build_recall != null ? t(', recall {0}% when built', part.ann.build_recall) : '',
                                          )
                                        : part.ann.enabled
                                          ? t('exact search (below {0} chunks)', part.ann.threshold.toLocaleString(host.boot.language))
                                          : t('exact search (approximate index off)')}
                                </span>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            <p className="bk-muted">{t('Built with: {0}', store.built.length ? store.built.join(', ') : t('the built-in store only'))}</p>
            {server && (
                <div className="bk-store-server">
                    <p>
                        <strong>{t('Vector server')}</strong> <span className="bk-muted">{server.url}</span>
                        {server.keyVariable && <span className="bk-muted"> {t('(key in {0})', server.keyVariable)}</span>}
                    </p>
                    {!server.active && <p className="bk-muted">{t('Not used: the store is not set to the vector server.')}</p>}
                    {server.active && (
                        <p className="bk-muted">
                            {t(
                                '{0} vectors acknowledged by the server; {1}',
                                server.pointsAcknowledged ?? 0,
                                server.upToDate ? t('up to date') : t('searches use the local index until it is up to date'),
                            )}
                        </p>
                    )}
                    {health && (
                        <p className={health.ok ? 'bk-muted' : 'bk-note bk-note-warning'}>
                            <span className={codicon(health.ok ? 'check' : 'warning')} aria-hidden="true" /> {health.text}
                        </p>
                    )}
                </div>
            )}
            {store.hints.map((kind) => (
                <p key={kind} className="bk-note bk-note-warning">
                    <span className={codicon('warning')} aria-hidden="true" /> {hint(kind)}
                </p>
            ))}
            <div className="bk-buttons">
                <button
                    type="button"
                    className="theia-button secondary bk-compact"
                    onClick={() =>
                        void host.rpc<typeof checks>('forms.storeChecks').then(
                            (list) => (setError(undefined), setChecks(list)),
                            (caught: Error) => setError(caught.message),
                        )
                    }
                >
                    {t('Check the index')}
                </button>
                {server && (
                    <button
                        type="button"
                        className="theia-button secondary bk-compact"
                        onClick={() =>
                            void host.rpc<typeof checks>('forms.storeTest').then(
                                (list) => (setError(undefined), setChecks(list)),
                                (caught: Error) => setError(caught.message),
                            )
                        }
                    >
                        {t('Test connection')}
                    </button>
                )}
                <button type="button" className="theia-button secondary bk-compact" onClick={() => void host.rpc('forms.rebuild')}>
                    {t('Rebuild Index…')}
                </button>
            </div>
            <div aria-live="polite">
                {checks && (
                    <ul className="bk-int-checks">
                        {checks.map((check) => (
                            <li key={check.name}>
                                <span className={codicon(check.status === 'ok' ? 'check' : 'warning')} aria-hidden="true" /> {check.name}:{' '}
                                {check.detail}
                                {check.fix && <span className="bk-muted"> ({check.fix})</span>}
                            </li>
                        ))}
                    </ul>
                )}
                {error && (
                    <p role="alert" className="bk-field-error">
                        {error}
                    </p>
                )}
            </div>
        </section>
    );
}

/** The search store, in Settings > Search: collapsed, so that whoever does not open it sees nothing new. */
export function SearchStoreSection({ host }: { host: Host }): React.ReactElement {
    const [opened, setOpened] = React.useState(false);
    return (
        <details className="bk-store-details" onToggle={(event) => setOpened((event.target as HTMLDetailsElement).open)}>
            <summary>{t('Advanced: search store')}</summary>
            {opened && <SmartForm host={host} id="search-store" />}
        </details>
    );
}
