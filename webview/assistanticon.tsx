// Brokspace for VS Code. SPDX-License-Identifier: MIT

import type * as React from 'react';

/**
 * The Assistant: a speech bubble with sparkles, drawn in the text colour so
 * it follows every theme. The same shape as `media/assistant.svg`.
 */
export function AssistantIcon(): React.ReactElement {
    return (
        <svg className="bk-assistant-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path
                fill="currentColor"
                d="M2.5 4.5A1.5 1.5 0 0 1 4 3h4.5v1H4a.5.5 0 0 0-.5.5v6a.5.5 0 0 0 .5.5h1.5v1.8L7.8 11H12a.5.5 0 0 0 .5-.5V8h1v2.5A1.5 1.5 0 0 1 12 12H8.2l-3.7 2.8V12H4a1.5 1.5 0 0 1-1.5-1.5z"
            />
            <path
                fill="currentColor"
                d="M12 .8l.7 1.9 1.9.7-1.9.7L12 6l-.7-1.9-1.9-.7 1.9-.7zM9 5.6l.4 1 1 .4-1 .4L9 8.4l-.4-1-1-.4 1-.4z"
            />
        </svg>
    );
}
