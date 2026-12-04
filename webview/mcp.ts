// The words for how `brok mcp` reaches the editor.

import type { McpStatus } from '../src/webview-protocol';
import { t } from './host';

export function mcpText(status: McpStatus): string {
    switch (status) {
        case 'offered':
            return t('Offered to the AI of this editor');
        case 'workspace':
            return t('Declared in .vscode/mcp.json');
        case 'off':
            return t('Turned off in the settings');
        case 'unsupported':
            return t('This editor cannot register it');
        case 'waiting':
            return t('Available once the folder is set up');
    }
}
