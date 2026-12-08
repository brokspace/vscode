// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as React from 'react';
import { HISTORY_KINDS, type HistoryKind, type HistoryView } from '../src/core/history';
import { codicon, type Host, t } from './host';

type Sessions = HistoryView & { enabled: boolean };

const ICONS: Record<HistoryKind, string> = { question: 'comment-discussion', search: 'search', memory: 'library' };

/** The words for one kind, with `n` of them: "1 question", "3 searches". */
function count(kind: HistoryKind, n: number): string {
    switch (kind) {
        case 'question':
            return n === 1 ? t('1 question') : t('{0} questions', n);
        case 'search':
            return n === 1 ? t('1 search') : t('{0} searches', n);
        case 'memory':
            return n === 1 ? t('1 memory') : t('{0} memories', n);
    }
}

/**
 * Everything done in the Assistant in this workspace, by session: questions,
 * searches and memories. Filter by kind, search the words, open, rename, delete.
 */
export function HistoryApp({ host, active, onOpened }: { host: Host; active: boolean; onOpened: () => void }): React.ReactElement {
    const [query, setQuery] = React.useState('');
    const [kind, setKind] = React.useState<HistoryKind | undefined>();
    const [data, setData] = React.useState<Sessions | undefined>();
    const [error, setError] = React.useState<string | undefined>();

    // Only the newest request is shown: an answer to words typed before can arrive later.
    const newest = React.useRef(0);
    const load = React.useCallback(async () => {
        const mine = ++newest.current;
        try {
            const result = await host.rpc<Sessions>('sessions', query, kind);
            if (mine === newest.current) {
                setData(result);
                setError(undefined);
            }
        } catch (failure) {
            if (mine === newest.current) {
                setError(failure instanceof Error ? failure.message : String(failure));
            }
        }
    }, [host, query, kind]);

    React.useEffect(() => {
        if (active) {
            void load();
        }
    }, [active, load]);

    const search = React.useRef<HTMLInputElement>(null);

    const act = async (method: string, id?: string) => {
        const opener = document.activeElement as HTMLElement | null;
        const done = await host.rpc<boolean>(method, id);
        if (done && method === 'openSession') {
            onOpened();
        }
        await load();
        if (method !== 'openSession') {
            // A dialog or input box took the focus: give it back, or to the search box when the button is gone.
            requestAnimationFrame(() => (opener?.isConnected ? opener : search.current)?.focus());
        }
    };

    const kinds: { id: HistoryKind | undefined; label: string; n: number }[] = [
        { id: undefined, label: t('All'), n: data ? data.counts.question + data.counts.search + data.counts.memory : 0 },
        { id: 'question', label: t('Questions'), n: data?.counts.question ?? 0 },
        { id: 'search', label: t('Searches'), n: data?.counts.search ?? 0 },
        { id: 'memory', label: t('Memories'), n: data?.counts.memory ?? 0 },
    ];

    return (
        <div className="bk-history">
            <div className="bk-history-tools">
                <input
                    ref={search}
                    type="search"
                    className="theia-input bk-text"
                    value={query}
                    placeholder={t('Search history')}
                    aria-label={t('Search history')}
                    onChange={(event) => setQuery(event.target.value)}
                />
                {!!data?.total && (
                    <button type="button" className="bk-button" onClick={() => void act('clearSessions')}>
                        {t('Clear history')}
                    </button>
                )}
            </div>
            <div className="bk-history-kinds" role="group" aria-label={t('Filter by kind')}>
                {kinds.map((item) => (
                    <button
                        key={item.id ?? 'all'}
                        type="button"
                        aria-pressed={kind === item.id}
                        aria-label={t('{0}: {1}', item.label, item.n)}
                        className={`bk-history-kind ${kind === item.id ? 'bk-history-kind-on' : ''}`}
                        onClick={() => setKind(item.id)}
                    >
                        {item.id && <span className={codicon(ICONS[item.id])} aria-hidden="true" />}
                        {item.label}
                        <span className="bk-history-kind-count">{item.n}</span>
                    </button>
                ))}
            </div>
            {data && !data.enabled && (
                <p className="bk-history-note">
                    {t(
                        'Saving history is off (brokspace.chat.saveSessions or memory.sessions), so new questions and searches are not kept. Saved ones stay until you delete them.',
                    )}
                </p>
            )}
            {error && <p className="bk-history-note">{error}</p>}
            {data && !data.groups.length && (
                <p className="bk-history-note">
                    {data.total ? t('Nothing in the history matches.') : t('Nothing in the history yet. Ask or search in the Assistant.')}
                </p>
            )}
            <ul className="bk-history-list">
                {data?.groups.map((group) => (
                    <li key={group.id} className="bk-history-item">
                        <button type="button" className="bk-history-open" onClick={() => void act('openSession', group.id)}>
                            <span className="bk-history-title">{group.title}</span>
                            <span className="bk-history-meta">
                                {new Date(group.updatedAt).toLocaleString(window.__BROKSPACE__.language)}
                                {HISTORY_KINDS.filter((name) => group.counts[name]).map((name) => (
                                    <span key={name} className="bk-history-count">
                                        <span className={codicon(ICONS[name])} aria-hidden="true" /> {count(name, group.counts[name])}
                                    </span>
                                ))}
                            </span>
                            {group.entries.length > 0 && (
                                <span className="bk-history-entries">
                                    {group.entries.map((entry, index) => (
                                        // biome-ignore lint/suspicious/noArrayIndexKey: a session may ask the same thing twice.
                                        <span key={index} className="bk-history-entry">
                                            <span className={codicon(ICONS[entry.kind])} aria-hidden="true" />
                                            <span className="bk-history-entry-text">{entry.text}</span>
                                        </span>
                                    ))}
                                    {group.more > 0 && <span className="bk-history-more">{t('and {0} more', group.more)}</span>}
                                </span>
                            )}
                        </button>
                        <button
                            type="button"
                            className={`bk-icon-button ${codicon('edit')}`}
                            title={t('Rename')}
                            aria-label={`${t('Rename')}: ${group.title}`}
                            onClick={() => void act('renameSession', group.id)}
                        />
                        <button
                            type="button"
                            className={`bk-icon-button ${codicon('trash')}`}
                            title={t('Delete')}
                            aria-label={`${t('Delete')}: ${group.title}`}
                            onClick={() => void act('deleteSession', group.id)}
                        />
                    </li>
                ))}
            </ul>
        </div>
    );
}
