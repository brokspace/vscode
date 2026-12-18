// Brokspace for VS Code. SPDX-License-Identifier: MIT

import MarkdownIt from 'markdown-it';
import * as React from 'react';
import { type ActivityStep, duration } from '../src/core/activity';
import type { AssistantAgents } from '../src/core/assistant-agents';
import {
    CONTEXT_WORD,
    matchSlash,
    ROUTES,
    type Route,
    type SlashEntry,
    type SuggestionNote,
    stepHistory,
    suggestionNote,
} from '../src/core/composer';
import { FOCUSES, LEVELS, type LevelState, levelSummary, levelTitle, MODES } from '../src/core/levels';
import { llmName } from '../src/core/models';
import { checklist, emptyProgress, isActive, type Progress } from '../src/core/onboarding';
import type { SkillInfo } from '../src/core/protocol';
import { mayNameShard, parseShardCommand, type ShardCatalog, type ShardNote, shardPopup } from '../src/core/shard-commands';
import { cite, formatMs } from '../src/core/text';
import { formatTokens } from '../src/core/usage';
import type { Busy, ChatTurn, ContextChip, ContextSource, PackSummary, SettingsSection, TaskDetail } from '../src/webview-protocol';
import { AgentCards, AgentStrip, useAgents } from './agentcards';
import { codicon, type Host, t } from './host';
import { KnowledgeBadges } from './knowledge';
import { LevelPill } from './levelpill';
import { PopMenu } from './menu';
import { ModelPill } from './modelpill';
import { Onboarding, title as stepTitle } from './onboarding';
import { ReviewSteps } from './review';
import { ShardRun } from './shardrun';

// No raw HTML from the model; links open outside (see `onClick`).
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false });

/**
 * The Brokspace chat: questions about the workspace answered by your LLM
 * through brok, grounded in the index, the linked workspaces and the
 * memories, with the sources. `/review`, `/review staged`, `/skill <name>`.
 */
/** `onOpenSettings` is set when the chat lives next to the settings (the sidebar); otherwise Settings opens in an editor tab. */
export function ChatApp({
    host,
    onOpenSettings,
    onOpenHistory,
    reveals,
}: {
    host: Host;
    onOpenSettings?: (section?: SettingsSection) => void;
    /** Shows the History tab next to the chat (the sidebar); otherwise the sidebar is opened on it. */
    onOpenHistory?: () => void;
    /** Changes each time the sidebar is asked to show the chat. */
    reveals?: number;
}): React.ReactElement {
    const [turns, setTurns] = React.useState<ChatTurn[]>([]);
    const [progress, setProgress] = React.useState<Record<string, string>>({});
    const [draft, setDraft] = React.useState('');
    const [chips, setChips] = React.useState<{ items: ContextChip[]; limit: number }>({ items: [], limit: 0 });
    const [announcement, setAnnouncement] = React.useState('');
    const [, setState] = React.useState(host.state);
    const [guide, setGuide] = React.useState<{ progress: Progress; mcpEnabled: boolean; busy?: Busy; task?: TaskDetail }>({
        progress: emptyProgress(),
        mcpEnabled: true,
    });
    const [editor, setEditor] = React.useState<{ file?: string; selection: boolean; sendWith: 'enter' | 'ctrlEnter' }>({
        selection: false,
        sendWith: 'enter',
    });
    // `undefined` until they arrive; `skillsFailed` when brok could not list them.
    const [skills, setSkills] = React.useState<SkillInfo[] | undefined>();
    const [skillsFailed, setSkillsFailed] = React.useState(false);
    // `undefined` until the extension has asked brok.
    const [level, setLevel] = React.useState<LevelState | undefined>();
    const [route, setRoute] = React.useState<Route>('auto');
    // `#`: what can be run, asked each time a `#` message is started; and the model picked for the next run.
    const [shards, setShards] = React.useState<ShardCatalog | undefined>();
    const [shardsFailed, setShardsFailed] = React.useState(false);
    const [runAgent, setRunAgent] = React.useState('');
    // Whether brok can build a Context Pack, and Engineering Knowledge is on.
    const [pack, setPack] = React.useState(host.knowledge.pack);
    const { agents, announcement: agentsAnnouncement } = useAgents(host);
    const [pick, setPick] = React.useState(0);
    const [menuClosed, setMenuClosed] = React.useState(false);
    // Walking back through the prompts of this conversation: `recall` is the position (prompts.length = the draft being written).
    const [recall, setRecall] = React.useState<{ index: number; saved: string } | undefined>();
    const end = React.useRef<HTMLDivElement>(null);
    const log = React.useRef<HTMLElement>(null);
    const input = React.useRef<HTMLTextAreaElement>(null);

    React.useEffect(
        () =>
            host.on((msg) => {
                switch (msg.type) {
                    case 'state':
                        setState(host.state);
                        break;
                    case 'onboarding/state':
                        setGuide({ progress: msg.progress, mcpEnabled: msg.mcpEnabled, busy: msg.busy, task: msg.task });
                        break;
                    case 'editor/state':
                        setEditor({ file: msg.file, selection: msg.selection, sendWith: msg.sendWith });
                        break;
                    case 'context/state':
                        setChips({ items: msg.items, limit: msg.limit });
                        break;
                    case 'chat/state':
                        setTurns(msg.turns);
                        break;
                    case 'level/state':
                        setLevel(msg.level);
                        break;
                    case 'knowledge/state':
                        setPack(msg.knowledge.pack);
                        break;
                    case 'composer/set':
                        // Brokspace: Search the Workspace and Ask Brokspace: the same box, set to one of the routes.
                        setRoute(msg.route);
                        if (msg.draft !== undefined) {
                            // Words already typed are never replaced by the selection of the editor.
                            const words = msg.draft;
                            setDraft((current) => (current.trim() ? current : words));
                        }
                        input.current?.focus();
                        break;
                    case 'chat/turn':
                        setAnnouncement(msg.turn.kind === 'search' ? t('Searching the index') : t('Brokspace is answering'));
                        setTurns((all) => [...all.filter((turn) => turn.id !== msg.turn.id), msg.turn]);
                        break;
                    case 'chat/review':
                        setTurns((all) => all.map((turn) => (turn.id === msg.id ? { ...turn, review: msg.review } : turn)));
                        break;
                    case 'chat/progress':
                        setProgress((all) => ({ ...all, [msg.id]: msg.text }));
                        break;
                    case 'chat/steps':
                        setTurns((all) => all.map((turn) => (turn.id === msg.id ? { ...turn, steps: msg.steps } : turn)));
                        break;
                    case 'chat/chunk':
                        setTurns((all) => all.map((turn) => (turn.id === msg.id ? { ...turn, answer: turn.answer + msg.text } : turn)));
                        break;
                    case 'chat/done':
                        setAnnouncement(
                            msg.turn.error
                                ? t('The answer failed: {0}', msg.turn.error)
                                : msg.turn.cancelled
                                  ? t('The answer was stopped')
                                  : msg.turn.kind === 'search'
                                    ? msg.turn.sources.length === 1
                                        ? t('Search done, 1 result')
                                        : msg.turn.sources.length > 1
                                          ? t('Search done, {0} results', msg.turn.sources.length)
                                          : t('Search done, no results')
                                    : msg.turn.sources.length === 1
                                      ? t('Answer ready, with 1 source')
                                      : msg.turn.sources.length > 1
                                        ? t('Answer ready, with {0} sources', msg.turn.sources.length)
                                        : t('Answer ready'),
                        );
                        setTurns((all) => all.map((turn) => (turn.id === msg.turn.id ? msg.turn : turn)));
                        break;
                }
            }),
        [host],
    );
    // The results of the search already shown from their first one (by the list, which changes with every new turn).
    const shown = React.useRef<ChatTurn['sources'] | undefined>(undefined);
    // biome-ignore lint/correctness/useExhaustiveDependencies: scroll down whenever the conversation grows.
    React.useEffect(() => {
        // An empty conversation starts at the top, where the checklist begins.
        if (!turns.length) {
            return;
        }
        // A finished search lists the best result first: show the list from there, not from its last result.
        const last = turns[turns.length - 1];
        if (last.kind === 'search' && last.done && !last.error && last.sources.length > 0) {
            if (shown.current !== last.sources) {
                shown.current = last.sources;
                showResults(log.current, last.id);
            }
            return;
        }
        end.current?.scrollIntoView({ block: 'end' });
    }, [turns, progress]);
    // biome-ignore lint/correctness/useExhaustiveDependencies: focus on opening, and each time the chat is asked for.
    React.useEffect(() => {
        input.current?.focus();
    }, [reveals]);

    const running = turns.some((turn) => !turn.done);
    // Asked for again, the checklist shows above the conversation too.
    const guiding = isActive(host.state, guide.progress) && (turns.length === 0 || guide.progress.reopened);
    const ready = host.state.kind === 'ready';
    const steps = checklist(host.state, guide.progress, guide.mcpEnabled);
    const nextStep = steps.find((step) => step.status === 'current');
    const required = steps.filter((step) => !step.optional);
    const resumeGuide = () => host.post({ type: 'onboarding/reopen' });
    const send = (text: string) => {
        if (!text.trim() || running) {
            return;
        }
        const shard = shards && parseShardCommand(text, shards.shards);
        host.post({ type: 'chat/send', text, route, shard: shard ? { agent: runAgent || undefined } : undefined });
        setRunAgent('');
        setDraft('');
        setRecall(undefined);
    };
    /** A suggestion fills the composer; it never sends. */
    const suggest = (text: string, attach?: ContextSource) => {
        if (attach) {
            host.post({ type: 'context/add', source: attach });
        }
        setDraft(text);
        input.current?.focus();
    };

    const prompts = turns.map((turn) => turn.question);
    const commands: (SlashEntry & { label: string; description: string })[] = [
        { insert: '/review', args: false, label: '/review', description: t('Review your uncommitted changes') },
        { insert: '/pr', args: false, label: '/pr', description: t('Review the pull request of this branch, step by step') },
        { insert: '/review staged', args: false, label: '/review staged', description: t('Review only the staged changes') },
        { insert: '/review base ', args: true, label: '/review base <ref>', description: t('Review the changes since a branch or commit') },
        { insert: '/search ', args: true, label: '/search <words>', description: t('Find code in the index, without a model') },
        { insert: '/remember ', args: true, label: '/remember <text>', description: t('Save a note to Brokspace memory') },
        { insert: '/skill ', args: true, label: '/skill <name> <task>', description: t('Run a Quick Skill with your model') },
        { insert: '/agent ', args: true, label: '/agent [+skill] <task>', description: t('Start a Brok Agent in the background') },
        { insert: '/agents', args: false, label: '/agents', description: t('Show the Brok Agents that are running or ended') },
        ...(level && level.support !== 'none'
            ? [
                  {
                      insert: '/level ',
                      args: true,
                      label: '/level <level> [focus]',
                      description: t('Work at another level for this conversation'),
                  },
              ]
            : []),
    ];
    // After `/level `: the levels (or brok 0.21's modes) and `default`; after a level and a space, the focuses.
    const levelDraft = draft.toLowerCase();
    const flavor = level?.support;
    const names: readonly string[] = flavor === 'levels' ? LEVELS : MODES;
    const focusFor = /^\/level (\S+) /.exec(levelDraft)?.[1];
    const levelEntries =
        !flavor || flavor === 'none'
            ? []
            : focusFor && (flavor === 'levels' ? names.includes(focusFor) : focusFor === 'specialist')
              ? FOCUSES.map((focus) => ({
                    insert: `/level ${focusFor} ${focus}`,
                    args: false,
                    label: `/level ${focusFor} ${focus}`,
                    description: t('A closer look at {0}', focus),
                }))
              : levelDraft.startsWith('/level ')
                ? [
                      ...names.map((name) => ({
                          insert: name === 'specialist' ? '/level specialist ' : `/level ${name}`,
                          args: name === 'specialist',
                          label: `/level ${name}`,
                          description: flavor === 'levels' ? `${levelTitle(name, t)}: ${levelSummary(name, t)}` : levelSummary(name, t),
                      })),
                      {
                          insert: '/level default',
                          args: false,
                          label: '/level default',
                          description: t('Back to the stored level'),
                      },
                  ]
                : [];
    const skillEntries = draft.toLowerCase().startsWith('/skill ')
        ? (skills ?? [])
              .filter((skill) => skill.user_invoked)
              .map((skill) => ({
                  insert: `/skill ${skill.name} `,
                  args: true,
                  label: `/skill ${skill.name}`,
                  description: skill.description,
              }))
        : [];
    // After `/agent `: the Quick Skills to follow first, as `+name`; the words after them are the task.
    const agentSkillEntries = /^\/agent (?:\+\S+ )*\+?\S*$/i.test(draft)
        ? (skills ?? [])
              .filter((skill) => !draft.split(' ').includes(`+${skill.name}`))
              .map((skill) => ({
                  insert: `${draft.slice(0, draft.lastIndexOf(' ') + 1)}+${skill.name} `,
                  args: true,
                  label: `+${skill.name}`,
                  description: skill.description,
              }))
        : [];
    // A message starting with `#`: a shard to run, or just text.
    const hashDraft = draft.startsWith('#') || mayNameShard(draft);
    const hash = hashDraft && ready ? shardPopup(draft, shards, shardsFailed) : undefined;
    const shardCommand = hashDraft && ready && shards ? parseShardCommand(draft, shards.shards) : undefined;
    const shardDraft = shardCommand?.kind === 'run' ? shardCommand : undefined;
    React.useEffect(() => {
        if (hashDraft && ready) {
            setShardsFailed(false);
            host.rpc<ShardCatalog>('shardCatalog').then(setShards, () => setShardsFailed(true));
        }
    }, [hashDraft, ready, host]);
    // A pick is for one run: another shard or ordinary text starts from the default again.
    const runShard = shardDraft?.shard.name;
    React.useEffect(() => {
        if (!runShard) {
            setRunAgent('');
        }
    }, [runShard]);
    // The popup under the box: `/` commands, or `@` context sources. Each entry knows what choosing it does.
    interface Entry {
        key: string;
        label: string;
        description: string;
        /** The icon of a context source: commands have none. */
        icon?: string;
        run: () => void;
    }
    const sources: [ContextSource, string, string, string][] = [
        ['file', '@file', t('The active file'), 'file-code'],
        ['selection', '@selection', t('The selected code'), 'list-selection'],
        ['diff', '@diff', t('Your uncommitted Git changes'), 'git-compare'],
        ['folder', '@folder', t('A folder you pick'), 'folder-opened'],
        ['tabs', '@tabs', t('The open tabs'), 'multiple-windows'],
        ['diagnostics', '@problems', t('Errors and warnings of the active file'), 'warning'],
        ['pick', '@files', t('Files you pick'), 'files'],
        ['agents', '@agents', t('The state and results of your Brok Agents'), 'layout-panel'],
    ];
    if (pack) {
        sources.push(['pack', '@pack', t('Context Pack: code, decisions and risks for a task'), 'package']);
    }
    const at = CONTEXT_WORD.exec(draft);
    /** Why a source cannot be attached right now; `undefined` when it can. */
    const unavailable = (source: ContextSource): string | undefined => {
        if (source === 'selection') {
            return editor.selection ? undefined : t('Nothing is selected');
        }
        if (source === 'agents') {
            return agents.runs.length ? undefined : t('No agents have run yet');
        }
        return (source === 'file' || source === 'diagnostics') && !editor.file ? t('No file of this folder is open') : undefined;
    };
    const attachNow = (source: ContextSource) => {
        const rest = at ? draft.slice(0, draft.length - at[0].length) + at[1] : draft;
        // A pack is built for what the box says (the extension asks when it says nothing).
        host.post(source === 'pack' ? { type: 'context/add', source, task: rest } : { type: 'context/add', source });
        setDraft(rest);
        input.current?.focus();
    };
    const entries: Entry[] = menuClosed
        ? []
        : at && ready
          ? sources
                .filter(([, label]) => label.startsWith(`@${at[2]?.toLowerCase() ?? ''}`))
                .map(([source, label, description, icon]) => ({ key: label, label, description, icon, run: () => attachNow(source) }))
          : hash
            ? hash.entries.map((entry) => ({
                  key: entry.insert,
                  label: entry.label,
                  description: entry.count
                      ? [t('{0} Quick Skills', entry.count), entry.description].filter(Boolean).join(' · ')
                      : entry.description,
                  run: () => choose(entry),
              }))
            : matchSlash(
                  skillEntries.length
                      ? skillEntries
                      : agentSkillEntries.length
                        ? agentSkillEntries
                        : levelEntries.length
                          ? levelEntries
                          : commands,
                  draft,
              ).map((entry) => ({
                  key: entry.insert,
                  label: (entry as (typeof commands)[number]).label,
                  description: (entry as (typeof commands)[number]).description,
                  run: () => choose(entry),
              }));
    const menu = entries;
    const active = Math.min(pick, Math.max(0, menu.length - 1));
    const skillDraft = draft.toLowerCase().startsWith('/skill ') || draft.toLowerCase().startsWith('/agent ');
    // biome-ignore lint/correctness/useExhaustiveDependencies: fetch the skills when a /skill command is started.
    React.useEffect(() => {
        if (!skillDraft) {
            // The next /skill tries again.
            setSkillsFailed(false);
        } else if (!skills && ready) {
            host.rpc<SkillInfo[]>('skills').then(setSkills, () => setSkillsFailed(true));
        }
    }, [skillDraft, ready]);
    const shardNote = menuClosed || at ? undefined : hash?.note;
    const note =
        menuClosed || !ready
            ? undefined
            : suggestionNote({
                  draft,
                  commands,
                  matches: menu.length,
                  skills: skills?.filter((skill) => skill.user_invoked),
                  skillsFailed,
              });
    const notes: Record<SuggestionNote, string> = {
        'no-command': t('No command matches. Press Enter to send it as a question.'),
        'no-source': t('No context source matches'),
        'no-skill': t('No Quick Skill matches'),
        'skills-loading': t('Loading Quick Skills…'),
        'skills-failed': t('Could not list the Quick Skills. Type the name, or try again.'),
        words: t('Type the words to find'),
        text: t('Type what to remember'),
        ref: t('Type a branch or commit'),
        task: t('Type the task for the Quick Skill'),
        'agent-task': t('Type what the agent should do, or start with + to follow Quick Skills first'),
    };
    const shardNotes: Record<ShardNote, string> = {
        loading: t('Loading shards…'),
        failed: t('Could not list the shards. Enter sends this as text.'),
        'none-installed': t(
            'No installed shard has a Quick Skill to run. Install one from the Shard Hub tab, or with `brok shard install <folder or git URL>`. Enter sends this as text.',
        ),
        'no-shard': t('No shard matches. Enter sends this as text.'),
        'no-skill': t('This shard has no such Quick Skill'),
        'pick-skill': t('Name one of its Quick Skills first: type / after the shard name'),
        task: t('Type the task, or press Enter to apply the Quick Skill to the workspace'),
    };
    const noteText = shardNote ? shardNotes[shardNote] : note && notes[note];
    const placeholders: Record<Route, string> = {
        auto: t('Ask or search, / commands, # shards, @ context'),
        ask: t('Ask a question, / commands, # shards, @ context'),
        search: t('Search by meaning or by name, / for commands'),
    };
    const popupTitle = at ? t('Add context') : hash ? t('Shards') : skillDraft ? t('Quick Skills') : t('Commands');
    // A long list in a short sidebar follows the arrows.
    React.useEffect(() => {
        document.getElementById(`bk-slash-${active}`)?.scrollIntoView({ block: 'nearest' });
    }, [active]);
    const choose = (entry: SlashEntry) => {
        setDraft(entry.insert);
        setPick(0);
        input.current?.focus();
    };
    const keyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.nativeEvent.isComposing) {
            return;
        }
        if (menu.length) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setPick((active + (e.key === 'ArrowDown' ? 1 : menu.length - 1)) % menu.length);
                return;
            }
            if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                e.preventDefault();
                (menu[active] as Entry).run();
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                setMenuClosed(true);
                return;
            }
        }
        if (e.key === 'Escape' && running) {
            e.preventDefault();
            host.post({ type: 'chat/cancel' });
            return;
        }
        // Up and Down walk the earlier prompts only from an empty box or one already being recalled, so editing text is untouched.
        const field = e.currentTarget;
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && prompts.length) {
            const walking = recall !== undefined;
            const atEdge =
                e.key === 'ArrowUp' ? field.selectionStart === 0 && field.selectionEnd === 0 : field.selectionStart === field.value.length;
            if ((walking || !draft) && atEdge) {
                e.preventDefault();
                const from = recall?.index ?? prompts.length;
                const index = stepHistory(prompts, from, e.key === 'ArrowUp' ? 'up' : 'down');
                const saved = recall?.saved ?? draft;
                setRecall(index === prompts.length ? undefined : { index, saved });
                setDraft(index === prompts.length ? saved : (prompts[index] as string));
                return;
            }
        }
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            const modified = e.ctrlKey || e.metaKey;
            if (editor.sendWith === 'ctrlEnter' ? modified : !e.shiftKey && !modified) {
                e.preventDefault();
                send(draft);
            } else if (modified && editor.sendWith === 'enter') {
                // Ctrl+Enter adds a line, the way Shift+Enter does.
                e.preventDefault();
                const at = field.selectionStart;
                setDraft(`${draft.slice(0, at)}\n${draft.slice(field.selectionEnd)}`);
                requestAnimationFrame(() => field.setSelectionRange(at + 1, at + 1));
            }
        }
    };
    const openSettings = (section: SettingsSection = 'overview') =>
        onOpenSettings ? onOpenSettings(section) : host.command('brokspace.settings', section);
    const folder = host.root?.split(/[\\/]/).filter(Boolean).pop();
    const llm = host.state.kind === 'ready' ? llmName(host.state.status.llm) : undefined;

    return (
        <div className="bk-chat">
            <header className="bk-chat-head">
                <span className="bk-chat-title" title={host.root ?? 'Brokspace'}>
                    {folder ?? 'Brokspace'}
                </span>
                <span className="bk-spacer" />
                <div className="bk-chat-actions" role="group" aria-label={t('Assistant actions')}>
                    <button
                        type="button"
                        className={`bk-icon-button ${codicon('rocket')}`}
                        title={t('Getting started')}
                        aria-label={t('Getting started')}
                        onClick={resumeGuide}
                    />
                    <button
                        type="button"
                        className={`bk-icon-button ${codicon('history')}`}
                        title={t('Session history')}
                        aria-label={t('Session history')}
                        onClick={() => (onOpenHistory ? onOpenHistory() : host.command('brokspace.showHistory'))}
                    />
                    <button
                        type="button"
                        className={`bk-icon-button ${codicon('comment-add')}`}
                        title={t('New session')}
                        aria-label={t('New session')}
                        onClick={() => host.post({ type: 'chat/new' })}
                    />
                </div>
            </header>

            <AgentStrip
                agents={agents}
                announcement={agentsAnnouncement}
                host={host}
                onAsk={() => suggest(t('What are my agents doing, and is anything wrong?'), 'agents')}
            />

            <main ref={log} className="bk-chat-log" role="log" aria-label={t('Conversation')} aria-live="off" aria-busy={running}>
                <div className="bk-sr-only" role="status" aria-live="polite">
                    {announcement}
                </div>
                {guiding && (
                    <Onboarding
                        host={host}
                        progress={guide.progress}
                        mcpEnabled={guide.mcpEnabled}
                        busy={guide.busy}
                        task={guide.task}
                        onOpenSettings={openSettings}
                        onSuggest={(text) => suggest(text)}
                    />
                )}
                {host.state.kind === 'loading' && (
                    <div className="bk-chat-empty">
                        <p>
                            <span className={`${codicon('loading')} codicon-modifier-spin`} aria-hidden="true" /> {t('Checking brok…')}
                        </p>
                    </div>
                )}
                {!ready && !guiding && host.state.kind !== 'loading' && (
                    <div className="bk-chat-empty">
                        <p>{t('Brokspace is not ready in this folder yet.')}</p>
                        {nextStep && (
                            <p className="bk-muted">
                                {t(
                                    '{0} of {1} done. Next: {2}',
                                    required.filter((step) => step.status === 'done').length,
                                    required.length,
                                    stepTitle(nextStep.id),
                                )}
                            </p>
                        )}
                        <button type="button" className="bk-button" onClick={resumeGuide}>
                            {t('Continue setup')}
                        </button>
                    </div>
                )}
                {ready && turns.length === 0 && (
                    <div className="bk-chat-empty">
                        <span className={`bk-chat-mark ${codicon('comment-discussion')}`} aria-hidden="true" />
                        <p className="bk-chat-lead">{t('Ask or search this workspace. Answers cite the code they come from.')}</p>
                        <div className="bk-suggestions">
                            {[
                                t('How is this project structured?'),
                                t('Where is authentication handled?'),
                                t('What changed recently and why?'),
                            ].map((suggestion) => (
                                <button key={suggestion} type="button" className="bk-suggestion" onClick={() => suggest(suggestion)}>
                                    {suggestion}
                                </button>
                            ))}
                            {editor.selection && (
                                <button
                                    type="button"
                                    className="bk-suggestion"
                                    onClick={() => suggest(t('Explain the attached code'), 'selection')}
                                >
                                    <span className={codicon('list-selection')} aria-hidden="true" /> {t('Explain the selected code')}
                                </button>
                            )}
                            {editor.file && (
                                <button
                                    type="button"
                                    className="bk-suggestion"
                                    onClick={() => suggest(t('What does the attached file do?'), 'file')}
                                >
                                    <span className={codicon('file-code')} aria-hidden="true" /> {t('What does {0} do?', editor.file)}
                                </button>
                            )}
                            <button type="button" className="bk-suggestion" onClick={() => suggest('/review')}>
                                <span className={codicon('checklist')} aria-hidden="true" /> {t('Review my changes')}
                            </button>
                        </div>
                    </div>
                )}
                {turns.map((turn) => (
                    <Turn key={turn.id} turn={turn} progress={progress[turn.id]} host={host} busy={running} agents={agents} />
                ))}
                <div ref={end} />
            </main>

            {(menu.length > 0 || noteText) && (
                <div className="bk-slash">
                    <div className="bk-slash-title" aria-hidden="true">
                        {popupTitle}
                    </div>
                    {menu.length > 0 && (
                        <div id="bk-slash-menu" role="listbox" aria-label={popupTitle}>
                            {menu.map((entry, i) => (
                                <div
                                    key={entry.key}
                                    id={`bk-slash-${i}`}
                                    role="option"
                                    tabIndex={-1}
                                    aria-selected={i === active}
                                    className={`bk-slash-item ${i === active ? 'bk-slash-on' : ''}`}
                                    onMouseDown={(e) => {
                                        e.preventDefault();
                                        entry.run();
                                    }}
                                >
                                    <code>
                                        {entry.icon && <span className={codicon(entry.icon)} aria-hidden="true" />}
                                        {entry.label}
                                    </code>
                                    <span>{entry.description}</span>
                                </div>
                            ))}
                        </div>
                    )}
                    {/* Always present while the popup is, so that a change is announced. */}
                    <div className="bk-slash-note" role="status">
                        {noteText}
                    </div>
                    {shardNote === 'none-installed' && (
                        <button type="button" className="bk-link-button" onClick={() => host.command('brokspace.showShardHub')}>
                            {t('Open the Shard Hub')}
                        </button>
                    )}
                </div>
            )}

            {/* Nothing can be asked before setup: the checklist gets the room. */}
            {(ready || turns.length > 0) && (
                <form
                    className="bk-composer"
                    onSubmit={(e) => {
                        e.preventDefault();
                        send(draft);
                    }}
                >
                    <RouteToggle route={route} onChange={setRoute} />
                    {chips.items.length > 0 && (
                        <ul className="bk-chips" aria-label={t('Context for your next question')}>
                            {chips.items.map((chip) => (
                                <Chip key={chip.id} chip={chip} host={host} />
                            ))}
                        </ul>
                    )}
                    {chips.items.map((chip) => chip.pack && <PackContents key={chip.id} id={chip.id} pack={chip.pack} host={host} />)}
                    <textarea
                        ref={input}
                        rows={Math.min(8, Math.max(2, draft.split('\n').length))}
                        value={draft}
                        disabled={!ready}
                        placeholder={placeholders[route]}
                        aria-label={route === 'search' ? t('Search the workspace') : t('Ask Brokspace')}
                        onChange={(e) => {
                            setDraft(e.currentTarget.value);
                            setPick(0);
                            setMenuClosed(false);
                            setRecall(undefined);
                        }}
                        onKeyDown={keyDown}
                        role="combobox"
                        aria-expanded={menu.length > 0}
                        aria-controls="bk-slash-menu"
                        aria-autocomplete="list"
                        aria-activedescendant={menu.length ? `bk-slash-${active}` : undefined}
                    />
                    {shardDraft && shards && menu.length === 0 && (
                        <ShardRun
                            skill={shardDraft.skill}
                            catalog={shards}
                            agent={runAgent}
                            onAgent={setRunAgent}
                            attached={chips.items.length > 0}
                            onManage={() => openSettings('model')}
                        />
                    )}
                    <div className="bk-composer-bar">
                        <PopMenu
                            label={t('Add context: files, selection, Git changes, problems')}
                            triggerClassName="bk-context-button"
                            trigger={<span className={codicon('add')} aria-hidden="true" />}
                            items={sources.map(([source, , description, icon]) => ({
                                id: source,
                                icon,
                                label: description,
                                hint: unavailable(source),
                                disabled: !ready || !!unavailable(source),
                                run: () =>
                                    host.post(
                                        source === 'pack' ? { type: 'context/add', source, task: draft } : { type: 'context/add', source },
                                    ),
                            }))}
                            up
                        />
                        <LevelPill host={host} state={level} busy={running} onThisChat={(text) => suggest(text)} />
                        <span className="bk-spacer" />
                        <ModelPill
                            host={host}
                            model={llm}
                            busy={running}
                            onOpenSettings={openSettings}
                            onIndexOnly={() => {
                                setRoute('search');
                                input.current?.focus();
                            }}
                        />
                        {running ? (
                            <button
                                type="button"
                                className={`bk-send ${codicon('debug-stop')}`}
                                title={t('Stop')}
                                aria-label={t('Stop')}
                                onClick={() => host.post({ type: 'chat/cancel' })}
                            />
                        ) : (
                            <button
                                type="submit"
                                className={`bk-send ${codicon('send')}`}
                                title={t('Send')}
                                aria-label={t('Send')}
                                disabled={!draft.trim() || !ready}
                            />
                        )}
                    </div>
                </form>
            )}
        </div>
    );
}

function Turn({
    turn,
    progress,
    host,
    busy,
    agents,
}: {
    turn: ChatTurn;
    progress?: string;
    host: Host;
    busy: boolean;
    agents: AssistantAgents;
}): React.ReactElement {
    const html = React.useMemo(() => markdown.render(turn.answer), [turn.answer]);
    const [copied, setCopied] = React.useState(false);
    // Retrying keeps the route the turn went by; the other one is offered when the Assistant picked.
    const again: Route = turn.auto ? 'auto' : turn.kind === 'search' ? 'search' : 'ask';
    const other: Route = turn.kind === 'search' ? 'ask' : 'search';
    // `/agents` draws the runs themselves while they are known; its text is what is kept when they are not.
    const followed = !!turn.agents?.ids.some((id) => agents.runs.some((run) => run.id === id));
    const copy = () => {
        host.rpc('copy', turn.answer).then(
            () => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
            },
            () => undefined,
        );
    };
    return (
        <article className="bk-turn" data-turn={turn.id}>
            <div className="bk-question">{turn.question}</div>
            {turn.context && turn.context.length > 0 && (
                <div className="bk-turn-context">
                    <span className={codicon('attach')} aria-hidden="true" /> {t('Context')}: {turn.context.join(', ')}
                </div>
            )}
            {turn.steps && turn.steps.length > 0 && <Activity steps={turn.steps} running={!turn.done} host={host} />}
            <div className="bk-answer">
                {!turn.done && !turn.answer && (
                    <div className="bk-progress">
                        <span className={`${codicon('loading')} codicon-modifier-spin`} aria-hidden="true" /> {progress ?? t('Thinking…')}
                    </div>
                )}
                {turn.answer && !(turn.kind === 'agents' && followed) && (
                    <div
                        className="bk-markdown"
                        // biome-ignore lint/security/noDangerouslySetInnerHtml: markdown-it with html disabled escapes the model's text.
                        dangerouslySetInnerHTML={{ __html: html }}
                        onClick={(e) => {
                            const link = (e.target as HTMLElement).closest('a');
                            if (link?.href) {
                                e.preventDefault();
                                host.openExternal(link.href);
                            }
                        }}
                    />
                )}
                {turn.agents && <AgentCards ids={turn.agents.ids} agents={agents} host={host} />}
                {turn.review && <ReviewSteps review={turn.review} host={host} />}
                {turn.kind === 'agent' && turn.done && !turn.error && !followed && (
                    <div className="bk-muted">
                        {t('Brok Agents no longer follows this agent. Open Brok Agents to see the runs of this session.')}
                    </div>
                )}
                {turn.error && (
                    <div className="bk-turn-error">
                        <span className={codicon('error')} aria-hidden="true" /> {turn.error}
                        <button
                            type="button"
                            className="bk-link-button"
                            onClick={() =>
                                host.command('brokspace.reportBug', {
                                    repo: turn.kind === 'ask' ? 'brok-agent' : 'brok',
                                    title: `${turn.kind}: ${turn.error?.split('\n')[0].slice(0, 80)}`,
                                    whatHappened: turn.error,
                                    steps: turn.question,
                                })
                            }
                        >
                            {t('Report a Bug')}
                        </button>
                    </div>
                )}
                {turn.fallbackFrom && (
                    <div className="bk-muted" role="note">
                        {t(
                            '{0} did not answer (out of quota, rate limited, unreachable or timed out), so your fallback model answered.',
                            turn.fallbackFrom,
                        )}
                    </div>
                )}
                {turn.cancelled && <div className="bk-muted">{t('Stopped.')}</div>}
                {turn.sources.length > 0 && (
                    <div className="bk-sources">
                        <div className="bk-sources-title">
                            {turn.kind === 'search' ? t('Results') : turn.local ? t('Found in the index') : t('Sources')}
                        </div>
                        <ul>
                            {turn.sources.map((source) => (
                                <li key={cite(source)}>
                                    <button
                                        type="button"
                                        className="bk-source"
                                        title={`${source.path}:${source.start_line}-${source.end_line}`}
                                        onClick={() =>
                                            host.post({
                                                type: 'open',
                                                path: source.path,
                                                line: source.start_line,
                                                endLine: source.end_line,
                                            })
                                        }
                                    >
                                        <span className="bk-source-head">
                                            <span
                                                className={codicon(
                                                    source.kind === 'memory' || source.path.includes('memory') ? 'library' : 'file-code',
                                                )}
                                                aria-hidden="true"
                                            />
                                            {source.kind === 'memory' && source.symbol ? (
                                                // A memory is known by its title: its file is a name made for brok.
                                                <code>{source.symbol}</code>
                                            ) : (
                                                <>
                                                    <code>{cite({ ...source, path: source.path.split('/').pop() ?? source.path })}</code>
                                                    {source.symbol && <span className="bk-source-symbol">· {source.symbol}</span>}
                                                    {source.partition && (
                                                        <span className="bk-source-symbol">
                                                            <span className={codicon('link')} aria-hidden="true" /> {source.partition}
                                                        </span>
                                                    )}
                                                    {source.path.includes('/') && (
                                                        <span className="bk-source-path">{source.path.replace(/\/[^/]*$/, '')}</span>
                                                    )}
                                                </>
                                            )}
                                        </span>
                                        {source.excerpt && source.excerpt !== source.symbol && (
                                            <span className="bk-source-excerpt">{source.excerpt}</span>
                                        )}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
                {turn.done && (
                    <div className="bk-turn-foot">
                        {turn.answer && (
                            <button type="button" className="bk-foot-button" onClick={copy}>
                                <span className={codicon(copied ? 'check' : 'copy')} aria-hidden="true" />{' '}
                                {copied ? t('Copied') : t('Copy')}
                            </button>
                        )}
                        {/* Starting the same agent again would be a second agent: Retry is not offered for it. */}
                        {turn.kind !== 'agent' && (
                            <button
                                type="button"
                                className="bk-foot-button"
                                disabled={busy}
                                title={turn.kind === 'search' ? t('Search again') : t('Ask this question again')}
                                onClick={() => host.post({ type: 'chat/send', text: turn.question, route: again, shard: turn.shard })}
                            >
                                <span className={codicon('refresh')} aria-hidden="true" /> {t('Retry')}
                            </button>
                        )}
                        {turn.auto && (
                            <button
                                type="button"
                                className="bk-foot-button"
                                disabled={busy}
                                title={
                                    turn.kind === 'search'
                                        ? t('The Assistant searched the index. Ask your model instead')
                                        : t('The Assistant asked your model. Search the index instead')
                                }
                                onClick={() => host.post({ type: 'chat/send', text: turn.question, route: other })}
                            >
                                <span className={codicon(turn.kind === 'search' ? 'comment-discussion' : 'search')} aria-hidden="true" />{' '}
                                {turn.kind === 'search' ? t('Ask instead') : t('Search instead')}
                            </button>
                        )}
                        <span className="bk-spacer" />
                        {turn.usage && (
                            <span
                                className="bk-turn-usage"
                                title={t(
                                    'Tokens the provider reported: {0} in, {1} out',
                                    turn.usage.input.toLocaleString(),
                                    turn.usage.output.toLocaleString(),
                                )}
                            >
                                {t('{0} in · {1} out', formatTokens(turn.usage.input), formatTokens(turn.usage.output))}
                            </span>
                        )}
                        {turn.model && <span className="bk-turn-model">{turn.model}</span>}
                    </div>
                )}
            </div>
        </article>
    );
}

/**
 * Scrolls the conversation to the start of the search `id`, so the question and the first (best) result are in view.
 * When something above the results (a long question, attached context) would push them out of view, the results start the view.
 */
function showResults(log: HTMLElement | null, id: string): void {
    const turn = log?.querySelector(`[data-turn="${CSS.escape(id)}"]`);
    if (!log || !turn) {
        return;
    }
    turn.scrollIntoView({ block: 'start' });
    const first = turn.querySelector('.bk-source');
    if (first && first.getBoundingClientRect().bottom > log.getBoundingClientRect().bottom) {
        turn.querySelector('.bk-sources')?.scrollIntoView({ block: 'start' });
    }
}

/** One attached item: what it is, what was done to it, and how long it stays. */
function Chip({ chip, host }: { chip: ContextChip; host: Host }): React.ReactElement {
    const notes = [
        chip.omitted ? t('left out: too much context') : undefined,
        chip.truncated ? t('shortened') : undefined,
        chip.redactions ? t('{0} secrets hidden', chip.redactions) : undefined,
        chip.external ? t('outside the workspace') : undefined,
    ].filter(Boolean);
    const icon =
        chip.kind === 'selection'
            ? 'list-selection'
            : chip.kind === 'diagnostics'
              ? 'warning'
              : chip.kind === 'diff'
                ? 'git-compare'
                : chip.kind === 'agents'
                  ? 'layout-panel'
                  : chip.kind === 'pack'
                    ? 'package'
                    : 'file-code';
    return (
        <li className={`bk-chip ${chip.omitted ? 'bk-chip-omitted' : ''}`}>
            <span className={codicon(icon)} aria-hidden="true" />
            <span className="bk-chip-label" title={chip.label}>
                {chip.label}
            </span>
            {notes.length > 0 && <span className="bk-chip-note">{notes.join(', ')}</span>}
            <button
                type="button"
                className={`bk-icon-button ${codicon(chip.persistent ? 'pinned' : 'pin')}`}
                aria-pressed={chip.persistent}
                title={
                    chip.persistent
                        ? t('Kept for the whole conversation: click to use it for the next question only')
                        : t('Next question only: click to keep it for the whole conversation')
                }
                aria-label={`${chip.persistent ? t('Kept for the conversation') : t('Next question only')}: ${chip.label}`}
                onClick={() => host.post({ type: 'context/pin', id: chip.id })}
            />
            <button
                type="button"
                className={`bk-icon-button ${codicon('close')}`}
                title={t('Remove')}
                aria-label={`${t('Remove')}: ${chip.label}`}
                onClick={() => host.post({ type: 'context/remove', id: chip.id })}
            />
        </li>
    );
}

function indexLabel(status: string): string {
    switch (status) {
        case 'current':
            return t('Index up to date');
        case 'stale':
            return t('Index out of date');
        case 'partial':
            return t('Index partly built');
        case 'missing':
            return t('No index: no code is in this pack');
        default:
            return status;
    }
}

function sectionLabel(section: string): string {
    switch (section) {
        case 'decisions':
            return t('Decisions and facts');
        case 'risks':
            return t('Risks and to review');
        case 'conventions':
            return t('Conventions');
        case 'code':
            return t('Code and documentation');
        case 'changes':
            return t('Recent changes');
        case 'pockets':
            return t('Pocket contexts');
        default:
            return section;
    }
}

/** What a Context Pack holds, before it is sent: every item with why it is there, pins and drops, pockets, and brok's notes. Text only. */
function PackContents({ id, pack, host }: { id: string; pack: PackSummary; host: Host }): React.ReactElement {
    const pinned = pack.items.filter((item) => item.pinned);
    const rest = pack.items.filter((item) => !item.pinned);
    const sections = [...new Set(rest.map((item) => item.section))];
    const kept = pack.items.filter((item) => !item.dropped).length;
    const list = (items: PackSummary['items']) => (
        <ul>
            {items.map((item) => (
                <PackEntry key={item.index} id={id} item={item} arrangeable={pack.arrangeable} host={host} />
            ))}
        </ul>
    );
    return (
        <div className="bk-pack">
            <div className={`bk-pack-index ${pack.indexStatus === 'current' ? '' : 'bk-pack-warn'}`}>
                {indexLabel(pack.indexStatus)}
                {pack.staleFiles.length > 0 && `: ${pack.staleFiles.join(', ')}`}
            </div>
            {pack.notes.map((note) => (
                <div key={note} className="bk-pack-note">
                    {note}
                </div>
            ))}
            {pack.compareNote && <div className="bk-pack-note">{pack.compareNote}</div>}
            {!pack.arrangeable && pack.items.length > 0 && (
                <div className="bk-pack-note">{t('This brok does not give the text of each item: pin and drop need a newer brok.')}</div>
            )}
            <details>
                <summary>
                    {pack.items.length === 1 ? t('1 item in the pack') : t('{0} items in the pack', pack.items.length)}
                    {kept < pack.items.length && `, ${t('{0} dropped', pack.items.length - kept)}`}
                    {pack.omitted > 0 && `, ${t('{0} left out', pack.omitted)}`}
                </summary>
                <div className="bk-pack-actions">
                    <button type="button" className="bk-link-button" onClick={() => host.post({ type: 'context/copyPack', id })}>
                        {t('Copy the pack')}
                    </button>
                </div>
                {pack.pockets.length > 0 && (
                    <div>
                        <div className="bk-pack-section">{t('Pocket contexts in this workspace')}</div>
                        <ul aria-label={t('Pocket contexts in this workspace')}>
                            {pack.pockets.map((pocket) => (
                                <li key={pocket.name} className={pocket.active ? undefined : 'bk-pack-dropped'}>
                                    <code>{pocket.name}</code>{' '}
                                    <span className="bk-badge">{pocket.active ? t('active') : t('inactive')}</span>{' '}
                                    {pocket.active && (
                                        <span className="bk-pack-title">{t('{0} used, {1} left out', pocket.used, pocket.leftOut)}</span>
                                    )}
                                    <WhyChips why={pocket.reasons} />
                                    {pocket.index !== undefined && pocket.sources > 0 && (
                                        <button
                                            type="button"
                                            className="bk-link-button"
                                            aria-label={t('Open the sources of {0}', pocket.name)}
                                            onClick={() => host.post({ type: 'context/openPocket', id, index: pocket.index as number })}
                                        >
                                            {t('Sources')}
                                        </button>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
                {!pack.installedKnown && pack.pockets.length > 0 && (
                    <div className="bk-pack-note">
                        {t('This brok cannot list installed pockets (brok shard list --json): only those the pack used are shown.')}
                    </div>
                )}
                <div className={pack.compare ? 'bk-pack-compare' : undefined}>
                    <section aria-label={pack.compare ? t('Pack sent ({0} engine)', pack.engine) : t('Items in the pack')}>
                        {pack.compare && <div className="bk-pack-section">{t('Sent: {0} engine', pack.engine)}</div>}
                        {pinned.length > 0 && (
                            <div>
                                <div className="bk-pack-section">{t('Pinned')}</div>
                                {list(pinned)}
                            </div>
                        )}
                        {sections.map((section) => (
                            <div key={section}>
                                <div className="bk-pack-section">{sectionLabel(section)}</div>
                                {list(rest.filter((item) => item.section === section))}
                            </div>
                        ))}
                    </section>
                    {pack.compare && (
                        <section aria-label={t('{0} engine, for comparison', pack.compare.engine)}>
                            <div className="bk-pack-section">{t('{0} engine, for comparison (not sent)', pack.compare.engine)}</div>
                            <ul>
                                {pack.compare.items.map((item) => (
                                    <li key={`${item.section}:${item.ref}`} title={item.why.join('; ')}>
                                        <span>{item.ref}</span>
                                        {!item.shared && <span className="bk-badge">{t('only here')}</span>}
                                        {item.pocket && <span className="bk-badge">{t('pocket {0}', item.pocket)}</span>}
                                        <WhyChips why={item.why} />
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}
                </div>
            </details>
        </div>
    );
}

function WhyChips({ why }: { why: string[] }): React.ReactElement | null {
    return why.length ? (
        <span className="bk-pack-why">
            <span className="bk-sr-only">{t('Why:')} </span>
            {why.map((reason) => (
                <span key={reason} className="bk-pack-chip">
                    {reason}
                </span>
            ))}
        </span>
    ) : null;
}

/** One item of the pack: what it is, why it is there, and the pin and drop buttons. */
function PackEntry({
    id,
    item,
    arrangeable,
    host,
}: {
    id: string;
    item: PackSummary['items'][number];
    arrangeable: boolean;
    host: Host;
}): React.ReactElement {
    const act = (action: 'pin' | 'unpin' | 'drop' | 'restore') => host.post({ type: 'context/packItem', id, index: item.index, action });
    return (
        <li className={item.dropped ? 'bk-pack-dropped' : undefined} title={item.why.join('; ')}>
            {item.open ? (
                <button
                    type="button"
                    className="bk-link-button"
                    onClick={() => host.post({ type: 'context/openPackItem', id, index: item.index })}
                >
                    {item.ref}
                </button>
            ) : (
                <span>{item.ref}</span>
            )}
            {item.title && !item.ref.startsWith(item.title) && <span className="bk-pack-title"> {item.title}</span>}
            <KnowledgeBadges
                status={item.status}
                // All code and history comes from the repository: no need to say so on each.
                standing={item.section === 'code' || item.section === 'changes' ? undefined : item.standing}
            />
            {item.pocket && <span className="bk-badge">{t('pocket {0}', item.pocket)}</span>}
            {item.stale && <span className="bk-badge">{t('stale')}</span>}
            {item.dropped && <span className="bk-badge">{t('dropped')}</span>}
            <WhyChips why={item.why} />
            {arrangeable && (
                <span className="bk-pack-buttons">
                    <button
                        type="button"
                        className="bk-icon-button"
                        aria-pressed={item.pinned}
                        aria-label={item.pinned ? t('Unpin {0}', item.ref) : t('Pin {0} to the top', item.ref)}
                        title={item.pinned ? t('Unpin') : t('Pin to the top')}
                        disabled={item.dropped}
                        onClick={() => act(item.pinned ? 'unpin' : 'pin')}
                    >
                        <span className={codicon(item.pinned ? 'pinned' : 'pin')} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        className="bk-icon-button"
                        aria-label={item.dropped ? t('Put {0} back in the pack', item.ref) : t('Drop {0} from the pack', item.ref)}
                        title={item.dropped ? t('Put back') : t('Drop')}
                        onClick={() => act(item.dropped ? 'restore' : 'drop')}
                    >
                        <span className={codicon(item.dropped ? 'discard' : 'close')} aria-hidden="true" />
                    </button>
                </span>
            )}
        </li>
    );
}

/** What the assistant did for one turn: compact steps, each with what it touched and how it ended. */
function Activity({ steps, running, host }: { steps: ActivityStep[]; running: boolean; host: Host }): React.ReactElement {
    const kinds = {
        read: { icon: 'eye', label: t('Read only') },
        network: { icon: 'cloud-upload', label: t('Sent to your model') },
        write: { icon: 'edit', label: t('Changes something') },
    } as const;
    const states = {
        running: { icon: `${codicon('loading')} codicon-modifier-spin`, label: t('Running') },
        done: { icon: codicon('check'), label: t('Done') },
        failed: { icon: codicon('error'), label: t('Failed') },
        cancelled: { icon: codicon('circle-slash'), label: t('Stopped') },
    } as const;
    const open = (resource: string) => {
        const match = /^(.*):(\d+)-(\d+)$/.exec(resource);
        if (match) {
            host.post({ type: 'open', path: match[1] as string, line: Number(match[2]), endLine: Number(match[3]) });
        }
    };
    return (
        <details className="bk-activity" open={running}>
            <summary>{steps.length === 1 ? t('Activity: 1 step') : t('Activity: {0} steps', steps.length)}</summary>
            <ol className="bk-steps">
                {steps.map((step) => (
                    <li key={step.id} className={`bk-step bk-step-${step.status}`}>
                        <span className={states[step.status].icon} role="img" aria-label={states[step.status].label} />
                        <div className="bk-step-body">
                            <div>
                                {step.label}
                                <span className="bk-step-meta">
                                    {' '}
                                    <span className={codicon(kinds[step.kind].icon)} aria-hidden="true" /> {kinds[step.kind].label}
                                    {step.endedAt !== undefined && ` · ${formatMs(duration(step))}`}
                                    {step.approval && ` · ${t('approved by typing the command')}`}
                                </span>
                            </div>
                            {step.error && <div className="bk-step-error">{step.error}</div>}
                            {step.resources.length > 0 && (
                                <ul className="bk-step-resources">
                                    {step.resources.map((resource) => (
                                        <li key={resource}>
                                            {/^.*:\d+-\d+$/.test(resource) ? (
                                                <button type="button" className="bk-link-button" onClick={() => open(resource)}>
                                                    <code>{resource}</code>
                                                </button>
                                            ) : (
                                                <code>{resource}</code>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </li>
                ))}
            </ol>
        </details>
    );
}

/** What the message box does with a message: the Assistant decides, answers with the LLM, or only searches. */
function RouteToggle({ route, onChange }: { route: Route; onChange: (route: Route) => void }): React.ReactElement {
    const routes: Record<Route, { icon: string; label: string; hint: string }> = {
        auto: {
            icon: 'sparkle',
            label: t('Auto'),
            hint: t('The Assistant decides: a question is answered by your model, a few words are searched in the index'),
        },
        ask: { icon: 'comment-discussion', label: t('Ask'), hint: t('Answer with your model, from the index, with sources') },
        search: { icon: 'search', label: t('Search'), hint: t('List what the index finds, without the model') },
    };
    const move = (event: React.KeyboardEvent, from: Route) => {
        const step =
            event.key === 'ArrowRight' || event.key === 'ArrowDown'
                ? 1
                : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                  ? ROUTES.length - 1
                  : 0;
        const edge = event.key === 'Home' ? ROUTES[0] : event.key === 'End' ? ROUTES[ROUTES.length - 1] : undefined;
        if (step || edge) {
            event.preventDefault();
            const next = (edge ?? ROUTES[(ROUTES.indexOf(from) + step) % ROUTES.length]) as Route;
            onChange(next);
            requestAnimationFrame(() => document.getElementById(`bk-route-${next}`)?.focus());
        }
    };
    return (
        <div className="bk-route" role="radiogroup" aria-label={t('What to do with your message')}>
            {ROUTES.map((name) => (
                <button
                    key={name}
                    type="button"
                    role="radio"
                    id={`bk-route-${name}`}
                    aria-checked={route === name}
                    aria-label={routes[name].label}
                    tabIndex={route === name ? 0 : -1}
                    title={`${routes[name].label}: ${routes[name].hint}`}
                    className={`bk-route-option ${route === name ? 'bk-route-on' : ''}`}
                    onClick={() => onChange(name)}
                    onKeyDown={(event) => move(event, name)}
                >
                    <span className={codicon(routes[name].icon)} aria-hidden="true" />
                    <span className="bk-route-text">{routes[name].label}</span>
                </button>
            ))}
        </div>
    );
}
