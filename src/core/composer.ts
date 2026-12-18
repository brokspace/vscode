// Brokspace for VS Code. SPDX-License-Identifier: MIT

/** The chat composer's pure logic: slash-command matching, local commands, routes and input history. */

import { parseAgentCommand } from './assistant-agents';
import { parseLevelCommand } from './levels';
import { parsePrCommand } from './review';
import { parseRequest } from './text';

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
    | 'agent-task'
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
    if (typed.startsWith('/agent ')) {
        // `/agent +skill +skill task`: Quick Skills first, then what the agent should do.
        const rest = draft.slice('/agent '.length);
        if (!/^(?:\+\S+ )*(?:\+\S*)?$/.test(rest)) {
            return undefined;
        }
        if (!rest.includes('+')) {
            return 'agent-task';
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

/**
 * What one message box does with a message: `auto` lets the Assistant decide,
 * `ask` answers with your LLM from the index, `search` only lists what the
 * index finds, without the LLM.
 */
export type Route = 'auto' | 'ask' | 'search';

export const ROUTES: readonly Route[] = ['auto', 'ask', 'search'];

export function isRoute(value: unknown): value is Route {
    return typeof value === 'string' && (ROUTES as readonly string[]).includes(value);
}

/** Words that open a question or a request for an explanation, in English and Portuguese. */
const ASKING =
    /^(how|what|whats|why|where|when|who|whom|whose|which|can|could|should|would|will|does|do|did|is|are|was|were|has|have|explain|describe|summari[sz]e|tell|walk|help|give|write|list|compare|suggest|show me|como|o que|que|por ?que|onde|quando|quem|qual|quais|quanto|quantos|posso|pode|devo|existe|explique|descreva|resuma|liste|compare|mostre|me diga|me explique|ajude)(?=$|[\s,:'’])/iu;

/**
 * Where an Assistant message goes when the person left the choice to it: a
 * question (a question mark, a question word, or a sentence of five words or
 * more) is answered by the LLM; a few words, or a single word such as an
 * identifier or a file name, are looked up in the index. Without an LLM there
 * is nothing to answer with, so it searches.
 */
export function chooseRoute(text: string, llm: boolean): 'ask' | 'search' {
    const clean = text.trim();
    if (!clean || !llm) {
        return 'search';
    }
    if (clean.includes('\n') || clean.includes('?')) {
        return 'ask';
    }
    const words = clean.split(/\s+/);
    // One word is a name to look up (`list.append`, `tell.py`, `help`), never a question: it is tested before the question words.
    if (words.length === 1) {
        return 'search';
    }
    return ASKING.test(clean) || words.length > 4 ? 'ask' : 'search';
}

/** Whether a message is one of the slash commands (`/review`, `/pr`, `/skill`, `/search`, `/remember`, `/level`, `/agent`, `/agents`), which no route changes. */
export function isCommand(text: string): boolean {
    return (
        parseLocalCommand(text) !== undefined ||
        parseLevelCommand(text) !== undefined ||
        parseAgentCommand(text) !== undefined ||
        parsePrCommand(text) !== undefined ||
        parseRequest(text).kind !== 'ask'
    );
}
