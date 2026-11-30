// Brokspace for VS Code. SPDX-License-Identifier: MIT OR Apache-2.0

/** The chat composer's pure logic: slash-command matching, local commands and input history. */

export interface SlashEntry {
    /** What the composer gets when the entry is chosen (a trailing space when arguments follow). */
    insert: string;
    /** Whether the command takes arguments after `insert`. */
    args: boolean;
}

/**
 * The entries that complete what was typed. Nothing is suggested for text
 * that is not a command, for a command with arguments already typed, or
 * for a complete command that takes none (Enter must then send it).
 */
export function matchSlash<T extends SlashEntry>(entries: T[], draft: string): T[] {
    if (!draft.startsWith('/') || draft.includes('\n')) {
        return [];
    }
    const typed = draft.toLowerCase();
    return entries.filter((entry) => {
        const insert = entry.insert.toLowerCase();
        return insert.startsWith(typed) && (entry.args || insert.trimEnd() !== typed.trimEnd());
    });
}

/** Commands answered without the LLM, so the chat handles them itself. */
export type LocalCommand = { command: 'search' | 'remember'; argument: string };

export function parseLocalCommand(text: string): LocalCommand | undefined {
    const match = /^\/(search|remember)(?:\s+([\s\S]*))?$/i.exec(text.trim());
    return match ? { command: match[1]?.toLowerCase() as LocalCommand['command'], argument: (match[2] ?? '').trim() } : undefined;
}

/**
 * Walks the prompts sent before (Up goes back, Down forward). `index` is
 * the position in `prompts` (`prompts.length` is the draft being written).
 */
export function stepHistory(prompts: string[], index: number, direction: 'up' | 'down'): number {
    return direction === 'up' ? Math.max(0, index - 1) : Math.min(prompts.length, index + 1);
}

/** A line the popup shows besides, or instead of, suggestions. */
export type SuggestionNote =
    | 'no-command'
    | 'no-source'
    | 'no-skill'
    | 'skills-loading'
    | 'skills-failed'
    | 'words'
    | 'text'
    | 'ref'
    | 'task';

export interface NoteInput {
    draft: string;
    /** The commands of the chat (not the skills). */
    commands: SlashEntry[];
    /** Whether anything is suggested for the draft. */
    matches: number;
    /** `undefined` while they have not arrived. */
    skills: { name: string }[] | undefined;
    skillsFailed: boolean;
}

/** An `@word` at the end of the text: a context source being typed. */
export const CONTEXT_WORD = /(^|\s)@([a-z]*)$/i;

/**
 * Why nothing is suggested, or what to type next. `undefined` for ordinary
 * text and for a command ready to be sent.
 */
export function suggestionNote({ draft, commands, matches, skills, skillsFailed }: NoteInput): SuggestionNote | undefined {
    if (draft.includes('\n')) {
        return undefined;
    }
    if (CONTEXT_WORD.test(draft)) {
        return matches ? undefined : 'no-source';
    }
    if (!draft.startsWith('/')) {
        return undefined;
    }
    const typed = draft.toLowerCase();
    if (typed.startsWith('/skill ')) {
        const rest = draft.slice('/skill '.length);
        const space = rest.indexOf(' ');
        if (space >= 0) {
            return rest.slice(space + 1) ? undefined : 'task';
        }
        if (skillsFailed) {
            return 'skills-failed';
        }
        if (!skills) {
            return 'skills-loading';
        }
        return matches ? undefined : 'no-skill';
    }
    const waiting: [string, SuggestionNote][] = [
        ['/search ', 'words'],
        ['/remember ', 'text'],
        ['/review base ', 'ref'],
    ];
    const next = waiting.find(([insert]) => typed === insert);
    if (next) {
        return next[1];
    }
    if (matches || typed.includes(' ')) {
        return undefined;
    }
    return commands.some((command) => command.insert.trimEnd().toLowerCase() === typed) ? undefined : 'no-command';
}
