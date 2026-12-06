// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { message } from './core/brok';
import { memberCondition, relationshipsOf } from './core/members';
import type { LinkStatus, MemberStatus, Memory, Relationship, ShardDetails, ShardInfo, SkillInfo } from './core/protocol';
import { age } from './core/text';
import type { BrokspaceModel } from './model';

const t = vscode.l10n.t;

/** A tree node; inline buttons get the node, so it carries what they act on. */
export type Item = vscode.TreeItem & {
    children?: () => Item[] | Promise<Item[]>;
    memory?: Memory;
    link?: LinkStatus;
    shard?: ShardInfo;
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

/** Installed shards; expand one for its permissions and topics. */
export class ShardsTree extends Tree {
    protected readonly details = new Map<string, ShardDetails | string>();

    protected roots(): Item[] {
        this.details.clear();
        return (this.model.ready?.status.shards ?? []).map((shard) => this.shardItem(shard));
    }

    protected shardItem(shard: ShardInfo): Item {
        return item(shard.name, {
            id: `shard:${shard.name}`,
            iconPath: new vscode.ThemeIcon(
                shard.state === 'missing-binary' ? 'warning' : shard.state === 'disabled' ? 'circle-slash' : 'extensions',
            ),
            description: `${shard.version} · ${shardState(shard)}`,
            tooltip: shard.description,
            contextValue: shard.source === 'builtin' ? 'shard-builtin' : 'shard',
            shard,
            children: () => this.detailItems(shard),
        });
    }

    protected async detailItems(shard: ShardInfo): Promise<Item[]> {
        const root = this.model.root;
        if (!root) {
            return [];
        }
        let details = this.details.get(shard.name);
        if (!details) {
            try {
                details = await this.model.brok.shardInfo(root, shard.name);
            } catch (error) {
                details = message(error);
            }
            this.details.set(shard.name, details);
        }
        if (typeof details === 'string') {
            return [item(details, { iconPath: new vscode.ThemeIcon('error') })];
        }
        const { manifest } = details;
        const permissions = manifest.permissions ?? {};
        const list = (values?: string[]) => (values?.length ? values.join(', ') : t('none'));
        const rows: [string, string, string][] = [
            ['eye', t('Reads'), list(permissions.filesystem?.read)],
            ['edit', t('Writes'), list(permissions.filesystem?.write)],
            ['globe', t('Network'), permissions.network ? t('yes') : t('no')],
            ['terminal', t('Runs'), list(permissions.process)],
            ['radio-tower', t('Listens to'), list(manifest.subscribes_to)],
            ['broadcast', t('Publishes'), list(manifest.publishes_to)],
            ['package', t('Source'), details.source ?? shard.source ?? t('none')],
        ];
        return rows.map(([icon, label, value]) =>
            item(label, { iconPath: new vscode.ThemeIcon(icon), description: value, tooltip: value }),
        );
    }
}

export function shardState(shard: ShardInfo): string {
    switch (shard.state) {
        case 'enabled':
            return t('enabled');
        case 'disabled':
            return t('disabled');
        case 'skills':
            return t('Quick Skills only');
        case 'missing-binary':
            return t('binary missing');
    }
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
