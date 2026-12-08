// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

// The Assistant uses the full width it is given, from a narrow side bar to an editor tab (#160).
const css = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'webview', 'style.css'), 'utf8');

/** The declarations of every rule for exactly this selector, outside and inside container queries. */
function rules(selector: string): string[] {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [...css.matchAll(new RegExp(`(?:^|[}\\n,])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g'))].map((match) => match[1]);
}

describe('Assistant layout', () => {
    it('caps neither the chat nor its log', () => {
        for (const selector of ['.bk-chat', '.bk-chat-log', '.bk-composer']) {
            for (const body of rules(selector)) {
                assert.doesNotMatch(body, /max-width|margin(-inline)?:\s*[^;]*auto/, `${selector} is capped: ${body}`);
            }
        }
    });

    it('sizes its gutter from the container', () => {
        assert.match(rules('.bk-chat').join(''), /--bk-gutter:\s*clamp\([^;]*cqi/);
        for (const selector of ['.bk-chat-head', '.bk-chat-log', '.bk-composer']) {
            assert.match(rules(selector).join(''), /var\(--bk-gutter\)/, selector);
        }
        assert.match(css, /\.bk-workspace,\s*\.bk-chat\s*\{\s*container-type: inline-size/);
    });

    it('lets code blocks and tables scroll inside themselves only', () => {
        assert.match(rules('.bk-markdown pre').join(''), /overflow-x: auto/);
        const table = rules('.bk-markdown table').join('');
        assert.match(table, /display: block/);
        assert.match(table, /overflow-x: auto/);
        assert.match(table, /max-width: 100%/);
        assert.match(rules('.bk-chat-log').join(''), /overflow-x: hidden/);
        assert.match(rules('.bk-markdown img').join(''), /max-width: 100%/);
    });

    it('adapts the question, header icons and pills at narrow and wide widths', () => {
        assert.match(css, /@container \(max-width: 380px\)\s*\{\s*\.bk-question\s*\{\s*max-width: 100%/);
        assert.match(css, /@container \(min-width: 600px\)\s*\{[^@]*\.bk-chat-actions[^@]*\.bk-composer-bar/);
    });
});
