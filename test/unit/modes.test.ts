// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { Brok } from '../../src/core/brok';
import { matchSlash, parseLocalCommand } from '../../src/core/composer';
import {
    FOCUSES,
    MODE_BROK_VERSION,
    modeArgs,
    modeGate,
    modeLabel,
    modeSummary,
    normalizeMode,
    parseModeCommand,
    parseModeCurrent,
    parseModeList,
} from '../../src/core/modes';
import { parseRequest } from '../../src/core/text';

describe('collaboration modes: the brok version gate', () => {
    it('offers modes from the release that ships brok mode', () => {
        assert.equal(modeGate(MODE_BROK_VERSION), 'yes');
        assert.equal(modeGate('0.21.3'), 'yes');
        assert.equal(modeGate('0.22.0'), 'yes');
        assert.equal(modeGate('1.0.0'), 'yes');
        assert.equal(modeGate('v0.21.0'), 'yes');
    });

    it('hides them for releases before it, without running brok', () => {
        for (const version of ['0.4.0', '0.17.0', '0.20.1', '0.9.99']) {
            assert.equal(modeGate(version), 'no', version);
        }
    });

    it('asks brok itself for a development build of the next release or an unknown version', () => {
        assert.equal(modeGate('0.20.2'), 'probe');
        assert.equal(modeGate('0.20.5'), 'probe');
        assert.equal(modeGate(undefined), 'probe');
        assert.equal(modeGate(''), 'probe');
        assert.equal(modeGate('dev'), 'probe');
    });
});

describe('collaboration modes: brok mode --json', () => {
    it('reads the mode in effect and where it was set', () => {
        assert.deepEqual(parseModeCurrent('{"mode":"specialist","focus":"security","source":"workspace"}'), {
            mode: 'specialist',
            focus: 'security',
            source: 'workspace',
        });
        assert.deepEqual(parseModeCurrent('{\n  "focus": null,\n  "mode": "senior",\n  "source": "user"\n}'), {
            mode: 'senior',
            focus: undefined,
            source: 'user',
        });
    });

    it('reads no mode as an empty mode, and anything else as nothing', () => {
        assert.deepEqual(parseModeCurrent('{"mode":null,"focus":null,"source":null}'), {});
        assert.equal(parseModeCurrent(''), undefined);
        assert.equal(parseModeCurrent('error: unrecognized subcommand'), undefined);
        assert.equal(parseModeCurrent('[]'), undefined);
        assert.equal(parseModeCurrent('{"other":1}'), undefined);
        assert.equal(parseModeCurrent('{"mode":"senior","source":"elsewhere"}')?.source, undefined);
    });

    it('reads the modes and the focuses, skipping entries without a name', () => {
        const list = parseModeList(
            JSON.stringify({
                focuses: ['security', 'cloud'],
                modes: [
                    { current: false, name: 'junior', summary: 'teaching' },
                    { current: true, name: 'senior', summary: 'concise' },
                    { summary: 'no name' },
                    null,
                ],
            }),
        );
        assert.deepEqual(list, {
            modes: [
                { name: 'junior', summary: 'teaching', current: false },
                { name: 'senior', summary: 'concise', current: true },
            ],
            focuses: ['security', 'cloud'],
        });
        assert.deepEqual(parseModeList('{"modes":[]}')?.focuses, FOCUSES, 'the known focuses when brok lists none');
        assert.equal(parseModeList('{"focuses":[]}'), undefined);
        assert.equal(parseModeList('not json'), undefined);
    });
});

describe('collaboration modes: /mode in the chat', () => {
    it('sets a mode for the conversation, with the names brok accepts', () => {
        assert.deepEqual(parseModeCommand('/mode senior'), { kind: 'set', collaboration: { mode: 'senior' } });
        assert.deepEqual(parseModeCommand('  /MODE Júnior '), { kind: 'set', collaboration: { mode: 'junior' } });
        assert.deepEqual(parseModeCommand('/mode mid-level'), { kind: 'set', collaboration: { mode: 'pleno' } });
        assert.deepEqual(parseModeCommand('/mode especialista Security'), {
            kind: 'set',
            collaboration: { mode: 'specialist', focus: 'security' },
        });
        assert.deepEqual(parseModeCommand('/mode specialist'), { kind: 'set', collaboration: { mode: 'specialist' } });
        assert.equal(normalizeMode('sênior'), 'senior');
        assert.equal(normalizeMode('expert'), undefined);
    });

    it('shows the mode, or goes back to the stored one', () => {
        assert.deepEqual(parseModeCommand('/mode'), { kind: 'show' });
        assert.deepEqual(parseModeCommand('/mode default'), { kind: 'default' });
        assert.deepEqual(parseModeCommand('/mode off'), { kind: 'default' });
    });

    it('says what is wrong instead of sending it as a question', () => {
        assert.deepEqual(parseModeCommand('/mode expert'), { kind: 'invalid', problem: 'mode', word: 'expert' });
        assert.deepEqual(parseModeCommand('/mode specialist cooking'), { kind: 'invalid', problem: 'focus', word: 'cooking' });
        assert.deepEqual(parseModeCommand('/mode senior security'), {
            kind: 'invalid',
            problem: 'focus-needs-specialist',
            word: 'security',
        });
        assert.deepEqual(parseModeCommand('/mode senior how does auth work'), {
            kind: 'invalid',
            problem: 'extra',
            word: 'does auth work',
        });
        assert.deepEqual(parseModeCommand('/mode specialist cooking', ['security', 'cooking']), {
            kind: 'set',
            collaboration: { mode: 'specialist', focus: 'cooking' },
        });
    });

    it('leaves other text and commands alone', () => {
        for (const text of ['how do modes work', '/model', '/modes', '/review', 'set /mode senior']) {
            assert.equal(parseModeCommand(text), undefined, text);
        }
        assert.equal(parseLocalCommand('/mode senior'), undefined);
        assert.equal(parseRequest('/mode senior').kind, 'ask', 'the chat intercepts it before brok');
    });

    it('completes /mode in the composer', () => {
        const entries = [
            { insert: '/mode ', args: true },
            { insert: '/mode senior', args: false },
            { insert: '/mode specialist ', args: true },
        ];
        assert.deepEqual(
            matchSlash(entries, '/mo').map((entry) => entry.insert),
            ['/mode ', '/mode senior', '/mode specialist '],
        );
        assert.deepEqual(
            matchSlash(entries, '/mode s').map((entry) => entry.insert),
            ['/mode senior', '/mode specialist '],
        );
    });
});

describe('collaboration modes: what reaches brok and the UI', () => {
    it('passes the override as --key=value, and nothing without one', () => {
        assert.deepEqual(modeArgs(undefined), []);
        assert.deepEqual(modeArgs({ mode: 'junior' }), ['--mode=junior']);
        assert.deepEqual(modeArgs({ mode: 'specialist', focus: 'databases' }), ['--mode=specialist', '--focus=databases']);
    });

    it('labels a mode and its focus', () => {
        assert.equal(modeLabel(undefined), undefined);
        assert.equal(modeLabel({}), undefined);
        assert.equal(modeLabel({ mode: 'senior' }), 'senior');
        assert.equal(modeLabel({ mode: 'specialist', focus: 'cloud' }), 'specialist · cloud');
    });

    it('describes the known modes in the UI language and falls back to brok for others', () => {
        const upper = (text: string) => text.toUpperCase();
        assert.match(modeSummary('junior', upper), /^LEARNING/);
        assert.equal(modeSummary('wizard', upper, 'from brok'), 'from brok');
    });
});

describe('collaboration modes: the brok command lines', { skip: process.platform === 'win32' && 'uses a shell script as brok' }, () => {
    /** A stand-in brok that answers with the arguments it got. */
    const fake = (): { brok: Brok; dir: string } => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brokspace-mode-'));
        const script = path.join(dir, 'brok');
        fs.writeFileSync(
            script,
            '#!/bin/sh\nfor a in "$@"; do printf "%s|" "$a"; done > "$(dirname "$0")/args"\necho \'{"type":"done","sources":[]}\'\n',
        );
        fs.chmodSync(script, 0o755);
        return { brok: new Brok(script), dir };
    };
    const argsOf = (dir: string) => fs.readFileSync(path.join(dir, 'args'), 'utf8').split('|').slice(0, -1);

    it('puts --mode and --focus before the question of brok ask and the task of brok skill run', async () => {
        const { brok, dir } = fake();
        try {
            await brok.answer('a', dir, { kind: 'ask', prompt: '--mode=junior?', collaboration: { mode: 'senior' } }, () => undefined);
            assert.deepEqual(argsOf(dir), ['ask', '--json', '--mode=senior', '--', '--mode=junior?']);
            await brok.answer(
                'b',
                dir,
                { kind: 'skill', name: 'code-review', input: 'the auth changes', collaboration: { mode: 'specialist', focus: 'security' } },
                () => undefined,
            );
            assert.deepEqual(argsOf(dir), [
                'skill',
                'run',
                '--json',
                '--mode=specialist',
                '--focus=security',
                'code-review',
                '--',
                'the auth changes',
            ]);
            await brok.answer('c', dir, { kind: 'ask', prompt: 'plain' }, () => undefined);
            assert.deepEqual(argsOf(dir), ['ask', '--json', '--', 'plain'], 'no override: brok uses the stored mode');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('stores and clears a mode', async () => {
        const { brok, dir } = fake();
        try {
            await brok.setMode(dir, { mode: 'specialist', focus: 'cloud' });
            assert.deepEqual(argsOf(dir), ['mode', 'set', '--focus=cloud', '--', 'specialist']);
            await brok.setMode(dir, { mode: 'pleno' }, true);
            assert.deepEqual(argsOf(dir), ['mode', 'set', '--user', '--', 'pleno']);
            await brok.setMode(dir, undefined);
            assert.deepEqual(argsOf(dir), ['mode', 'clear']);
            await brok.setMode(dir, undefined, true);
            assert.deepEqual(argsOf(dir), ['mode', 'clear', '--user']);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects, never crashes, when brok has no modes', async () => {
        const { brok, dir } = fake();
        try {
            // The fake prints an answer event, not a mode: as unreadable as an older brok's output.
            await assert.rejects(brok.modeCurrent(dir), /no mode/);
            await assert.rejects(brok.modeList(dir), /no modes/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
