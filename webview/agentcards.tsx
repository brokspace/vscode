// Brokspace for VS Code. SPDX-License-Identifier: MIT

import MarkdownIt from 'markdown-it';
import * as React from 'react';
import {
    type AssistantAgents,
    activeBriefs,
    announcements,
    doingText,
    elapsedText,
    NO_AGENTS,
    type RunBrief,
    STRIP_ROWS,
    summaryText,
} from '../src/core/assistant-agents';
import { formatDuration, isActive, stateText, stepStateText, stepText, timeline } from '../src/core/runs';
import { STATE_ICON } from './agents';
import { codicon, type Host, t } from './host';

// No raw HTML from an agent's answer either; links open outside.
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false });

/** Announcements that come within this long of each other are said once. */
const ANNOUNCE_MS = 800;

/**
 * The named runs, as the extension sends them, and what a screen reader hears of
 * them: a run that began, paused, resumed or ended, once per burst; never a step.
 */
export function useAgents(host: Host): { agents: AssistantAgents; announcement: string } {
    const [agents, setAgents] = React.useState<AssistantAgents>(NO_AGENTS);
    const [announcement, setAnnouncement] = React.useState('');
    const before = React.useRef<RunBrief[] | undefined>(undefined);
    const buffer = React.useRef<string[]>([]);
    const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    React.useEffect(
        () =>
            host.on((msg) => {
                if (msg.type !== 'assistant/agents') {
                    return;
                }
                // The first message is the state of the moment, not news.
                const said = announcements(before.current, msg.agents.runs, t);
                before.current = msg.agents.runs;
                setAgents(msg.agents);
                if (said.length) {
                    buffer.current.push(...said.map((entry) => entry.text));
                    clearTimeout(timer.current);
                    timer.current = setTimeout(() => {
                        const texts = buffer.current.splice(0);
                        const shown = texts.slice(0, 3).join('. ');
                        setAnnouncement(texts.length > 3 ? t('{0}, and {1} more changes', shown, texts.length - 3) : shown);
                    }, ANNOUNCE_MS);
                }
            }),
        [host],
    );
    React.useEffect(() => () => clearTimeout(timer.current), []);
    return { agents, announcement };
}

/** A clock that ticks once a second while a run is active, so that elapsed times move. */
function useNow(active: boolean): number {
    const [now, setNow] = React.useState(Date.now());
    React.useEffect(() => {
        if (!active) {
            return undefined;
        }
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [active]);
    return now;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function control(host: Host, action: 'pause' | 'resume' | 'stop', run: RunBrief): void {
    host.rpc('agentsControl', action, run.id).catch((error) => host.notify('error', message(error)));
}

const open = (host: Host, run?: RunBrief) => host.command('brokspace.openAgents', ...(run ? [run.id] : []));

/** Pause or continue, and stop: for a run that is not over. Stop asks first (the extension does). */
function RunControls({ run, host, compact }: { run: RunBrief; host: Host; compact?: boolean }): React.ReactElement | null {
    if (!isActive(run.state)) {
        return null;
    }
    const paused = run.state === 'paused';
    const toggle = paused ? 'resume' : 'pause';
    const toggleText = paused ? t('Resume') : t('Pause');
    if (compact) {
        return (
            <span className="bk-agent-actions">
                <button
                    type="button"
                    className={`bk-icon-button ${codicon(paused ? 'debug-continue' : 'debug-pause')}`}
                    title={`${toggleText}: ${run.name}`}
                    aria-label={`${toggleText}: ${run.name}`}
                    onClick={() => control(host, toggle, run)}
                />
                <button
                    type="button"
                    className={`bk-icon-button ${codicon('debug-stop')}`}
                    title={`${t('Stop')}: ${run.name}`}
                    aria-label={`${t('Stop')}: ${run.name}`}
                    onClick={() => control(host, 'stop', run)}
                />
            </span>
        );
    }
    return (
        <>
            <button type="button" className="bk-foot-button" onClick={() => control(host, toggle, run)}>
                <span className={codicon(paused ? 'debug-continue' : 'debug-pause')} aria-hidden="true" /> {toggleText}
            </button>
            <button type="button" className="bk-foot-button" onClick={() => control(host, 'stop', run)}>
                <span className={codicon('debug-stop')} aria-hidden="true" /> {t('Stop')}
            </button>
        </>
    );
}

function StateIcon({ run }: { run: Pick<RunBrief, 'state'> }): React.ReactElement {
    return <span className={`bk-agent-status ${codicon(STATE_ICON[run.state])}`} data-state={run.state} aria-hidden="true" />;
}

/**
 * The strip above the message box: the agents that are running, waiting or paused, with
 * what each is doing, and the controls. Nothing shows while none is; the status region
 * is always there so that a change is spoken (a region that appears with its text is not).
 */
export function AgentStrip({
    agents,
    announcement,
    host,
    onAsk,
}: {
    agents: AssistantAgents;
    announcement: string;
    host: Host;
    onAsk(): void;
}): React.ReactElement {
    const active = activeBriefs(agents.runs);
    const rows = active.slice(0, STRIP_ROWS);
    const more = active.length - rows.length;
    const summary = summaryText(active, t);
    return (
        <div className="bk-agents">
            <div className="bk-sr-only" role="status" aria-live="polite">
                {announcement}
            </div>
            {active.length > 0 && (
                <section className="bk-agents-strip" aria-label={t('Brok Agents')}>
                    <div className="bk-agents-head">
                        <span className={`bk-agents-mark ${codicon('layout-panel')}`} aria-hidden="true" />
                        <span className="bk-agents-summary" title={summary}>
                            {summary}
                        </span>
                        <button
                            type="button"
                            className={`bk-icon-button ${codicon('comment-discussion')}`}
                            title={t('Ask about these agents: attaches their state to your next question')}
                            aria-label={t('Ask about these agents')}
                            onClick={onAsk}
                        />
                        <button
                            type="button"
                            className={`bk-icon-button ${codicon('link-external')}`}
                            title={t('Open Brok Agents')}
                            aria-label={t('Open Brok Agents')}
                            onClick={() => open(host)}
                        />
                    </div>
                    <ul className="bk-agents-rows">
                        {rows.map((run) => (
                            <li key={run.id} className="bk-agent-row" data-state={run.state}>
                                <StateIcon run={run} />
                                <span className="bk-agent-main">
                                    <button
                                        type="button"
                                        className="bk-link-button bk-agent-name"
                                        title={t('Open {0} in Brok Agents', run.name)}
                                        onClick={() => open(host, run)}
                                    >
                                        {run.name}
                                    </button>
                                    <span className="bk-agent-sub" title={doingText(run, t)}>
                                        <span className="bk-sr-only">{stateText(run.state, t)}: </span>
                                        {doingText(run, t)}
                                    </span>
                                </span>
                                <RunControls run={run} host={host} compact />
                            </li>
                        ))}
                    </ul>
                    {more > 0 && (
                        <button type="button" className="bk-link-button bk-agents-more" onClick={() => open(host)}>
                            {t('{0} more in Brok Agents', more)}
                        </button>
                    )}
                </section>
            )}
        </div>
    );
}

/** The runs a turn follows (`/agent`, `/agents`), drawn live; what a turn cannot find is left out. */
export function AgentCards({ ids, agents, host }: { ids: string[]; agents: AssistantAgents; host: Host }): React.ReactElement | null {
    const runs = ids.flatMap((id) => agents.runs.filter((run) => run.id === id));
    const now = useNow(runs.some((run) => isActive(run.state)));
    if (!runs.length) {
        return null;
    }
    return (
        <div className="bk-agent-cards">
            {runs.map((run) => (
                <AgentCard key={run.id} run={run} host={host} now={now} canStart={agents.canStart} />
            ))}
            {agents.canStart && (
                <button type="button" className="bk-foot-button" onClick={() => host.command('brokspace.start')}>
                    <span className={codicon('play')} aria-hidden="true" /> {t('Start Brokspace')}
                </button>
            )}
        </div>
    );
}

function AgentCard({ run, host, now }: { run: RunBrief; host: Host; now: number; canStart?: boolean }): React.ReactElement {
    const [result, setResult] = React.useState<{ text: string; truncated: boolean }>();
    const [copied, setCopied] = React.useState(false);
    const ended = !isActive(run.state);
    React.useEffect(() => {
        if (ended && run.hasAnswer) {
            host.rpc<{ text: string; truncated: boolean }>('agentResult', run.id).then(setResult, () => undefined);
        }
    }, [ended, run.hasAnswer, run.id, host]);
    const html = React.useMemo(() => (result ? markdown.render(result.text) : ''), [result]);
    const elapsed = elapsedText(run, now);
    const rows = timeline({ plan: run.plan, steps: run.steps });
    const copy = () => {
        if (result) {
            host.rpc('copy', result.text).then(
                () => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                },
                () => undefined,
            );
        }
    };
    return (
        <article className="bk-agent-card" data-state={run.state} aria-label={run.name}>
            <header className="bk-agent-card-head">
                <StateIcon run={run} />
                <strong className="bk-agent-name" title={run.name}>
                    {run.name}
                </strong>
                <span className="bk-agent-badge" data-state={run.state}>
                    {stateText(run.state, t)}
                </span>
            </header>
            {!ended && (
                <>
                    <div className="bk-agent-sub">
                        {doingText(run, t)}
                        {elapsed && ` · ${elapsed}`}
                    </div>
                    {run.state !== 'queued' && (
                        <span
                            className="bk-agent-bar"
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={run.total}
                            aria-valuenow={run.done}
                            aria-label={t('{0} of {1} steps', run.done, run.total)}
                        >
                            <span style={{ width: `${Math.round((run.done / Math.max(1, run.total)) * 100)}%` }} />
                        </span>
                    )}
                </>
            )}
            {ended && elapsed && <div className="bk-agent-sub">{`${t('{0} of {1} steps', run.done, run.total)} · ${elapsed}`}</div>}
            {run.error && (
                <div className="bk-agent-error">
                    <span className={codicon('error')} aria-hidden="true" /> {run.error}
                </div>
            )}
            {run.state === 'paused' && run.error && (
                <div className="bk-muted">{t('A Quick Skill failed. Resume goes on with the next one; Stop ends the agent.')}</div>
            )}
            {rows.some((row) => row.state !== 'pending') && (
                <details className="bk-agent-steps" open={!ended && rows.length > 1}>
                    <summary>{t('Steps: {0} of {1}', run.done, run.total)}</summary>
                    <ol>
                        {rows.map((step) => (
                            <li key={step.id} data-state={step.state}>
                                <span className="bk-agent-step-name">{stepText(step, t)}</span>
                                <span className="bk-agent-step-state">
                                    {step.state === 'pending' ? (ended ? t('Not run') : t('Waiting')) : stepStateText(step.state, t)}
                                    {step.durationMs !== undefined && ` · ${formatDuration(step.durationMs)}`}
                                </span>
                            </li>
                        ))}
                    </ol>
                </details>
            )}
            {result?.text && (
                <div className="bk-agent-result">
                    <div
                        className="bk-markdown"
                        // biome-ignore lint/security/noDangerouslySetInnerHtml: markdown-it with html disabled escapes the agent's text.
                        dangerouslySetInnerHTML={{ __html: html }}
                        onClick={(event) => {
                            const link = (event.target as HTMLElement).closest('a');
                            if (link?.href) {
                                event.preventDefault();
                                host.openExternal(link.href);
                            }
                        }}
                    />
                    {result.truncated && <div className="bk-muted">{t('The rest of the result is in Brok Agents.')}</div>}
                </div>
            )}
            {ended && run.state === 'done' && !run.hasAnswer && <div className="bk-muted">{t('This agent wrote no answer.')}</div>}
            <div className="bk-agent-foot">
                <RunControls run={run} host={host} />
                {result?.text && (
                    <button type="button" className="bk-foot-button" onClick={copy}>
                        <span className={codicon(copied ? 'check' : 'copy')} aria-hidden="true" /> {copied ? t('Copied') : t('Copy result')}
                    </button>
                )}
                <button type="button" className="bk-foot-button" onClick={() => open(host, run)}>
                    <span className={codicon('link-external')} aria-hidden="true" /> {t('Open in Brok Agents')}
                </button>
            </div>
        </article>
    );
}
