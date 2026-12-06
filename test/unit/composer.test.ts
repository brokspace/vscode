// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    chooseRoute,
    isCommand,
    isRoute,
    matchSlash,
    parseLocalCommand,
    ROUTES,
    type SlashEntry,
    stepHistory,
    suggestionNote,
} from '../../src/core/composer';
import { parseRequest } from '../../src/core/text';

const entries: SlashEntry[] = [
    { insert: '/review', args: false },
    { insert: '/review staged', args: false },
    { insert: '/review base ', args: true },
    { insert: '/search ', args: true },
    { insert: '/remember ', args: true },
    { insert: '/skill ', args: true },
];
const inserts = (draft: string) => matchSlash(entries, draft).map((entry) => entry.insert);

describe('slash commands in the composer', () => {
    it('offers every command for a lone slash and narrows as you type', () => {
        assert.equal(inserts('/').length, entries.length);
        assert.deepEqual(inserts('/re'), ['/review', '/review staged', '/review base ', '/remember ']);
        assert.deepEqual(inserts('/REV'), ['/review', '/review staged', '/review base ']);
        assert.deepEqual(inserts('/review s'), ['/review staged']);
    });

    it('offers nothing for ordinary text, multiline text or arguments already typed', () => {
        assert.deepEqual(inserts('how do I review'), []);
        assert.deepEqual(inserts('/search\nmore'), []);
        assert.deepEqual(inserts('/search where is auth'), []);
        assert.deepEqual(inserts(''), []);
    });

    it('lets Enter send a complete command that takes no arguments, but keeps completing one that does', () => {
        assert.deepEqual(inserts('/review staged'), []);
        assert.deepEqual(inserts('/review'), ['/review staged', '/review base ']);
        assert.deepEqual(inserts('/search'), ['/search ']);
    });

    it('parses /search and /remember without touching the existing commands', () => {
        assert.deepEqual(parseLocalCommand('/search where do we validate tokens'), {
            command: 'search',
            argument: 'where do we validate tokens',
        });
        assert.deepEqual(parseLocalCommand('/Remember  Orders are idempotent '), {
            command: 'remember',
            argument: 'Orders are idempotent',
        });
        assert.deepEqual(parseLocalCommand('/search'), { command: 'search', argument: '' });
        for (const text of ['/review', '/review staged', '/skill x y', 'search the code', '/searching']) {
            assert.equal(parseLocalCommand(text), undefined, text);
        }
        assert.deepEqual(parseRequest('/review staged'), { kind: 'review', staged: true });
        assert.deepEqual(parseRequest('/skill code-review the diff'), { kind: 'skill', name: 'code-review', input: 'the diff' });
        assert.equal(parseRequest('how does it work').kind, 'ask');
    });

    it('walks the earlier prompts and stops at both ends', () => {
        const prompts = ['one', 'two', 'three'];
        assert.equal(stepHistory(prompts, 3, 'up'), 2);
        assert.equal(stepHistory(prompts, 0, 'up'), 0);
        assert.equal(stepHistory(prompts, 2, 'down'), 3);
        assert.equal(stepHistory(prompts, 3, 'down'), 3);
    });
});

describe('what the popup says besides the suggestions', () => {
    const skills = [{ name: 'tdd' }];
    const note = (draft: string, more: { skills?: { name: string }[]; skillsFailed?: boolean; matches?: number } = {}) =>
        suggestionNote({
            draft,
            commands: entries,
            matches: more.matches ?? matchSlash(entries, draft).length,
            skills: 'skills' in more ? more.skills : skills,
            skillsFailed: more.skillsFailed ?? false,
        });

    it('says when nothing matches', () => {
        assert.equal(note('/nothing'), 'no-command');
        assert.equal(note('see @nothing', { matches: 0 }), 'no-source');
        assert.equal(note('/skill zz', { matches: 0 }), 'no-skill');
        assert.equal(note('/skill ', { skills: [], matches: 0 }), 'no-skill');
    });

    it('says while the skills load, and when they cannot', () => {
        assert.equal(note('/skill t', { skills: undefined }), 'skills-loading');
        assert.equal(note('/skill t', { skills: undefined, skillsFailed: true }), 'skills-failed');
    });

    it('says what to type after a command that needs it', () => {
        assert.equal(note('/search '), 'words');
        assert.equal(note('/Remember '), 'text');
        assert.equal(note('/review base '), 'ref');
        assert.equal(note('/skill tdd '), 'task');
    });

    it('stays quiet for ordinary text and for commands ready to send', () => {
        for (const draft of [
            '',
            'how does it work',
            'mail a@b',
            '/review',
            '/review staged',
            '/search auth',
            '/skill tdd the tests',
            '/a\nb',
        ]) {
            assert.equal(note(draft), undefined, JSON.stringify(draft));
        }
    });
});

describe('routes', () => {
    it('lets the Assistant search a few words and an identifier', () => {
        for (const text of [
            'parseConfig',
            'check_session',
            'src/auth/session.ts',
            'auth middleware',
            'invoice total',
            'Config::load',
            'tratamento de erros',
        ]) {
            assert.equal(chooseRoute(text, true), 'search', text);
        }
    });

    it('searches a single word even when it looks like a question word', () => {
        for (const text of ['list.append', 'list/index.ts', 'is.valid', 'has-error', 'tell.py', 'Can.java', 'help', 'write', 'canção']) {
            assert.equal(chooseRoute(text, true), 'search', text);
        }
        // Only a question word at the start of a longer message asks, and never inside a file name or another word.
        assert.equal(chooseRoute('tell.py handles retries', true), 'search');
        assert.equal(chooseRoute('canção de ninar', true), 'search');
        assert.equal(chooseRoute("what's the retry policy", true), 'ask');
        assert.equal(chooseRoute('can we retry', true), 'ask');
        assert.equal(chooseRoute('list the endpoints', true), 'ask');
        assert.equal(chooseRoute('parseConfig?', true), 'ask');
    });

    it('lets the Assistant ask a question or a longer sentence', () => {
        for (const text of [
            'where do we validate tokens',
            'how does the refresh flow work?',
            'validate tokens?',
            'explain src/auth',
            'show me src/auth/session.ts',
            'what changed recently and why',
            'como funciona o fluxo de refresh',
            'onde validamos os tokens',
            'why is the invoice total rounded down here',
            'a sentence of five or more words',
            'first line\nsecond line',
        ]) {
            assert.equal(chooseRoute(text, true), 'ask', text);
        }
    });

    it('searches the index when there is no LLM to answer', () => {
        assert.equal(chooseRoute('how does the refresh flow work?', false), 'search');
        assert.equal(chooseRoute('parseConfig', false), 'search');
    });

    it('recognizes the routes', () => {
        assert.deepEqual([...ROUTES], ['auto', 'ask', 'search']);
        assert.ok(isRoute('search'));
        assert.ok(!isRoute('chat'));
        assert.ok(!isRoute(undefined));
    });

    it('leaves the slash commands to themselves', () => {
        for (const text of [
            '/review',
            '/review staged',
            '/skill release-notes now',
            '/search a b',
            '/remember x',
            '/level copilot',
            '/mode default',
        ]) {
            assert.ok(isCommand(text), text);
        }
        for (const text of ['review the code', 'how do I use /search', '/etc/hosts', 'parseConfig']) {
            assert.ok(!isCommand(text), text);
        }
    });
});
