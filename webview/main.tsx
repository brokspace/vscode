// Brokspace for VS Code. SPDX-License-Identifier: MIT

import { createRoot } from 'react-dom/client';
import { AgentsApp } from './agents';
import { ChatApp } from './chat';
import { IntegrationsApp } from './forms';
import { Host } from './host';
import { SettingsApp } from './settings';
import { UsageApp } from './usage';
import { WorkspaceApp } from './workspace';
import './style.css';

const host = new Host();
document.body.classList.add(`page-${host.boot.page}`);
const root = createRoot(document.getElementById('root') as HTMLElement);
root.render(
    host.boot.page === 'usage' ? (
        <UsageApp host={host} />
    ) : host.boot.page === 'integrations' ? (
        <IntegrationsApp host={host} />
    ) : host.boot.page === 'workspace' ? (
        <WorkspaceApp host={host} />
    ) : host.boot.page === 'agents' ? (
        <AgentsApp host={host} />
    ) : host.boot.page === 'chat' ? (
        <ChatApp host={host} />
    ) : (
        <SettingsApp host={host} />
    ),
);
host.start();
if (host.boot.page === 'workspace') {
    // For the shortcuts of the side bar chat (`brokspace.chatFocused`).
    const focus = (focused: boolean) => host.post({ type: 'focus', focused });
    window.addEventListener('focus', () => focus(true));
    window.addEventListener('blur', () => focus(false));
    if (document.hasFocus()) {
        focus(true);
    }
}
