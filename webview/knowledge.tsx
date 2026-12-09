// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as React from 'react';
import { confirmable, dismissible, notificationText } from '../src/core/knowledge';
import type { Decision, DecisionList, Evidence, Memory, Signal } from '../src/core/protocol';
import { codicon, type Host, t } from './host';

/*
 * Engineering Knowledge in Settings > Memory: evidence, decisions and the
 * memory review. Everything here comes from a repository or an agent, so it is
 * drawn as text, never as Markdown or HTML. brok says what is stale, moved or
 * missing; this only names it. Confirm and Dismiss ask the extension, which
 * asks the person in the editor's own windows.
 */

export function statusLabel(status: string): string {
    switch (status) {
        case 'needs-review':
            return t('Needs review');
        case 'stale':
            return t('Stale');
        case 'superseded':
            return t('Superseded');
        default:
            return status;
    }
}

function standingLabel(standing: string): string {
    switch (standing) {
        case 'suggestion':
            return t('Suggestion');
        case 'repository':
            return t('From the repository');
        default:
            return standing;
    }
}

export function knowledgeScope(scope: string): string {
    switch (scope) {
        case 'private':
            return t('Private');
        case 'shared':
            return t('Shared');
        case 'global':
            return t('Global');
        case 'obsidian':
            return 'Obsidian';
        case 'adr':
            return t('ADR file');
        default:
            return scope;
    }
}

/** What asks for caution: nothing for a memory that is confirmed and active. */
export function KnowledgeBadges({ status, standing }: { status?: string; standing?: string }): React.ReactElement {
    return (
        <>
            {status && status !== 'active' && <span className={`bk-badge bk-state bk-state-${status}`}>{statusLabel(status)}</span>}
            {standing && standing !== 'confirmed' && <span className="bk-badge">{standingLabel(standing)}</span>}
        </>
    );
}

const EVIDENCE_ICONS: Record<string, string> = {
    file: 'file-code',
    symbol: 'symbol-method',
    test: 'beaker',
    doc: 'book',
    commit: 'git-commit',
    memory: 'library',
    pr: 'git-pull-request',
};

/** One word for what brok found: missing, moved and changed evidence say so. */
function evidenceState(evidence: Evidence): { state: string; label: string } {
    if (evidence.state === 'unresolved') {
        return { state: 'unresolved', label: t('Missing') };
    }
    if (evidence.state === 'moved') {
        return { state: 'moved', label: t('Moved') };
    }
    if (evidence.changed) {
        return { state: 'changed', label: t('Changed') };
    }
    if (!evidence.state) {
        return { state: 'unchecked', label: t('Not checked') };
    }
    return { state: evidence.state, label: evidence.state === 'resolved' ? t('Found') : evidence.state };
}

function EvidenceList({ host, evidence }: { host: Host; evidence: Evidence[] }): React.ReactElement | null {
    if (!evidence.length) {
        return null;
    }
    return (
        <Block title={t('Evidence')}>
            <ul className="bk-evidence">
                {evidence.map((entry, index) => {
                    const { state, label } = evidenceState(entry);
                    // Only what brok found has a place to open; the extension checks that it is in the workspace.
                    const open = entry.path && entry.state !== 'unresolved' ? entry.path : undefined;
                    const lines = entry.start_line ? `:${entry.start_line}` : '';
                    return (
                        // biome-ignore lint/suspicious/noArrayIndexKey: the same evidence can be listed twice in a file.
                        <li key={index} className={`bk-evidence-item bk-evidence-${state}`}>
                            <span className={codicon(EVIDENCE_ICONS[entry.type] ?? 'references')} aria-hidden="true" />
                            <span className="bk-evidence-main">
                                {open ? (
                                    <button
                                        type="button"
                                        className="bk-link-button bk-evidence-target"
                                        title={t('Open {0}', `${open}${lines}`)}
                                        onClick={() => void host.rpc('openEvidence', open, entry.start_line, entry.end_line)}
                                    >
                                        {entry.target}
                                    </button>
                                ) : (
                                    <span className="bk-evidence-target">{entry.target}</span>
                                )}
                                {entry.state === 'moved' && entry.path && (
                                    <span className="bk-muted-inline">{t('now at {0}', `${entry.path}${lines}`)}</span>
                                )}
                                {entry.detail && <span className="bk-muted-inline">{entry.detail}</span>}
                            </span>
                            <span className={`bk-badge bk-state bk-state-${state}`}>{label}</span>
                        </li>
                    );
                })}
            </ul>
        </Block>
    );
}

function Block({ title, children }: { title: string; children: React.ReactNode }): React.ReactElement {
    return (
        <div className="bk-knowledge-block">
            <div className="bk-knowledge-label">{title}</div>
            {children}
        </div>
    );
}

function Reasons({ signals }: { signals?: Signal[] }): React.ReactElement | null {
    if (!signals?.length) {
        return null;
    }
    return (
        <ul className="bk-reasons">
            {signals.map((signal) => (
                <li key={`${signal.kind} ${signal.evidence ?? ''} ${signal.reason}`}>
                    <span className={codicon('warning')} aria-hidden="true" />
                    <span>
                        {signal.reason}
                        {signal.evidence && <span className="bk-muted-inline"> {signal.evidence}</span>}
                    </span>
                </li>
            ))}
        </ul>
    );
}

function Refs({ title, refs, onPick }: { title: string; refs?: string[]; onPick?: (ref: string) => void }): React.ReactElement | null {
    if (!refs?.length) {
        return null;
    }
    return (
        <Block title={title}>
            <ul className="bk-refs">
                {[...new Set(refs)].map((ref) => (
                    <li key={ref}>
                        {onPick ? (
                            <button type="button" className="bk-link-button" onClick={() => onPick(ref)}>
                                {ref}
                            </button>
                        ) : (
                            <span>{ref}</span>
                        )}
                    </li>
                ))}
            </ul>
        </Block>
    );
}

function Warnings({ warnings }: { warnings?: string[] }): React.ReactElement | null {
    return warnings?.length ? (
        <ul className="bk-reasons">
            {warnings.map((warning) => (
                <li key={warning}>
                    <span className={codicon('warning')} aria-hidden="true" />
                    <span>{warning}</span>
                </li>
            ))}
        </ul>
    ) : null;
}

/** Confirm and Dismiss, when they would say something. Each is asked again by the extension. */
function ReviewButtons({
    host,
    scope,
    id,
    title,
    confirm,
    dismiss,
}: {
    host: Host;
    scope: string;
    id: string;
    title: string;
    confirm: boolean;
    dismiss: boolean;
}): React.ReactElement {
    const [busy, setBusy] = React.useState(false);
    const ask = (method: 'knowledgeConfirm' | 'knowledgeDismiss') => {
        setBusy(true);
        host.rpc(method, scope, id)
            .catch((error: Error) => host.notify('error', notificationText(error.message)))
            .finally(() => setBusy(false));
    };
    return (
        <>
            {confirm && (
                <button
                    type="button"
                    className="theia-button main bk-compact"
                    disabled={busy}
                    aria-label={t('Confirm {0}', title)}
                    onClick={() => ask('knowledgeConfirm')}
                >
                    {t('Confirm…')}
                </button>
            )}
            {dismiss && (
                <button
                    type="button"
                    className="theia-button secondary bk-compact"
                    disabled={busy}
                    aria-label={t('Dismiss what is reported about {0}', title)}
                    onClick={() => ask('knowledgeDismiss')}
                >
                    {t('Dismiss…')}
                </button>
            )}
        </>
    );
}

/** A value of the extension for one question, asked again when `revision` changes. */
function useAsked<T>(ask: () => Promise<T>, revision: unknown): { value?: T; error?: string } {
    const [answer, setAnswer] = React.useState<{ value?: T; error?: string }>({});
    // biome-ignore lint/correctness/useExhaustiveDependencies: `ask` is made on every render; `revision` says when to ask again.
    React.useEffect(() => {
        let current = true;
        ask().then(
            (value) => current && setAnswer({ value }),
            (error: Error) => current && setAnswer({ error: error.message }),
        );
        return () => {
            current = false;
        };
    }, [revision]);
    return answer;
}

/** One memory with its evidence looked up, why it is up for review and its whole text. */
export function MemoryDetail({
    host,
    scope,
    id,
    actions = true,
}: {
    host: Host;
    scope: string;
    id: string;
    /** Off where the row already has the buttons. */
    actions?: boolean;
}): React.ReactElement {
    const { value: memory, error } = useAsked(() => host.rpc<Memory>('knowledgeMemory', scope, id), host.memories);
    if (error) {
        return (
            <div className="bk-knowledge-detail bk-error" role="alert">
                {error}
            </div>
        );
    }
    if (!memory) {
        return <div className="bk-knowledge-detail bk-muted">{t('Loading…')}</div>;
    }
    return (
        <div className="bk-knowledge-detail">
            <Reasons signals={memory.signals} />
            <Warnings warnings={memory.warnings} />
            <EvidenceList host={host} evidence={memory.evidence ?? []} />
            <Refs title={t('Replaces')} refs={memory.supersedes} />
            <Refs title={t('Replaced by')} refs={memory.superseded_by} />
            <Refs title={t('Related')} refs={memory.relates_to} />
            {memory.body.trim() && <div className="bk-knowledge-body">{memory.body}</div>}
            {actions && host.knowledge.review && (
                <div className="bk-knowledge-actions">
                    <ReviewButtons
                        host={host}
                        scope={scope}
                        id={id}
                        title={memory.title}
                        confirm={confirmable(memory)}
                        dismiss={dismissible(memory.signals).length > 0}
                    />
                </div>
            )}
        </div>
    );
}

/** A row that opens: its title says whether it is open. */
export function Disclosure({ open, label, onToggle }: { open: boolean; label: string; onToggle: () => void }): React.ReactElement {
    return (
        <button type="button" className="bk-link-button bk-disclosure" aria-expanded={open} aria-label={label} onClick={onToggle}>
            <span className={codicon(open ? 'chevron-down' : 'chevron-right')} aria-hidden="true" />
            {open ? t('Hide details') : t('Details')}
        </button>
    );
}

/** What brok says may be out of date, and what agents suggested. */
export function ReviewPane({ host }: { host: Host }): React.ReactElement {
    const [open, setOpen] = React.useState<string>();
    const report = host.review;
    const listed = new Set((report?.items ?? []).map((item) => `${item.scope}:${item.id}`));
    const suggestions = host.memories.filter(
        (memory) => memory.standing === 'suggestion' && memory.kind !== 'session' && !listed.has(`${memory.scope}:${memory.id}`),
    );
    const row = (key: string, scope: string, id: string, title: string, badges: React.ReactNode, children?: React.ReactNode) => (
        <li key={key} className="bk-knowledge-row">
            <div className="bk-knowledge-title">{title}</div>
            <div className="bk-memory-meta">
                {badges}
                <span className="bk-badge">{knowledgeScope(scope)}</span>
            </div>
            {children}
            <div className="bk-knowledge-actions">
                <ReviewButtons
                    host={host}
                    scope={scope}
                    id={id}
                    title={title}
                    confirm
                    dismiss={dismissible(report?.items.find((item) => `${item.scope}:${item.id}` === key)?.signals).length > 0}
                />
                <Disclosure
                    open={open === key}
                    label={t('Details of {0}', title)}
                    onToggle={() => setOpen(open === key ? undefined : key)}
                />
            </div>
            {open === key && <MemoryDetail host={host} scope={scope} id={id} actions={false} />}
        </li>
    );
    return (
        <section className="bk-settings-group">
            <div className="bk-group-head">
                <span className="bk-group-title">{t('To review')}</span>
                <span className="bk-spacer" />
                <button
                    type="button"
                    className={`bk-icon-button ${codicon('refresh')}`}
                    title={t('Refresh')}
                    aria-label={t('Refresh')}
                    onClick={() => void host.rpc('reloadMemories')}
                />
            </div>
            {host.reviewError && (
                <div className="bk-error" role="alert">
                    {host.reviewError}
                </div>
            )}
            {!report ? (
                !host.reviewError && <div className="bk-muted">{t('Loading…')}</div>
            ) : (
                <>
                    <div className="bk-muted">
                        {report.items.length
                            ? t('{0} may be out of date, of {1} memories checked.', report.items.length, report.checked)
                            : t('Nothing looks out of date. Memories checked: {0}.', report.checked)}
                        {report.not_checked > 0 && ` ${t('Pieces of evidence brok did not check: {0}.', report.not_checked)}`}
                    </div>
                    <ul className="bk-knowledge-list">
                        {report.items.map((item) =>
                            row(
                                `${item.scope}:${item.id}`,
                                item.scope,
                                item.id,
                                item.title,
                                <KnowledgeBadges status={item.status} standing={item.standing} />,
                                <Reasons signals={item.signals} />,
                            ),
                        )}
                    </ul>
                </>
            )}
            {suggestions.length > 0 && (
                <>
                    <div className="bk-group-title">{t('Suggestions waiting for you')}</div>
                    <div className="bk-muted">{t('Written by an agent. They stay suggestions until you confirm them.')}</div>
                    <ul className="bk-knowledge-list">
                        {suggestions.map((memory) =>
                            row(
                                `${memory.scope}:${memory.id}`,
                                memory.scope,
                                memory.id,
                                memory.title,
                                <KnowledgeBadges status={memory.status} standing={memory.standing} />,
                            ),
                        )}
                    </ul>
                </>
            )}
        </section>
    );
}

function DecisionDetail({
    host,
    decisionRef,
    onPick,
    heading,
}: {
    host: Host;
    decisionRef: string;
    onPick: (ref: string) => void;
    /** For a decision shown on its own, outside the list. */
    heading?: boolean;
}): React.ReactElement {
    const { value: decision, error } = useAsked(() => host.rpc<Decision>('knowledgeDecision', decisionRef), host.memories);
    if (error) {
        return (
            <div className="bk-knowledge-detail bk-error" role="alert">
                {error}
            </div>
        );
    }
    if (!decision) {
        return <div className="bk-knowledge-detail bk-muted">{t('Loading…')}</div>;
    }
    const memory = decision.scope !== 'adr';
    return (
        <div className="bk-knowledge-detail">
            {heading && (
                <>
                    <div className="bk-knowledge-title">{decision.title}</div>
                    <div className="bk-memory-meta">
                        <KnowledgeBadges status={decision.status} standing={decision.standing} />
                        <span className="bk-badge">{knowledgeScope(decision.scope)}</span>
                    </div>
                </>
            )}
            {decision.stated_status && <div className="bk-muted">{t('Written status: {0}', decision.stated_status)}</div>}
            <Reasons signals={decision.signals} />
            <Warnings warnings={decision.warnings} />
            <EvidenceList host={host} evidence={decision.evidence ?? []} />
            <Refs title={t('Replaces')} refs={decision.supersedes} onPick={onPick} />
            <Refs title={t('Replaced by')} refs={decision.superseded_by} onPick={onPick} />
            <Refs title={t('Proposed replacement')} refs={decision.proposed_by} onPick={onPick} />
            <Refs title={t('Related')} refs={[...(decision.relates_to ?? []), ...(decision.related_by ?? [])]} onPick={onPick} />
            <Refs title={t('About the same code')} refs={decision.shares_evidence?.map((other) => other.ref)} onPick={onPick} />
            {decision.body?.trim() && <div className="bk-knowledge-body">{decision.body}</div>}
            <div className="bk-knowledge-actions">
                {memory && host.knowledge.review && (
                    <ReviewButtons
                        host={host}
                        scope={decision.scope}
                        id={decision.id}
                        title={decision.title}
                        confirm={confirmable(decision)}
                        dismiss={dismissible(decision.signals).length > 0}
                    />
                )}
                <button
                    type="button"
                    className="theia-button secondary bk-compact"
                    aria-label={t('Open the file of {0}', decision.title)}
                    onClick={() =>
                        void host
                            .rpc('openDecision', decision.ref)
                            .catch((failed: Error) => host.notify('error', notificationText(failed.message)))
                    }
                >
                    {t('Open file')}
                </button>
            </div>
        </div>
    );
}

/** Why the code is this way: decision memories and ADR files, listed or searched by brok. */
export function DecisionsPane({ host }: { host: Host }): React.ReactElement {
    const [typed, setTyped] = React.useState('');
    const [query, setQuery] = React.useState('');
    const [open, setOpen] = React.useState<string>();
    const [asked, setAsked] = React.useState(0);
    // Asked again when memories change, and on Search and Refresh.
    const revision = React.useMemo(() => ({ memories: host.memories, query, asked }), [host.memories, query, asked]);
    const { value: list, error } = useAsked(() => host.rpc<DecisionList>('knowledgeDecisions', query), revision);
    const decisions = list?.decisions ?? [];
    // A related decision the list does not hold (a search narrowed it) is shown above it.
    const apart = open && list && !decisions.some((decision) => decision.ref === open) ? open : undefined;
    const pick = (ref: string) => {
        setOpen(ref);
        requestAnimationFrame(() => document.querySelector(`[data-decision="${CSS.escape(ref)}"]`)?.scrollIntoView({ block: 'nearest' }));
    };
    return (
        <section className="bk-settings-group">
            <div className="bk-group-head">
                <span className="bk-group-title">{t('Decisions')}</span>
                <span className="bk-spacer" />
                <button
                    type="button"
                    className={`bk-icon-button ${codicon('refresh')}`}
                    title={t('Refresh')}
                    aria-label={t('Refresh')}
                    onClick={() => setAsked(asked + 1)}
                />
            </div>
            <form
                className="bk-knowledge-search"
                onSubmit={(e) => {
                    e.preventDefault();
                    setOpen(undefined);
                    setQuery(typed);
                    setAsked(asked + 1);
                }}
            >
                <input
                    className="theia-input bk-grow"
                    aria-label={t('Search decisions')}
                    placeholder={t('Search decisions')}
                    value={typed}
                    spellCheck={false}
                    onChange={(e) => {
                        setTyped(e.currentTarget.value);
                        // Emptied: the whole list again.
                        if (!e.currentTarget.value) {
                            setQuery('');
                        }
                    }}
                />
                <button type="submit" className="theia-button main bk-compact">
                    {t('Search')}
                </button>
            </form>
            {error && (
                <div className="bk-error" role="alert">
                    {error}
                </div>
            )}
            <Warnings warnings={list?.warnings} />
            {apart && <DecisionDetail key={apart} host={host} decisionRef={apart} onPick={pick} heading />}
            {!list ? (
                !error && <div className="bk-muted">{t('Loading…')}</div>
            ) : decisions.length === 0 ? (
                <div className="bk-muted">
                    {query
                        ? t('No decision matches. brok searches by words, so use the ones the decision uses.')
                        : t('No decisions yet. Save a memory of kind Decision, or add ADR files in docs/adr/.')}
                </div>
            ) : (
                <ul className="bk-knowledge-list">
                    {decisions.map((decision) => (
                        <li key={decision.ref} className="bk-knowledge-row" data-decision={decision.ref}>
                            <div className="bk-knowledge-title">{decision.title}</div>
                            <div className="bk-memory-meta">
                                {/* As for memories: a list knows only what files state, the review what looking found. */}
                                <KnowledgeBadges
                                    status={
                                        host.review?.items.find((item) => `${item.scope}:${item.id}` === decision.ref)?.status ??
                                        decision.status
                                    }
                                    standing={decision.standing}
                                />
                                <span className="bk-badge">{knowledgeScope(decision.scope)}</span>
                                <span className="bk-memory-date">{decision.updated.slice(0, 10)}</span>
                            </div>
                            <div className="bk-knowledge-actions">
                                <Disclosure
                                    open={open === decision.ref}
                                    label={t('Details of {0}', decision.title)}
                                    onToggle={() => setOpen(open === decision.ref ? undefined : decision.ref)}
                                />
                            </div>
                            {open === decision.ref && <DecisionDetail host={host} decisionRef={decision.ref} onPick={pick} />}
                        </li>
                    ))}
                </ul>
            )}
            {list && list.total > decisions.length && (
                <div className="bk-muted">{t('{0} of {1} decisions shown. Search to narrow them.', decisions.length, list.total)}</div>
            )}
        </section>
    );
}
