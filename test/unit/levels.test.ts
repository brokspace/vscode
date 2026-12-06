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
    LEVEL_BROK_VERSION,
    levelArgs,
    levelGate,
    levelLabel,
    levelNumber,
    levelSummary,
    levelTitle,
    MODE_BROK_VERSION,
    normalizeLevel,
    parseLevelCommand,
    parseLevelCurrent,
    parseLevelList,
} from '../../src/core/levels';
import { parseRequest } from '../../src/core/text';

const same = (text: string, ...args: string[]) => text.replace(/\{(\d+)\}/g, (_, i: string) => args[Number(i)] ?? '');

describe('levels: the brok version gate', () => {
    it('uses levels from the release that ships brok level', () => {
        for (const version of [LEVEL_BROK_VERSION, '0.22.4', '0.23.0', '1.0.0', 'v0.22.0']) {
            assert.equal(levelGate(version), 'levels', version);
        }
    });

    it('hides them before brok 0.21, without running brok', () => {
        for (const version of ['0.4.0', '0.17.0', '0.20.2', '0.9.99']) {
            assert.equal(levelGate(version), 'none', version);
        }
    });

    it('asks brok itself for 0.21 (released with modes, or a staging build) and unknown versions', () => {
        for (const version of [MODE_BROK_VERSION, '0.21.3', undefined, '', 'dev']) {
            assert.equal(levelGate(version), 'probe', String(version));
        }
    });
});

describe('levels: brok level --json', () => {
    it('reads the level in effect and where it was set', () => {
        assert.deepEqual(parseLevelCurrent('{"level":"copilot","number":2,"focus":"security","source":"workspace"}'), {
            level: 'copilot',
            number: 2,
            focus: 'security',
            source: 'workspace',
        });
        assert.deepEqual(parseLevelCurrent('{"level":null,"number":null,"focus":null,"source":null}'), {});
    });

    it('reads brok 0.21 mode output with the mode key', () => {
        assert.deepEqual(parseLevelCurrent('{"mode":"senior","focus":null,"source":"user"}', 'mode'), {
            level: 'senior',
            number: undefined,
            focus: undefined,
            source: 'user',
        });
        assert.equal(parseLevelCurrent('{"mode":"senior"}'), undefined, 'not the level shape');
    });

    it('reads anything else as nothing', () => {
        for (const out of ['', 'error: unrecognized subcommand', '[]', '{"other":1}']) {
            assert.equal(parseLevelCurrent(out), undefined, out);
        }
        assert.equal(parseLevelCurrent('{"level":"guided","source":"elsewhere"}')?.source, undefined);
    });

    it('reads the levels and the focuses, skipping entries without a name', () => {
        const list = parseLevelList(
            JSON.stringify({
                focuses: ['security', 'cloud'],
                levels: [
                    { current: false, name: 'guided', number: 1, summary: 'small steps' },
                    { current: true, name: 'copilot', number: 2, summary: 'plan' },
                    { summary: 'x' },
                    null,
                ],
            }),
        );
        assert.deepEqual(list, {
            levels: [
                { name: 'guided', number: 1, summary: 'small steps', current: false },
                { name: 'copilot', number: 2, summary: 'plan', current: true },
            ],
            focuses: ['security', 'cloud'],
        });
        assert.deepEqual(parseLevelList('{"levels":[]}')?.focuses, FOCUSES);
        assert.deepEqual(parseLevelList('{"modes":[{"name":"junior"}]}', 'modes')?.levels[0]?.name, 'junior');
        assert.equal(parseLevelList('{"modes":[]}'), undefined);
        assert.equal(parseLevelList('not json'), undefined);
    });
});

describe('levels: /level in the chat', () => {
    it('sets a level with every name brok accepts', () => {
        const set = (level: string, focus?: string) => ({
            kind: 'set',
            collaboration: { flavor: 'levels', level, ...(focus ? { focus } : {}) },
        });
        assert.deepEqual(parseLevelCommand('/level copilot'), set('copilot'));
        for (const name of ['guided', '1', 'guiado', 'Junior']) {
            assert.deepEqual(parseLevelCommand(`/level ${name}`), set('guided'), name);
        }
        for (const name of ['3', 'autonomo', 'Autônomo', 'senior', 'specialist']) {
            assert.deepEqual(parseLevelCommand(`/level ${name}`), set('autonomous'), name);
        }
        assert.deepEqual(parseLevelCommand('/level 2 Security'), set('copilot', 'security'), 'a focus at any level');
        assert.deepEqual(parseLevelCommand('/mode copiloto'), set('copilot'), '/mode is an alias');
        assert.equal(normalizeLevel('expert'), undefined);
    });

    it('drives brok 0.21 modes, accepting level names for them', () => {
        assert.deepEqual(parseLevelCommand('/level copilot', 'modes'), { kind: 'set', collaboration: { flavor: 'modes', level: 'pleno' } });
        assert.deepEqual(parseLevelCommand('/mode especialista security', 'modes'), {
            kind: 'set',
            collaboration: { flavor: 'modes', level: 'specialist', focus: 'security' },
        });
        assert.deepEqual(parseLevelCommand('/level senior security', 'modes'), {
            kind: 'invalid',
            problem: 'focus-needs-specialist',
            word: 'security',
        });
    });

    it('shows the level, or goes back to the stored one', () => {
        assert.deepEqual(parseLevelCommand('/level'), { kind: 'show' });
        for (const word of ['default', 'off', 'padrão']) {
            assert.deepEqual(parseLevelCommand(`/level ${word}`), { kind: 'default' }, word);
        }
    });

    it('says what is wrong instead of sending it as a question', () => {
        assert.deepEqual(parseLevelCommand('/level expert'), { kind: 'invalid', problem: 'level', word: 'expert' });
        assert.deepEqual(parseLevelCommand('/level guided cooking'), { kind: 'invalid', problem: 'focus', word: 'cooking' });
        assert.deepEqual(parseLevelCommand('/level guided how does auth work'), {
            kind: 'invalid',
            problem: 'extra',
            word: 'does auth work',
        });
        assert.deepEqual(parseLevelCommand('/level guided cooking', 'levels', ['cooking']), {
            kind: 'set',
            collaboration: { flavor: 'levels', level: 'guided', focus: 'cooking' },
        });
    });

    it('leaves other text and commands alone', () => {
        for (const text of ['how do levels work', '/model', '/levels', '/modes', '/review', 'set /level 2']) {
            assert.equal(parseLevelCommand(text), undefined, text);
        }
        assert.equal(parseLocalCommand('/level copilot'), undefined);
        assert.equal(parseRequest('/level copilot').kind, 'ask', 'the chat intercepts it before brok');
    });

    it('completes /level in the composer', () => {
        const entries = [
            { insert: '/level ', args: true },
            { insert: '/level guided', args: false },
            { insert: '/level copilot', args: false },
        ];
        assert.deepEqual(
            matchSlash(entries, '/level c').map((entry) => entry.insert),
            ['/level copilot'],
        );
    });
});

describe('levels: what reaches brok and the UI', () => {
    it('passes the override as --level (or --mode for brok 0.21), and nothing without one', () => {
        assert.deepEqual(levelArgs(undefined), []);
        assert.deepEqual(levelArgs({ flavor: 'levels', level: 'guided' }), ['--level=guided']);
        assert.deepEqual(levelArgs({ flavor: 'levels', level: 'autonomous', focus: 'databases' }), [
            '--level=autonomous',
            '--focus=databases',
        ]);
        assert.deepEqual(levelArgs({ flavor: 'modes', level: 'junior' }), ['--mode=junior']);
    });

    it('labels a level and its focus', () => {
        assert.equal(levelLabel(undefined, 'levels', same), undefined);
        assert.equal(levelLabel({}, 'levels', same), undefined);
        assert.equal(levelLabel({ level: 'copilot' }, 'levels', same), 'Level 2 Copilot');
        assert.equal(levelLabel({ level: 'autonomous', focus: 'cloud' }, 'levels', same), 'Level 3 Autonomous · cloud');
        assert.equal(levelLabel({ level: 'senior' }, 'modes', same), 'senior');
        assert.equal(levelTitle('guided', same), 'Level 1 Guided');
        assert.equal(levelNumber('autonomous'), 3);
        assert.equal(levelNumber('senior'), undefined);
    });

    it('describes the known levels in the UI language and falls back to brok for others', () => {
        const upper = (text: string) => text.toUpperCase();
        assert.match(levelSummary('guided', upper), /^BEGINNER/);
        assert.match(levelSummary('copilot', upper), /^CHECKPOINTS/);
        assert.match(levelSummary('autonomous', upper), /^FULL-SCALE/);
        assert.match(levelSummary('junior', upper), /^LEARNING/);
        assert.equal(levelSummary('wizard', upper, 'from brok'), 'from brok');
    });
});

describe('levels: the brok command lines', { skip: process.platform === 'win32' && 'uses a shell script as brok' }, () => {
    /** A stand-in brok that answers with the arguments it got. */
    const fake = (): { brok: Brok; dir: string } => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brokspace-level-'));
        const script = path.join(dir, 'brok');
        fs.writeFileSync(
            script,
            '#!/bin/sh\nfor a in "$@"; do printf "%s|" "$a"; done > "$(dirname "$0")/args"\necho \'{"type":"done","sources":[]}\'\n',
        );
        fs.chmodSync(script, 0o755);
        return { brok: new Brok(script), dir };
    };
    const argsOf = (dir: string) => fs.readFileSync(path.join(dir, 'args'), 'utf8').split('|').slice(0, -1);

    it('puts --level and --focus before the question of brok ask and the task of brok skill run', async () => {
        const { brok, dir } = fake();
        try {
            await brok.answer(
                'a',
                dir,
                { kind: 'ask', prompt: '--level=1?', collaboration: { flavor: 'levels', level: 'copilot' } },
                () => undefined,
            );
            assert.deepEqual(argsOf(dir), ['ask', '--json', '--level=copilot', '--', '--level=1?']);
            await brok.answer(
                'b',
                dir,
                {
                    kind: 'skill',
                    name: 'code-review',
                    input: 'the auth changes',
                    collaboration: { flavor: 'levels', level: 'guided', focus: 'security' },
                },
                () => undefined,
            );
            assert.deepEqual(argsOf(dir), [
                'skill',
                'run',
                '--json',
                '--level=guided',
                '--focus=security',
                'code-review',
                '--',
                'the auth changes',
            ]);
            await brok.answer('c', dir, { kind: 'ask', prompt: 'plain' }, () => undefined);
            assert.deepEqual(argsOf(dir), ['ask', '--json', '--', 'plain'], 'no override: brok uses the stored level');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('stores and clears a level, or a mode with brok 0.21', async () => {
        const { brok, dir } = fake();
        try {
            await brok.setLevel(dir, 'levels', { level: 'autonomous', focus: 'cloud' });
            assert.deepEqual(argsOf(dir), ['level', 'set', '--focus=cloud', '--', 'autonomous']);
            await brok.setLevel(dir, 'levels', { level: 'copilot' }, true);
            assert.deepEqual(argsOf(dir), ['level', 'set', '--user', '--', 'copilot']);
            await brok.setLevel(dir, 'levels', undefined);
            assert.deepEqual(argsOf(dir), ['level', 'clear']);
            await brok.setLevel(dir, 'modes', undefined, true);
            assert.deepEqual(argsOf(dir), ['mode', 'clear', '--user']);
            await brok.setLevel(dir, 'modes', { level: 'pleno' });
            assert.deepEqual(argsOf(dir), ['mode', 'set', '--', 'pleno']);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects, never crashes, when brok has neither', async () => {
        const { brok, dir } = fake();
        try {
            await assert.rejects(brok.levelCurrent(dir), /level current/);
            await assert.rejects(brok.levelList(dir, 'modes'), /mode list/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
