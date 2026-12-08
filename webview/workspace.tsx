// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as React from 'react';
import { isDiagnostics, type SettingsSection, type ShowOptions } from '../src/webview-protocol';
import { AssistantIcon } from './assistanticon';
import { ChatApp } from './chat';
import { HistoryApp } from './history';
import { codicon, type Host, t } from './host';
import { HubApp } from './hub';
import { SettingsApp } from './settings';

type View = 'chat' | 'history' | 'hub' | 'settings' | 'diagnostics';

const ORDER: View[] = ['chat', 'history', 'hub', 'settings', 'diagnostics'];

/**
 * A tab that fails to draw (a manifest nobody vetted, say) says so in its own panel
 * and leaves the other tabs alone, instead of blanking the whole side bar.
 */
class Contained extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
    override state = { failed: false };

    static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true };
    }

    override render(): React.ReactNode {
        return this.state.failed ? (
            <p className="bk-hub-note" role="alert">
                {t('This tab could not be shown. Switch to another tab and back, or reload the window.')}
            </p>
        ) : (
            this.props.children
        );
    }
}

/** The tab takes the focus: what had it is hidden with its panel. */
function focusTab(id: View): void {
    requestAnimationFrame(() => document.getElementById(`bk-tab-${id}`)?.focus());
}

/**
 * The Brokspace sidebar: the chat and the settings in one place. Both stay
 * mounted, so going to Settings and back keeps the draft, the conversation
 * and its scroll position.
 */
export function WorkspaceApp({ host }: { host: Host }): React.ReactElement {
    const [view, setView] = React.useState<View>('chat');
    const settings = React.useRef<SettingsApp>(null);
    const diagnostics = React.useRef<SettingsApp>(null);
    // Diagnostics mounts the first time it is opened, so that brok config, stats and doctor
    // run only then; `opened` is what it shows first.
    const [opened, setOpened] = React.useState<{ section: SettingsSection; options?: ShowOptions }>();
    React.useEffect(() => {
        if (view === 'diagnostics' && !opened) {
            setOpened({ section: 'diagnostics' });
        }
    }, [view, opened]);
    // Counts the times the chat was asked for, so that it takes the focus each time.
    const [reveals, setReveals] = React.useState(0);
    const showChat = React.useCallback(() => {
        setView('chat');
        setReveals((count) => count + 1);
    }, []);
    const showHistory = React.useCallback(() => {
        setView('history');
        focusTab('history');
    }, []);
    const showHub = React.useCallback(() => {
        setView('hub');
        focusTab('hub');
    }, []);
    React.useEffect(
        () =>
            host.on((msg) => {
                if (msg.type === 'chat/reveal') {
                    showChat();
                } else if (msg.type === 'history/reveal') {
                    showHistory();
                } else if (msg.type === 'hub/reveal') {
                    showHub();
                } else if (msg.type === 'show') {
                    // The page of the tab shows the section itself; this only picks the tab.
                    const next = isDiagnostics(msg.section, msg.options) ? 'diagnostics' : 'settings';
                    if (next === 'diagnostics') {
                        // Not mounted yet, the page would miss this message: it shows it once mounted.
                        setOpened((was) => was ?? { section: msg.section, options: msg.options });
                    }
                    setView(next);
                    focusTab(next);
                }
            }),
        [host, showChat, showHistory, showHub],
    );
    const views: { id: View; label: string; icon: string }[] = [
        { id: 'chat', label: t('Assistant'), icon: 'assistant' },
        { id: 'history', label: t('History'), icon: 'history' },
        { id: 'hub', label: t('Shard Hub'), icon: 'extensions' },
        { id: 'settings', label: t('Settings'), icon: 'settings-gear' },
        { id: 'diagnostics', label: t('Diagnostics'), icon: 'pulse' },
    ];

    const openSettings = React.useCallback((section: SettingsSection = 'overview') => {
        const next = isDiagnostics(section) ? 'diagnostics' : 'settings';
        if (next === 'diagnostics') {
            setOpened((was) => was ?? { section });
        }
        setView(next);
        (next === 'diagnostics' ? diagnostics : settings).current?.showSection(section);
        focusTab(next);
    }, []);

    const onKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            const step = event.key === 'ArrowRight' ? 1 : ORDER.length - 1;
            const next = ORDER[(ORDER.indexOf(view) + step) % ORDER.length] as View;
            setView(next);
            focusTab(next);
            event.preventDefault();
        }
    };

    return (
        <div className="bk-workspace">
            <div className="bk-workspace-nav" role="tablist" aria-label="Brokspace" onKeyDown={onKeyDown}>
                {views.map(({ id, label, icon }) => (
                    <button
                        type="button"
                        key={id}
                        role="tab"
                        id={`bk-tab-${id}`}
                        aria-selected={view === id}
                        aria-controls={`bk-panel-${id}`}
                        tabIndex={view === id ? 0 : -1}
                        title={label}
                        className={`bk-workspace-tab ${view === id ? 'bk-workspace-tab-on' : ''}`}
                        onClick={() => setView(id)}
                    >
                        {icon === 'assistant' ? <AssistantIcon /> : <span className={codicon(icon)} aria-hidden="true" />}
                        {label}
                    </button>
                ))}
            </div>
            <section
                id="bk-panel-chat"
                role="tabpanel"
                aria-labelledby="bk-tab-chat"
                className="bk-workspace-panel"
                hidden={view !== 'chat'}
            >
                <ChatApp host={host} onOpenSettings={openSettings} onOpenHistory={showHistory} reveals={reveals} />
            </section>
            <section
                id="bk-panel-history"
                role="tabpanel"
                aria-labelledby="bk-tab-history"
                className="bk-workspace-panel bk-workspace-scroll"
                hidden={view !== 'history'}
            >
                <HistoryApp host={host} active={view === 'history'} onOpened={showChat} />
            </section>
            <section
                id="bk-panel-hub"
                role="tabpanel"
                aria-labelledby="bk-tab-hub"
                className="bk-workspace-panel bk-workspace-scroll"
                hidden={view !== 'hub'}
            >
                <Contained>
                    <HubApp host={host} active={view === 'hub'} />
                </Contained>
            </section>
            <section
                id="bk-panel-settings"
                role="tabpanel"
                aria-labelledby="bk-tab-settings"
                className="bk-workspace-panel bk-workspace-settings"
                hidden={view !== 'settings'}
            >
                <SettingsApp host={host} ref={settings} scope="settings" />
            </section>
            <section
                id="bk-panel-diagnostics"
                role="tabpanel"
                aria-labelledby="bk-tab-diagnostics"
                className="bk-workspace-panel bk-workspace-settings"
                hidden={view !== 'diagnostics'}
            >
                {opened && (
                    <SettingsApp host={host} ref={diagnostics} scope="diagnostics" active={view === 'diagnostics'} initial={opened} />
                )}
            </section>
        </div>
    );
}
