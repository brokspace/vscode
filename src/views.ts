// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { message } from './core/brok';
import { memberCondition, relationshipsOf } from './core/members';
import type { LinkStatus, MemberStatus, Memory, Relationship, ShardInfo, SkillInfo } from './core/protocol';
import { isActive, progress, queuePosition, type RunRecord, type RunState, stateText, stepText } from './core/runs';
import { age } from './core/text';
import type { BrokspaceModel } from './model';
import type { AgentRuns } from './runs';

const t = vscode.l10n.t;

/** A tree node; inline buttons get the node, so it carries what they act on. */
export type Item = vscode.TreeItem & {
    children?: () => Item[] | Promise<Item[]>;
    memory?: Memory;
    link?: LinkStatus;
    shard?: ShardInfo;
    run?: RunRecord;
    skill?: string;
};

function item(label: string, options: Partial<Item> = {}): Item {
    const node = new vscode.TreeItem(label) as Item;
    Object.assign(node, options);
    // A new TreeItem is not collapsible: only an explicit state overrides this.
    if (options.children && options.collapsibleState === undefined) {
        node.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
    }
    return node;
}

function command(id: string, title: string, ...args: unknown[]): vscode.Command {
    return { command: id, title, arguments: args };
}

/** A tree whose items are rebuilt from the model's status. */
abstract class Tree implements vscode.TreeDataProvider<Item> {
    protected readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this.onDidChangeEmitter.event;

    constructor(protected readonly model: BrokspaceModel) {
        model.onDidChange(() => this.onDidChangeEmitter.fire());
    }

    getTreeItem(node: Item): vscode.TreeItem {
        return node;
    }

    async getChildren(node?: Item): Promise<Item[]> {
        if (node) {
            return node.children ? node.children() : [];
        }
        return this.model.ready ? this.roots() : [];
    }

    protected abstract roots(): Item[] | Promise<Item[]>;
}

export function kindIcon(kind: string): string {
    switch (kind) {
        case 'decision':
            return 'law';
        case 'fact':
            return 'lightbulb';
        case 'session':
            return 'comment-discussion';
        case 'handoff':
            return 'debug-step-over';
        case 'link':
            return 'link';
        default:
            return 'note';
    }
}

export function ageLabel(iso: string): string {
    const { unit, value } = age(iso);
    switch (unit) {
        case 'today':
            return t('today');
        case 'days':
            return t('{0}d', value);
        case 'weeks':
            return t('{0}w', value);
        default:
            return value;
    }
}

/** The latest memories: open, forget, remember. */

/** Workspaces this one depends on. */
export class LinksTree extends Tree {
    protected roots(): Item[] {
        return (this.model.ready?.status.links ?? []).map((link) => linkItem(link));
    }
}

function linkItem(link: LinkStatus): Item {
    const where = link.git ?? link.root;
    const tooltip = new vscode.MarkdownString(`**${link.name}** · \`${where}\`\n\n`);
    if (link.description) {
        tooltip.appendText(`${link.description}\n\n`);
    }
    tooltip.appendText(link.error ?? t('{0} files, {1} chunks', link.files.toLocaleString(), link.chunks.toLocaleString()));
    return item(link.name, {
        id: `link:${link.name}`,
        iconPath: new vscode.ThemeIcon(link.error ? 'warning' : link.kind === 'git' ? 'repo' : 'folder'),
        description: link.error ? t('not indexed') : t('{0} files', link.files.toLocaleString()),
        tooltip,
        contextValue: 'link',
        link,
    });
}

/** The repositories of a Meta Workspace; expand one for how it relates to the others. */
export class MembersTree extends Tree {
    protected async roots(): Promise<Item[]> {
        const root = this.model.root;
        const members = this.model.ready?.status.members ?? [];
        if (!root || !members.length) {
            return [];
        }
        let relationships: Relationship[] = [];
        let problem: Item | undefined;
        try {
            relationships = await this.model.brok.relationships(root);
        } catch (error) {
            problem = item(message(error), { iconPath: new vscode.ThemeIcon('error') });
        }
        const items = members.map((member) => memberItem(member, relationshipsOf(member.id, relationships)));
        return problem ? [...items, problem] : items;
    }
}

function memberItem(member: MemberStatus, relationships: Relationship[]): Item {
    const condition = memberCondition(member);
    const note = {
        searchable: member.git ? t('cloned by brok') : t('searchable'),
        'no-brokspace': t('not searched: set it up first'),
        'not-indexed': t('not indexed yet'),
        'not-cloned': t('not cloned yet'),
        missing: t('folder not found'),
    }[condition];
    const tooltip = new vscode.MarkdownString();
    tooltip.appendText(`${member.id} · ${member.git ?? member.root}\n\n${note}`);
    if (condition === 'not-indexed') {
        tooltip.appendText(`\n\n${t('Run: brok workspace sync {0}', member.id)}`);
    }
    const rows = relationships.map((relationship) => {
        const sentence = relationSentence(relationship);
        return item(sentence, { iconPath: new vscode.ThemeIcon('arrow-right'), tooltip: sentence });
    });
    return item(member.id, {
        id: `member:${member.id}`,
        iconPath: new vscode.ThemeIcon(condition === 'searchable' ? (member.git ? 'repo' : 'folder') : 'warning'),
        description: note,
        tooltip,
        children: rows.length ? () => rows : undefined,
    });
}

function relationSentence({ from, kind, to }: Relationship): string {
    switch (kind) {
        case 'depends_on':
            return t('{0} depends on {1}', from, to);
        case 'consumes_api':
            return t('{0} calls the API of {1}', from, to);
        case 'publishes_api':
            return t('{0} publishes an API for {1}', from, to);
        case 'uses_library':
            return t('{0} uses {1} as a library', from, to);
        case 'deploys_with':
            return t('{0} is deployed with {1}', from, to);
        case 'tests':
            return t('{0} tests {1}', from, to);
        case 'shares_contract_with':
            return t('{0} shares a contract with {1}', from, to);
        default:
            return `${from} ${kind} ${to}`;
    }
}

/** The runs of Brok Agents, newest work first; a click opens the Brok Agents page on that run. */
export class AgentsTree extends Tree {
    constructor(
        model: BrokspaceModel,
        protected readonly runs: AgentRuns,
    ) {
        super(model);
        runs.onDidChange(() => this.onDidChangeEmitter.fire());
    }

    protected roots(): Item[] {
        const all = this.runs.runs();
        return all.map((run) => runItem(run, all));
    }
}

const RUN_ICONS: Record<RunState, [string, string | undefined]> = {
    running: ['sync~spin', 'charts.blue'],
    queued: ['clock', undefined],
    paused: ['debug-pause', 'charts.yellow'],
    done: ['pass', 'charts.green'],
    failed: ['error', 'errorForeground'],
    stopped: ['stop-circle', undefined],
};

/** One short line: the state, and how far along it is or where it waits. */
export function runDescription(run: RunRecord, all: RunRecord[]): string {
    const position = queuePosition(all, run);
    const { done, total } = progress(run);
    const state = stateText(run.state, t);
    if (position !== undefined) {
        return t('{0} · #{1}', state, position);
    }
    return isActive(run.state) && run.state !== 'queued' ? t('{0} · {1}/{2}', state, done, total) : state;
}

function runItem(run: RunRecord, all: RunRecord[]): Item {
    const [icon, color] = RUN_ICONS[run.state];
    const tooltip = new vscode.MarkdownString();
    tooltip.appendText(`${run.name}\n\n`);
    tooltip.appendText(runDescription(run, all));
    const current = run.steps.at(-1);
    if (current && isActive(run.state)) {
        tooltip.appendText(`\n${stepText(current, t)}`);
    }
    if (run.error) {
        tooltip.appendText(`\n${run.error}`);
    }
    return item(run.name, {
        id: `run:${run.id}`,
        iconPath: new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined),
        description: runDescription(run, all),
        tooltip,
        contextValue: `run run-${run.state}${run.controllable ? ' controllable' : ''}`,
        run,
        command: command('brokspace.openAgents', t('Open Brok Agents'), run.id),
    });
}

/** Workflows you run, and the skills your agents use. */
export class SkillsTree extends Tree {
    protected skills: SkillInfo[] | undefined;

    constructor(model: BrokspaceModel) {
        super(model);
        // Skills change with shards: reload when the shards do.
        let shards = '';
        model.onDidChange((state) => {
            const now = state.kind === 'ready' ? JSON.stringify(state.status.shards ?? []) : '';
            if (now !== shards) {
                shards = now;
                this.skills = undefined;
            }
        });
    }

    protected async roots(): Promise<Item[]> {
        const root = this.model.root;
        if (!root) {
            return [];
        }
        try {
            this.skills ??= await this.model.brok.skills(root);
        } catch (error) {
            return [item(message(error), { iconPath: new vscode.ThemeIcon('error') })];
        }
        const group = (label: string, userInvoked: boolean): Item[] => {
            const skills = (this.skills ?? []).filter((skill) => skill.user_invoked === userInvoked);
            if (!skills.length) {
                return [];
            }
            return [
                item(label, {
                    collapsibleState: vscode.TreeItemCollapsibleState.Expanded,
                    children: () =>
                        skills.map((skill) =>
                            item(skill.name, {
                                iconPath: new vscode.ThemeIcon(userInvoked ? 'play-circle' : 'symbol-method'),
                                description: skill.source,
                                tooltip: skill.description,
                                contextValue: 'skill',
                                skill: skill.name,
                                command: userInvoked ? command('brokspace.runSkill', t('Run'), skill.name) : undefined,
                            }),
                        ),
                }),
            ];
        };
        return [...group(t('Workflows'), true), ...group(t('Used by agents'), false)];
    }
}
