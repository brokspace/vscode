// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * The History tab: the saved sessions of the Assistant, each with what was
 * asked, searched and remembered in it. Pure logic; the sessions themselves
 * (and how they are stored) are in `sessions.ts`. Nothing here changes what
 * is stored: sessions saved before searches and questions shared one history
 * are read the same way, so they stay visible.
 */

import type { ChatTurn } from '../webview-protocol';
import { type StoredSession, search as searchSessions } from './sessions';
import { oneLine } from './text';

/** What a History entry is: a question to the LLM, a search of the index, or a note saved to memory. */
export type HistoryKind = 'question' | 'search' | 'memory';

export const HISTORY_KINDS: readonly HistoryKind[] = ['question', 'search', 'memory'];

export function isHistoryKind(value: unknown): value is HistoryKind {
    return typeof value === 'string' && (HISTORY_KINDS as readonly string[]).includes(value);
}

/** The kind of a turn; `undefined` for what History does not list (the `/level` commands). */
export function kindOf(turn: Pick<ChatTurn, 'kind'>): HistoryKind | undefined {
    switch (turn.kind) {
        case 'search':
            return 'search';
        case 'remember':
            return 'memory';
        case 'level':
            return undefined;
        case 'ask':
        case 'review':
        case 'skill':
        case undefined:
            return 'question';
        default:
            return undefined;
    }
}

/** What a turn says in History: the words typed, without the command that routed them. */
export function entryText(turn: Pick<ChatTurn, 'question' | 'kind'>): string {
    const typed = turn.question.trim();
    const bare =
        turn.kind === 'search'
            ? typed.replace(/^\/search\s+/i, '')
            : turn.kind === 'remember'
              ? typed.replace(/^\/remember\s+/i, '')
              : typed;
    return oneLine(bare, 140);
}

export interface HistoryEntry {
    kind: HistoryKind;
    text: string;
}

export type KindCounts = Record<HistoryKind, number>;

export interface HistoryGroup {
    id: string;
    title: string;
    updatedAt: number;
    /** What the whole session holds, whatever the filter. */
    counts: KindCounts;
    /** The first entries (of the filtered kind, if one is chosen). */
    entries: HistoryEntry[];
    /** Entries not listed in `entries`. */
    more: number;
}

export interface HistoryView {
    /** Saved sessions, whatever the search and filter. */
    total: number;
    /** Entries of each kind in the sessions the search matches, for the filter. */
    counts: KindCounts;
    groups: HistoryGroup[];
}

/** Entries listed under a session before "and N more". */
export const PREVIEW = 3;

function emptyCounts(): KindCounts {
    return { question: 0, search: 0, memory: 0 };
}

function countKinds(session: StoredSession): KindCounts {
    const counts = emptyCounts();
    for (const turn of session.turns) {
        const kind = kindOf(turn);
        if (kind) {
            counts[kind]++;
        }
    }
    return counts;
}

/**
 * The sessions to list, newest first, for a search and a kind: sessions that
 * hold the kind (all of them without one), each with its first entries.
 */
export function groupHistory(sessions: StoredSession[], query = '', kind?: HistoryKind): HistoryView {
    const matching = searchSessions(sessions, query);
    const counts = emptyCounts();
    const groups: HistoryGroup[] = [];
    for (const session of matching) {
        const own = countKinds(session);
        for (const name of HISTORY_KINDS) {
            counts[name] += own[name];
        }
        const entries = session.turns.flatMap((turn): HistoryEntry[] => {
            const turnKind = kindOf(turn);
            return turnKind && (!kind || turnKind === kind) ? [{ kind: turnKind, text: entryText(turn) }] : [];
        });
        if (kind && !entries.length) {
            continue;
        }
        groups.push({
            id: session.id,
            title: session.title,
            updatedAt: session.updatedAt,
            counts: own,
            entries: entries.slice(0, PREVIEW),
            more: Math.max(0, entries.length - PREVIEW),
        });
    }
    return { total: sessions.length, counts, groups };
}
