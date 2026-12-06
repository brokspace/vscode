// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { entryText, groupHistory, isHistoryKind, kindOf, PREVIEW } from '../../src/core/history';
import { readHistory, type StoredSession, writeHistory } from '../../src/core/sessions';
import type { ChatTurn } from '../../src/webview-protocol';

const turn = (question: string, kind: ChatTurn['kind'], extra: Partial<ChatTurn> = {}): ChatTurn => ({
    id: `${kind}-${question}`,
    question,
    kind,
    answer: 'an answer',
    sources: [],
    done: true,
    ...extra,
});
const session = (id: string, title: string, turns: ChatTurn[], updatedAt = 1): StoredSession => ({ id, title, updatedAt, turns });

describe('History kinds', () => {
    it('lists questions, reviews and Quick Skills as questions, searches as searches, notes as memories', () => {
        assert.equal(kindOf({ kind: 'ask' }), 'question');
        assert.equal(kindOf({ kind: 'review' }), 'question');
        assert.equal(kindOf({ kind: 'skill' }), 'question');
        assert.equal(kindOf({ kind: 'search' }), 'search');
        assert.equal(kindOf({ kind: 'remember' }), 'memory');
    });

    it('leaves out the level commands and kinds it does not know', () => {
        assert.equal(kindOf({ kind: 'level' }), undefined);
        assert.equal(kindOf({ kind: 'from-the-future' as ChatTurn['kind'] }), undefined);
    });

    it('treats a turn stored without a kind as a question', () => {
        assert.equal(kindOf({} as ChatTurn), 'question');
    });

    it('knows its three kinds', () => {
        assert.ok(isHistoryKind('search'));
        assert.ok(!isHistoryKind('level'));
        assert.ok(!isHistoryKind(undefined));
    });

    it('shows the words typed, without the command that routed them', () => {
        assert.equal(entryText(turn('/search where is auth', 'search')), 'where is auth');
        assert.equal(entryText(turn('where is auth', 'search')), 'where is auth');
        assert.equal(entryText(turn('/remember orders are idempotent', 'remember')), 'orders are idempotent');
        assert.equal(entryText(turn('/review staged', 'review')), '/review staged');
    });

    it('cuts a long entry to one line', () => {
        const text = entryText(turn(`first\nsecond ${'x'.repeat(300)}`, 'ask'));
        assert.ok(!text.includes('\n'));
        assert.ok(text.length <= 140);
    });
});

describe('History by session', () => {
    const all = [
        session(
            'a',
            'Auth flow',
            [turn('how does auth work', 'ask'), turn('check_session', 'search'), turn('/remember sessions expire in 1h', 'remember')],
            3,
        ),
        session('b', 'Billing', [turn('where is invoice total', 'ask')], 2),
        session('c', 'parseConfig', [turn('parseConfig', 'search'), turn('loader', 'search')], 1),
    ];

    it('groups the entries of each session and counts them by kind', () => {
        const view = groupHistory(all);
        assert.equal(view.total, 3);
        assert.deepEqual(view.counts, { question: 2, search: 3, memory: 1 });
        assert.deepEqual(
            view.groups.map((group) => group.id),
            ['a', 'b', 'c'],
        );
        assert.deepEqual(view.groups[0]?.counts, { question: 1, search: 1, memory: 1 });
        assert.deepEqual(
            view.groups[0]?.entries.map((entry) => entry.kind),
            ['question', 'search', 'memory'],
        );
    });

    it('filters by kind: only the sessions that hold it, with only its entries', () => {
        const view = groupHistory(all, '', 'search');
        assert.deepEqual(
            view.groups.map((group) => group.id),
            ['a', 'c'],
        );
        assert.deepEqual(view.groups[0]?.entries, [{ kind: 'search', text: 'check_session' }]);
        // what the whole session holds does not depend on the filter
        assert.deepEqual(view.groups[0]?.counts, { question: 1, search: 1, memory: 1 });
        assert.equal(view.total, 3);
        assert.deepEqual(
            groupHistory(all, '', 'memory').groups.map((group) => group.id),
            ['a'],
        );
    });

    it('keeps the counts of the kinds when one is chosen, so the filter can still show them', () => {
        assert.deepEqual(groupHistory(all, '', 'memory').counts, { question: 2, search: 3, memory: 1 });
    });

    it('searches the words of the whole session, then filters', () => {
        assert.deepEqual(
            groupHistory(all, 'invoice').groups.map((group) => group.id),
            ['b'],
        );
        assert.deepEqual(groupHistory(all, 'invoice', 'search').groups, []);
        assert.equal(groupHistory(all, 'invoice', 'search').total, 3);
    });

    it('lists the first entries and says how many more there are', () => {
        const many = session(
            'm',
            'Many',
            Array.from({ length: PREVIEW + 2 }, (_, i) => turn(`question ${i}`, 'ask')),
        );
        const group = groupHistory([many]).groups[0];
        assert.equal(group?.entries.length, PREVIEW);
        assert.equal(group?.more, 2);
    });

    it('does not list the level commands', () => {
        const view = groupHistory([session('l', 'Levels', [turn('/level copilot', 'level'), turn('how', 'ask')])]);
        assert.deepEqual(
            view.groups[0]?.entries.map((entry) => entry.text),
            ['how'],
        );
        assert.deepEqual(view.counts, { question: 1, search: 0, memory: 0 });
    });

    it('is empty for no history', () => {
        assert.deepEqual(groupHistory([]), { total: 0, counts: { question: 0, search: 0, memory: 0 }, groups: [] });
    });
});

describe('History saved by 0.12', () => {
    // Exactly what workspaceState held before searches and questions shared one history: version 1, no route, no excerpts.
    const stored = {
        version: 1,
        sessions: [
            {
                id: 'old',
                title: 'How are sessions checked',
                updatedAt: 1_765_000_000_000,
                turns: [
                    {
                        id: '1',
                        question: 'how are sessions checked?',
                        kind: 'ask',
                        answer: 'In src/auth.',
                        sources: [{ path: 'src/auth.py', start_line: 1, end_line: 2 }],
                        done: true,
                    },
                    {
                        id: '2',
                        question: '/search check_session',
                        kind: 'search',
                        answer: 'Found in the index:',
                        sources: [],
                        local: true,
                        done: true,
                    },
                    {
                        id: '3',
                        question: '/remember sessions live one hour',
                        kind: 'remember',
                        answer: 'Remembered: sessions live one hour',
                        sources: [],
                        local: true,
                        done: true,
                    },
                ],
            },
        ],
    };

    it('stays visible, grouped by kind, without being rewritten', () => {
        const sessions = readHistory(JSON.parse(JSON.stringify(stored)));
        assert.equal(sessions.length, 1);
        const view = groupHistory(sessions);
        assert.deepEqual(view.counts, { question: 1, search: 1, memory: 1 });
        assert.deepEqual(view.groups[0]?.entries, [
            { kind: 'question', text: 'how are sessions checked?' },
            { kind: 'search', text: 'check_session' },
            { kind: 'memory', text: 'sessions live one hour' },
        ]);
        assert.deepEqual(writeHistory(sessions), stored);
    });
});
