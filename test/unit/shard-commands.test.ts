// Brokspace for VS Code. SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BrokConfig, SkillInfo } from '../../src/core/protocol';
import { mayNameShard, parseShardCommand, type RunnableShard, runAgents, runnableShards, shardPopup } from '../../src/core/shard-commands';

const skill = (name: string, source: string): SkillInfo => ({ name, source, description: `Does ${name}`, user_invoked: true });

const SKILLS = [
    skill('tdd', 'builtin'),
    skill('ours', 'workspace'),
    skill('dock-up', 'shard:brok-dock'),
    skill('dock-detect', 'shard:brok-dock'),
    skill('lint', 'shard:one'),
    skill('system', 'shard:brok-agent'),
    skill('quiet', 'shard:off'),
];
const INSTALLED = [
    { name: 'brok-agent', description: 'The system shard', state: 'enabled', source: 'builtin' },
    { name: 'brok-dock', description: 'Local infrastructure', state: 'skills' },
    { name: 'off', description: 'Turned off', state: 'disabled' },
];
const shards = (): RunnableShard[] => runnableShards(SKILLS, { shards: { off: { enabled: false } } }, INSTALLED);

describe('shard runs: what can be run', () => {
    it('lists the installed shards with their Quick Skills, never the system shard or one turned off', () => {
        assert.deepEqual(
            shards().map((shard) => [shard.name, shard.description, shard.skills.map((item) => item.name)]),
            [
                ['brok-dock', 'Local infrastructure', ['dock-detect', 'dock-up']],
                ['one', '', ['lint']],
            ],
        );
        assert.deepEqual(runnableShards([skill('tdd', 'builtin')], undefined), []);
    });

    it('offers every configured model, the default first, and holds agent CLIs back for an older brok', () => {
        const config = {
            llm: {
                default: 'ollama',
                providers: {
                    claude: { kind: 'cli', command: 'claude', model: '', base_url: '' },
                    hosted: { base_url: 'https://api.example.com/v1', model: 'big' },
                    ollama: { base_url: 'http://127.0.0.1:11434/v1', model: 'small' },
                },
            },
        } as unknown as BrokConfig;
        assert.deepEqual(
            runAgents(config, true).map((agent) => [agent.name, agent.where, agent.target, agent.blocked]),
            [
                ['ollama', 'local', '127.0.0.1:11434', undefined],
                ['claude', 'cli', 'claude', undefined],
                ['hosted', 'remote', 'api.example.com', undefined],
            ],
        );
        assert.deepEqual(
            runAgents(config, false)
                .filter((agent) => agent.blocked)
                .map((agent) => agent.name),
            ['claude'],
        );
    });
});

describe('shard runs: reading a message', () => {
    const parse = (text: string) => {
        const command = parseShardCommand(text, shards());
        return command && [command.kind, command.shard.name, ...(command.kind === 'run' ? [command.skill, command.input] : [])];
    };

    it('runs the Quick Skill named, or the only one, with the rest as the task', () => {
        assert.deepEqual(parse('#brok-dock/dock-up start the database'), ['run', 'brok-dock', 'dock-up', 'start the database']);
        assert.deepEqual(parse('#one check\nthe second line'), ['run', 'one', 'lint', 'check\nthe second line']);
        assert.deepEqual(parse('#one'), ['run', 'one', 'lint', '']);
        assert.deepEqual(parse('  #one/lint  '), ['run', 'one', 'lint', '']);
    });

    it('asks which Quick Skill when the shard has several, and never guesses', () => {
        assert.deepEqual(parse('#brok-dock start it'), ['choose', 'brok-dock']);
        assert.deepEqual(parse('#brok-dock/'), ['choose', 'brok-dock']);
        assert.deepEqual(parse('#brok-dock/nope x'), ['unknown-skill', 'brok-dock']);
        // A workspace skill of the same name would be the one brok runs: it is not the shard's.
        assert.deepEqual(parse('#one/ours'), ['unknown-skill', 'one']);
    });

    it('leaves ordinary text alone', () => {
        const text = ['# one', '## one', '#12', '#12 is still open', '#One', '#oneness', '#unknown go', '\\#one', 'see #one', '#', '#one.'];
        for (const message of text) {
            assert.equal(parseShardCommand(message, shards()), undefined, message);
        }
        assert.equal(parseShardCommand('#brok-agent/system', shards()), undefined);
        assert.ok(mayNameShard('#one go'));
        assert.ok(!mayNameShard('# Title'));
        assert.ok(!mayNameShard('#12'));
    });
});

describe('shard runs: the popup', () => {
    const popup = (draft: string) => {
        const { entries, note } = shardPopup(draft, { shards: shards() }, false);
        return [entries.map((entry) => entry.insert), note];
    };

    it('completes the shard, then its Quick Skill', () => {
        assert.deepEqual(popup('#'), [['#brok-dock/', '#one '], undefined]);
        assert.deepEqual(popup('#br'), [['#brok-dock/'], undefined]);
        assert.deepEqual(popup('#brok-dock/'), [['#brok-dock/dock-detect ', '#brok-dock/dock-up '], undefined]);
        assert.deepEqual(popup('#brok-dock/dock-u'), [['#brok-dock/dock-up '], undefined]);
        assert.deepEqual(popup('#brok-dock '), [['#brok-dock/dock-detect ', '#brok-dock/dock-up '], undefined]);
    });

    it('says what to type next, or why nothing is listed', () => {
        assert.deepEqual(popup('#one '), [[], 'task']);
        assert.deepEqual(popup('#brok-dock/dock-up '), [[], 'task']);
        assert.deepEqual(popup('#brok-dock/dock-up now'), [[], undefined]);
        assert.deepEqual(popup('#brok-dock start'), [[], 'pick-skill']);
        assert.deepEqual(popup('#brok-dock/zzz'), [[], 'no-skill']);
        assert.deepEqual(popup('#zzz'), [[], 'no-shard']);
        assert.equal(shardPopup('#', { shards: [] }, false).note, 'none-installed');
        assert.equal(shardPopup('#', undefined, false).note, 'loading');
        assert.equal(shardPopup('#', undefined, true).note, 'failed');
    });

    it('shows nothing for a heading, an issue number or a second line', () => {
        for (const draft of ['# Title', '# ', '#12', '## Notes', '#one\nmore', 'text #one']) {
            assert.deepEqual(popup(draft), [[], undefined], draft);
        }
    });
});
