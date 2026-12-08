// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import {
    agentState,
    applyExport,
    destinations,
    destinationValue,
    needsOutsideConsent,
    parseExportLine,
    schemaTakesShardRoles,
    shardAsks,
    shardModelChoices,
    shardModelSupport,
    shardRoleKey,
    startExport,
    validAgentId,
} from '../../src/core/agents';
import { Brok, CancelledError } from '../../src/core/brok';
import type { AgentStatus, BrokConfig, DetectedCli, ShardInfo } from '../../src/core/protocol';

const agent = (over: Partial<AgentStatus>): AgentStatus => ({
    id: 'cursor',
    name: 'Cursor',
    detected: true,
    connected: false,
    config_path: '.cursor/mcp.json',
    mcp: false,
    skills_dir: '.agents/skills',
    skills: 0,
    ...over,
});

describe('code agent connections', () => {
    it('reads the state of each agent from brok setup agents --status --json', () => {
        assert.equal(agentState(agent({ connected: true })), 'connected');
        assert.equal(agentState(agent({})), 'not-connected');
        assert.equal(agentState(agent({ detected: false })), 'not-detected');
        // Codex keeps MCP servers in user settings: brok cannot tell, and never opens that file.
        assert.equal(agentState(agent({ id: 'codex', connected: null })), 'user-settings');
    });
});

describe('Quick Skill export destinations', () => {
    it('lists the built-in agents with their folders, then the custom ones', () => {
        const list = destinations({ claude: 'tools/claude', 'my-bot': '~/.my-bot/skills' });
        assert.deepEqual(
            list.map((d) => [d.id, d.dir, d.custom, d.added]),
            [
                ['claude', 'tools/claude', true, false],
                ['agents', '.agents/skills', false, false],
                ['cursor', '.agents/skills', false, false],
                ['vscode', '.agents/skills', false, false],
                ['codex', '.agents/skills', false, false],
                ['my-bot', '~/.my-bot/skills', true, true],
            ],
        );
        assert.equal(destinations(undefined).length, 5);
    });

    it('takes brok custom agent ids only', () => {
        assert.ok(validAgentId('my-bot2'));
        for (const bad of ['', 'My-Bot', 'a b', '-x', 'x-', 'a.b', 'a/b', '../x']) {
            assert.ok(!validAgentId(bad), bad);
        }
    });

    it('stores a folder inside the workspace relative to it', () => {
        assert.equal(destinationValue('/w/repo', '/w/repo/tools/skills'), 'tools/skills');
        assert.equal(destinationValue('/w/repo/', '/w/repo'), '.');
        assert.equal(destinationValue('/w/repo', '/w/repo-other/skills'), '/w/repo-other/skills');
        assert.equal(destinationValue('C:\\w\\repo', 'C:\\w\\repo\\skills'), 'skills');
    });
});

describe('brok skill export --json', () => {
    it('follows progress and keeps each summary', () => {
        let state = startExport();
        const lines = [
            '{"type":"progress","agent":"claude","skill":"code-review","index":1,"total":4}',
            'not json',
            '{"type":"other"}',
            '{"type":"progress","agent":"claude","skill":"tdd","index":2,"total":4}',
            '{"type":"summary","agent":"claude","dir":".claude/skills","exported":["code-review","tdd"],"skipped":[],"errors":[]}',
        ];
        for (const line of lines) {
            const event = parseExportLine(line);
            if (event) {
                state = applyExport(state, event);
            }
        }
        assert.equal(state.done, 0.5);
        assert.deepEqual(state.current, { agent: 'claude', skill: 'tdd' });
        assert.deepEqual(state.summaries, [
            { agent: 'claude', dir: '.claude/skills', exported: ['code-review', 'tdd'], skipped: [], errors: [] },
        ]);
    });

    it('asks before writing outside the workspace only when brok blocked a folder', () => {
        const summary = { agent: 'my-bot', dir: '/elsewhere', exported: [], skipped: [] };
        const blocked = [
            {
                ...summary,
                errors: [
                    {
                        skill: null,
                        error: '/elsewhere is outside the workspace; agree with `brok skill export --allow-outside` or in a terminal',
                    },
                ],
            },
        ];
        assert.ok(needsOutsideConsent(blocked));
        assert.ok(!needsOutsideConsent([{ ...summary, errors: [{ skill: 'tdd', error: 'permission denied' }] }]));
    });

    it('streams events from brok and passes --allow-outside only when asked', async (t) => {
        if (process.platform === 'win32') {
            t.skip('a shell script stands in for brok');
            return;
        }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-export-'));
        const fake = path.join(dir, 'brok');
        fs.writeFileSync(
            fake,
            `#!/bin/sh
echo "$@" > "${dir}/args"
echo '{"type":"progress","agent":"claude","skill":"a","index":1,"total":1}'
echo '{"type":"summary","agent":"claude","dir":".claude/skills","exported":["a"],"skipped":[],"errors":[]}'
exit 0
`,
        );
        fs.chmodSync(fake, 0o755);
        const seen: string[] = [];
        const summaries = await new Brok(fake).exportSkills(dir, false, (e) => seen.push(e.type));
        assert.deepEqual(seen, ['progress', 'summary']);
        assert.equal(summaries[0]?.exported[0], 'a');
        assert.equal(fs.readFileSync(path.join(dir, 'args'), 'utf8').trim(), 'skill export --json');
        await new Brok(fake).exportSkills(dir, true, () => undefined);
        assert.equal(fs.readFileSync(path.join(dir, 'args'), 'utf8').trim(), 'skill export --json --allow-outside');
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('fails on a crash part way, a hang, and when disposed', async (t) => {
        if (process.platform === 'win32') {
            t.skip('shell script fake');
            return;
        }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-export-'));
        const script = (name: string, body: string) => {
            const file = path.join(dir, name);
            fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
            fs.chmodSync(file, 0o755);
            return file;
        };
        const crash = script(
            'crash',
            `echo '{"type":"summary","agent":"claude","dir":"d","exported":["a"],"skipped":[],"errors":[]}'\necho boom >&2\nexit 3`,
        );
        await assert.rejects(
            new Brok(crash).exportSkills(dir, false, () => undefined),
            /boom/,
        );
        const hang = script('hang', 'exec sleep 30');
        await assert.rejects(
            new Brok(hang).exportSkills(dir, false, () => undefined, 200),
            /did not finish/,
        );
        const brok = new Brok(hang);
        const running = brok.exportSkills(dir, false, () => undefined);
        brok.dispose();
        await assert.rejects(running, CancelledError);
        fs.rmSync(dir, { recursive: true, force: true });
    });
});

const schema = (roles: string) => ({ $defs: { LlmConfig: { properties: { roles: { description: roles } } } } });

describe('a model per shard', () => {
    it('edits llm.roles shard:<name>', () => {
        assert.equal(shardRoleKey('acme'), 'llm.roles.shard:acme');
    });

    it('knows from the schema whether brok takes shard roles', () => {
        assert.ok(schemaTakesShardRoles(schema('A role. `shard:<name>` names the model of one shard.')));
        assert.ok(!schemaTakesShardRoles(schema('A role that is not set uses `default`.')));
        assert.ok(!schemaTakesShardRoles({}));
        assert.ok(!schemaTakesShardRoles(undefined));
    });

    it('asks brok for the schema, and reads a brok without one as not taking them', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-roles-'));
        const script = (name: string, body: string) => {
            const file = path.join(dir, name);
            fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
            return file;
        };
        if (process.platform !== 'win32') {
            const newer = script('newer', `[ "$1 $2" = "config schema" ] && echo '${JSON.stringify(schema('shard:<name>'))}'`);
            assert.equal(await new Brok(newer).takesShardRoles(dir), true);
            const released = script('released', 'echo "error: unrecognized subcommand \'schema\'" >&2; exit 2');
            assert.equal(await new Brok(released).takesShardRoles(dir), false);
            const broken = script('broken', 'echo "error: something else" >&2; exit 1');
            await assert.rejects(new Brok(broken).takesShardRoles(dir), /something else/);
        }
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('offers nothing until both brok and brok-agent apply the role', () => {
        const agentAt = (version: string): ShardInfo[] => [{ name: 'brok-agent', version, description: '', state: 'enabled' }];
        assert.deepEqual(shardModelSupport(false, agentAt('0.11.0')), { needs: 'brok' });
        assert.deepEqual(shardModelSupport(true, agentAt('0.10.0')), { needs: 'agent', installed: '0.10.0' });
        assert.deepEqual(shardModelSupport(true, []), { needs: 'agent', installed: undefined });
        assert.deepEqual(shardModelSupport(true, agentAt('0.10.1')), {});
        assert.deepEqual(shardModelSupport(true, agentAt('0.11.0')), {});
    });

    it('knows which shards ask a model', () => {
        assert.ok(shardAsks({ publishes_to: ['todo:found', 'agent:ask'] }));
        assert.ok(shardAsks({ publishes_to: ['agent:run'] }));
        assert.ok(shardAsks({ publishes_to: ['agent:*'] }));
        // brok-agent answers: it publishes the replies, not the questions.
        assert.ok(!shardAsks({ publishes_to: ['agent:ask.*', 'agent:run.*', 'index:search'] }));
        assert.ok(!shardAsks({}));
    });

    const api = (base_url: string) => ({ base_url, model: 'm' });
    const cli = (command: string, path?: string) => ({ kind: 'cli' as const, base_url: '', model: '', command, path });
    const config = (providers: BrokConfig['llm']['providers'], fallbackDefault = 'ollama') =>
        ({ llm: { default: fallbackDefault, providers } }) as BrokConfig;
    const found = (id: string): DetectedCli => ({ id, name: id, path: `/bin/${id}`, login: 'unknown', login_command: id });

    it('lists the models of AI Models, the local one to recommend first, with where each sends', () => {
        const choices = shardModelChoices(
            config({
                claude: cli('claude'),
                hosted: api('https://api.example.invalid/v1'),
                ollama: api('http://127.0.0.1:11434/v1'),
            }),
            [],
        );
        assert.deepEqual(choices.configured, [
            { name: 'ollama', where: 'local' },
            { name: 'claude', where: 'cli' },
            { name: 'hosted', where: 'remote' },
        ]);
        assert.equal(choices.recommended, 'ollama');
        assert.equal(shardModelChoices(config({ zed: api('http://localhost:1/v1') }, 'zed'), []).recommended, 'zed');
        assert.equal(shardModelChoices(config({ claude: cli('claude') }, 'claude'), []).recommended, undefined);
    });

    it('offers to add a detected CLI only when it replaces nothing and the default stays', () => {
        const detected = [found('claude'), found('codex'), found('gemini'), found('unknown')];
        const choices = shardModelChoices(
            config({ ollama: api('http://127.0.0.1:11434/v1'), mine: cli('claude'), gemini: api('https://x.invalid/v1') }),
            detected,
        );
        assert.deepEqual(
            choices.addable.map((d) => d.id),
            ['codex'],
        );
        // With no provider to stay the default, `brok setup llm --cli` would make the CLI the default.
        assert.deepEqual(shardModelChoices(config({}), detected).addable, []);
    });
});
