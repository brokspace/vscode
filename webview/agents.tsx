// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as React from 'react';
import type { SkillInfo } from '../src/core/protocol';
import {
    countByState,
    elapsedMs,
    filterRuns,
    formatDuration,
    isActive,
    logText,
    MAX_NAME_CHARS,
    MAX_PROMPT_CHARS,
    MAX_SKILLS,
    progress,
    queuePosition,
    RUN_STATES,
    type RunFilter,
    type RunRecord,
    type RunState,
    sourceText,
    stateText,
    stepStateText,
    stepText,
    suggestName,
    timeline,
} from '../src/core/runs';
import type { AgentsView, HostMessage } from '../src/webview-protocol';
import { codicon, type Host, t } from './host';

export const STATE_ICON: Record<RunState, string> = {
    running: 'sync',
    queued: 'clock',
    paused: 'debug-pause',
    done: 'pass',
    failed: 'error',
    stopped: 'stop-circle',
};

interface Form {
    name: string;
    prompt: string;
    skills: string[];
    provider: string;
    pick: string;
    starting: boolean;
    error?: string;
}

function emptyForm(view?: AgentsView): Form {
    return { name: '', prompt: '', skills: [], provider: view?.chosenProvider ?? '', pick: '', starting: false };
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Brok Agents: the runs on the left, one run on the right, and a form to start
 * another. Filters, list and detail stay side by side while there is room; a
 * narrow editor shows the list, then the run that was picked.
 */
export function AgentsApp({ host }: { host: Host }): React.ReactElement {
    const [view, setView] = React.useState<AgentsView>();
    const [filter, setFilter] = React.useState<RunFilter>('all');
    const [selected, setSelected] = React.useState<string>();
    const [form, setForm] = React.useState<Form>();
    const [skills, setSkills] = React.useState<SkillInfo[]>([]);
    const [now, setNow] = React.useState(Date.now());
    const formRef = React.useRef(form);
    formRef.current = form;
    const viewRef = React.useRef(view);
    viewRef.current = view;

    const loadSkills = React.useCallback(() => {
        host.rpc<SkillInfo[]>('skills')
            .then(setSkills)
            .catch(() => setSkills([]));
    }, [host]);

    const openForm = React.useCallback(() => {
        // A form that is being sent is not reused: it closes when the agent starts.
        setForm((was) => (was && !was.starting ? was : emptyForm(viewRef.current)));
        setSelected(undefined);
        loadSkills();
        requestAnimationFrame(() => document.getElementById('bk-ag-prompt')?.focus());
    }, [loadSkills]);

    React.useEffect(
        () =>
            host.on((msg: HostMessage) => {
                if (msg.type === 'agents/state') {
                    setView(msg.view);
                } else if (msg.type === 'agents/show') {
                    if (msg.run) {
                        setSelected(msg.run);
                        setForm(undefined);
                    }
                    if (msg.form) {
                        openForm();
                    }
                }
            }),
        [host, openForm],
    );

    const runs = view?.runs ?? [];
    const active = runs.some((run) => isActive(run.state));
    React.useEffect(() => {
        if (!active) {
            return undefined;
        }
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [active]);

    const counts = countByState(runs);
    const shown = filterRuns(runs, filter);
    const run = runs.find((candidate) => candidate.id === selected);
    const running = counts.running;
    const limit = view?.limit ?? 2;

    const control = (action: 'pause' | 'resume' | 'stop', id: string) => {
        host.rpc('agentsControl', action, id).catch((error) => host.notify('error', message(error)));
    };

    const start = async () => {
        const current = formRef.current;
        if (!current || current.starting) {
            return;
        }
        const name = current.name.trim() || suggestName(current.prompt, current.skills);
        setForm({ ...current, starting: true, error: undefined });
        try {
            const id = await host.rpc<string>('agentsStart', {
                name,
                prompt: current.prompt,
                skills: current.skills,
                provider: current.provider,
            });
            // Only the form that was sent: one opened since is someone else's.
            setForm((was) => (was?.starting ? undefined : was));
            setFilter('all');
            setSelected(id);
        } catch (error) {
            if (formRef.current?.starting) {
                setForm((was) => was && { ...was, starting: false, error: message(error) });
            } else {
                // The form moved on (a new one was opened): the failure still has to be seen.
                host.notify('error', message(error));
            }
        }
    };

    return (
        <div className="bk-ag" data-detail={selected || form ? 'open' : 'closed'}>
            <header className="bk-ag-head">
                <span className={`bk-ag-mark ${codicon('layout-panel')}`} aria-hidden="true" />
                <h1>{t('Brok Agents')}</h1>
                <div className="bk-ag-capacity" role="status">
                    <span className="bk-ag-chip" title={t('Agents working now, and how many can work at once (Settings > Brok Agents).')}>
                        {t('{0} of {1} running', running, limit)}
                    </span>
                    {counts.queued > 0 && (
                        <span className="bk-ag-chip bk-ag-chip-queued">{t('{0} waiting for a free place', counts.queued)}</span>
                    )}
                    {view && !view.connected && !view.unavailable && <span className="bk-ag-chip">{t('Connecting…')}</span>}
                </div>
                <span className="bk-spacer" />
                <button type="button" className="theia-button" disabled={!view || !!view.unavailable} onClick={openForm}>
                    <span className={codicon('add')} aria-hidden="true" /> {t('New agent')}
                </button>
                <button
                    type="button"
                    className={`bk-icon-button ${codicon('settings-gear')}`}
                    title={t('Brok Agents settings')}
                    aria-label={t('Brok Agents settings')}
                    onClick={() => host.command('brokspace.settings', 'brokagents')}
                />
            </header>
            {view?.unavailable && (
                <div className="bk-ag-banner" role="status">
                    <span className={codicon('info')} aria-hidden="true" />
                    <span>{view.unavailable}</span>
                    {view.canStart && (
                        <button type="button" className="theia-button secondary bk-compact" onClick={() => host.command('brokspace.start')}>
                            {t('Start Brokspace')}
                        </button>
                    )}
                </div>
            )}
            <div className="bk-ag-body">
                <nav className="bk-ag-filters" aria-label={t('Filter by state')}>
                    {(['all', ...RUN_STATES] as RunFilter[]).map((state) => (
                        <button
                            type="button"
                            key={state}
                            className="bk-ag-filter"
                            aria-pressed={filter === state}
                            data-state={state}
                            onClick={() => setFilter(state)}
                        >
                            {state !== 'all' && <span className={`bk-ag-dot ${codicon(STATE_ICON[state])}`} aria-hidden="true" />}
                            <span className="bk-ag-filter-name">{state === 'all' ? t('All') : stateText(state, t)}</span>
                            <span className="bk-ag-count">{counts[state]}</span>
                        </button>
                    ))}
                </nav>
                <section className="bk-ag-list" aria-label={t('Agents')}>
                    {shown.length === 0 ? (
                        <div className="bk-ag-empty">
                            <span className={`bk-card-icon ${codicon('layout-panel')}`} aria-hidden="true" />
                            <p>
                                {runs.length === 0
                                    ? t(
                                          'No agents yet. An agent answers a question, or follows Quick Skills one after the other, in the background.',
                                      )
                                    : t('No agent in this state.')}
                            </p>
                            {runs.length === 0 && view && !view.unavailable && (
                                <button type="button" className="theia-button" onClick={openForm}>
                                    {t('New agent')}
                                </button>
                            )}
                        </div>
                    ) : (
                        <ul className="bk-ag-rows">
                            {shown.map((item) => (
                                <RunRow
                                    key={item.id}
                                    run={item}
                                    runs={runs}
                                    now={now}
                                    selected={item.id === selected}
                                    onSelect={() => {
                                        setSelected(item.id);
                                        setForm(undefined);
                                    }}
                                />
                            ))}
                        </ul>
                    )}
                    {runs.some((item) => !isActive(item.state)) && (
                        <div className="bk-ag-listfoot">
                            <button type="button" className="bk-link-button" onClick={() => void host.rpc('agentsClear')}>
                                {t('Clear finished')}
                            </button>
                        </div>
                    )}
                </section>
                <section className="bk-ag-detail" aria-label={t('Agent details')}>
                    <button
                        type="button"
                        className="bk-ag-back theia-button secondary"
                        onClick={() => {
                            setSelected(undefined);
                            setForm(undefined);
                        }}
                    >
                        <span className={codicon('arrow-left')} aria-hidden="true" /> {t('Agents')}
                    </button>
                    {form ? (
                        <NewAgent
                            form={form}
                            view={view}
                            skills={skills}
                            onChange={(patch) => setForm((was) => was && { ...was, ...(typeof patch === 'function' ? patch(was) : patch) })}
                            onStart={() => void start()}
                            onCancel={() => setForm(undefined)}
                        />
                    ) : run ? (
                        <Detail host={host} run={run} runs={runs} now={now} onControl={control} />
                    ) : (
                        <div className="bk-ag-empty bk-ag-empty-detail">
                            <span className={`bk-card-icon ${codicon('list-tree')}`} aria-hidden="true" />
                            <p>{t('Pick an agent to see its steps, timing and result.')}</p>
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
}

function RunRow({
    run,
    runs,
    now,
    selected,
    onSelect,
}: {
    run: RunRecord;
    runs: RunRecord[];
    now: number;
    selected: boolean;
    onSelect(): void;
}): React.ReactElement {
    const { done, total } = progress(run);
    const position = queuePosition(runs, run);
    const elapsed = elapsedMs(run, now);
    const current = run.steps.at(-1);
    return (
        <li>
            <button
                type="button"
                className="bk-ag-row"
                data-state={run.state}
                aria-current={selected ? 'true' : undefined}
                onClick={onSelect}
            >
                <span className={`bk-ag-status ${codicon(STATE_ICON[run.state])}`} data-state={run.state} aria-hidden="true" />
                <span className="bk-ag-row-main">
                    <span className="bk-ag-name" title={run.name}>
                        {run.name}
                    </span>
                    <span className="bk-ag-sub">
                        <span className="bk-ag-state" data-state={run.state}>
                            {stateText(run.state, t)}
                        </span>
                        {position !== undefined && <span>{t('#{0} in the queue', position)}</span>}
                        {current && isActive(run.state) && run.state !== 'queued' && (
                            <span className="bk-ag-step">{stepText(current, t)}</span>
                        )}
                        {elapsed !== undefined && <span>{formatDuration(elapsed)}</span>}
                    </span>
                    {(run.state === 'running' || run.state === 'paused') && (
                        <span
                            className="bk-ag-bar"
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={total}
                            aria-valuenow={done}
                            aria-label={t('{0} of {1} steps', done, total)}
                        >
                            <span style={{ width: `${Math.round((done / total) * 100)}%` }} />
                        </span>
                    )}
                </span>
            </button>
        </li>
    );
}

function Detail({
    host,
    run,
    runs,
    now,
    onControl,
}: {
    host: Host;
    run: RunRecord;
    runs: RunRecord[];
    now: number;
    onControl(action: 'pause' | 'resume' | 'stop', id: string): void;
}): React.ReactElement {
    const { done, total } = progress(run);
    const elapsed = elapsedMs(run, now);
    const position = queuePosition(runs, run);
    const rows = timeline(run);
    const ended = !isActive(run.state);
    const time = (at: number) => new Date(at).toLocaleTimeString();
    const model = run.model ? (run.provider ? `${run.provider} / ${run.model}` : run.model) : (run.provider ?? run.requested);
    return (
        <article className="bk-ag-article" aria-label={run.name}>
            <header className="bk-ag-dhead">
                <h2 title={run.name}>{run.name}</h2>
                <span className="bk-ag-badge" data-state={run.state}>
                    <span className={codicon(STATE_ICON[run.state])} aria-hidden="true" /> {stateText(run.state, t)}
                </span>
                <span className="bk-spacer" />
                {run.controllable && (run.state === 'running' || run.state === 'queued') && (
                    <button type="button" className="theia-button secondary" onClick={() => onControl('pause', run.id)}>
                        <span className={codicon('debug-pause')} aria-hidden="true" /> {t('Pause')}
                    </button>
                )}
                {run.controllable && run.state === 'paused' && (
                    <button type="button" className="theia-button" onClick={() => onControl('resume', run.id)}>
                        <span className={codicon('debug-continue')} aria-hidden="true" /> {t('Resume')}
                    </button>
                )}
                {run.controllable && isActive(run.state) && (
                    <button type="button" className="theia-button secondary" onClick={() => onControl('stop', run.id)}>
                        <span className={codicon('debug-stop')} aria-hidden="true" /> {t('Stop')}
                    </button>
                )}
            </header>
            {run.error && (
                <div className="bk-ag-error" role="alert">
                    <span className={codicon('error')} aria-hidden="true" />
                    <span>{run.error}</span>
                </div>
            )}
            {run.state === 'paused' && run.error && (
                <p className="bk-muted">{t('A Quick Skill failed. Resume goes on with the next one; Stop ends the agent.')}</p>
            )}
            <dl className="bk-ag-facts">
                <dt>{t('Started')}</dt>
                <dd>{run.startedAt ? time(run.startedAt) : position !== undefined ? t('waiting, #{0} in the queue', position) : '—'}</dd>
                <dt>{t('Duration')}</dt>
                <dd>{elapsed !== undefined ? formatDuration(elapsed) : '—'}</dd>
                <dt>{t('Steps')}</dt>
                <dd>{t('{0} of {1}', done, total)}</dd>
                <dt>{t('Shard')}</dt>
                <dd title={run.source}>{run.controllable ? 'brok-agent' : 'brok'}</dd>
                <dt>{t('Source')}</dt>
                <dd>{sourceText(run, t)}</dd>
                {model && (
                    <>
                        <dt>{t('Model')}</dt>
                        <dd className="bk-mono">{model}</dd>
                    </>
                )}
                {run.usage && (
                    <>
                        <dt>{t('Tokens')}</dt>
                        <dd>{t('{0} in, {1} out', run.usage.input.toLocaleString(), run.usage.output.toLocaleString())}</dd>
                    </>
                )}
                {run.sources !== undefined && (
                    <>
                        <dt>{t('Passages read')}</dt>
                        <dd>{run.sources}</dd>
                    </>
                )}
            </dl>
            {!run.controllable && (
                <p className="bk-muted">
                    {t('This answer comes from the Assistant or the command line: it cannot be paused or stopped from here.')}
                </p>
            )}
            <h3>{t('Steps')}</h3>
            <ol className="bk-ag-timeline">
                {rows.map((step) => {
                    const skipped = step.state === 'pending' && ended;
                    const state = step.state === 'pending' ? (skipped ? 'skipped' : 'pending') : step.state;
                    return (
                        <li key={step.id} data-state={state}>
                            <span
                                className={`bk-ag-node ${codicon(step.state === 'running' ? 'sync' : step.state === 'done' ? 'pass' : step.state === 'failed' ? 'error' : 'circle-outline')}`}
                                aria-hidden="true"
                            />
                            <span className="bk-ag-step-main">
                                <span className="bk-ag-step-name">{stepText(step, t)}</span>
                                <span className="bk-ag-step-state">
                                    {step.state === 'pending' ? (skipped ? t('Not run') : t('Waiting')) : stepStateText(step.state, t)}
                                    {step.durationMs !== undefined && ` · ${formatDuration(step.durationMs)}`}
                                </span>
                                {step.detail && <span className="bk-ag-step-detail">{step.detail}</span>}
                            </span>
                        </li>
                    );
                })}
            </ol>
            <h3>{t('Result')}</h3>
            {run.answer ? (
                <>
                    <pre className="bk-ag-result">{run.answer}</pre>
                    {run.answerTruncated && <p className="bk-muted">{t('The end of a very long answer is not shown.')}</p>}
                    <div className="bk-buttons">
                        <button
                            type="button"
                            className="theia-button secondary bk-compact"
                            onClick={() => void host.rpc('copy', run.answer)}
                        >
                            <span className={codicon('copy')} aria-hidden="true" /> {t('Copy result')}
                        </button>
                    </div>
                </>
            ) : (
                <p className="bk-muted">
                    {run.controllable
                        ? isActive(run.state)
                            ? t('The answer appears here as it is written.')
                            : t('This agent wrote no answer.')
                        : t('The answer of the Assistant is in its conversation.')}
                </p>
            )}
            <h3>{t('Log')}</h3>
            <ol className="bk-ag-log">
                {run.log.map((entry, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the log only grows at its end
                    <li key={`${entry.at}:${index}`}>
                        <time className="bk-mono">{time(entry.at)}</time>
                        <span>{logText(entry, t)}</span>
                        {entry.type === 'step' && entry.detail && <span className="bk-ag-step-detail">{entry.detail}</span>}
                    </li>
                ))}
            </ol>
        </article>
    );
}

function NewAgent({
    form,
    view,
    skills,
    onChange,
    onStart,
    onCancel,
}: {
    form: Form;
    view?: AgentsView;
    skills: SkillInfo[];
    onChange(patch: Partial<Form> | ((was: Form) => Partial<Form>)): void;
    onStart(): void;
    onCancel(): void;
}): React.ReactElement {
    const available = skills.filter((skill) => !form.skills.includes(skill.name));
    const suggested = suggestName(form.prompt, form.skills);
    const move = (index: number, by: number) =>
        onChange((was) => {
            const next = [...was.skills];
            const [item] = next.splice(index, 1);
            next.splice(index + by, 0, item as string);
            return { skills: next };
        });
    const add = (name: string) => {
        if (name) {
            onChange((was) =>
                was.skills.length < MAX_SKILLS && !was.skills.includes(name) ? { skills: [...was.skills, name], pick: '' } : { pick: '' },
            );
        }
    };
    const ready = !!form.prompt.trim() && !form.starting && !view?.unavailable;
    return (
        <form
            className="bk-ag-form"
            onSubmit={(event) => {
                event.preventDefault();
                if (ready) {
                    onStart();
                }
            }}
        >
            <h2>{t('New agent')}</h2>
            <p className="bk-muted">
                {t('At most {0} agents work at once; the others wait in the queue and start as places free up.', view?.limit ?? 2)}
            </p>
            <label className="bk-ag-field" htmlFor="bk-ag-name">
                <span>{t('Name')}</span>
            </label>
            <input
                id="bk-ag-name"
                className="theia-input"
                value={form.name}
                maxLength={MAX_NAME_CHARS}
                placeholder={suggested || t('release notes')}
                onChange={(event) => onChange({ name: event.target.value })}
            />
            <label className="bk-ag-field" htmlFor="bk-ag-prompt">
                <span>{t('What should it do?')}</span>
            </label>
            <textarea
                id="bk-ag-prompt"
                className="theia-input bk-ag-prompt"
                rows={5}
                value={form.prompt}
                maxLength={MAX_PROMPT_CHARS}
                onChange={(event) => onChange({ prompt: event.target.value })}
            />
            <div className="bk-ag-field">
                <span>{t('Quick Skills, in order')}</span>
            </div>
            {form.skills.length === 0 ? (
                <p className="bk-muted">{t('None: the agent answers the question directly, with context from the workspace.')}</p>
            ) : (
                <ol className="bk-ag-skills">
                    {form.skills.map((name, index) => (
                        <li key={name}>
                            <span className="bk-ag-skill-n">{index + 1}</span>
                            <span className="bk-ag-skill-name" title={name}>
                                {name}
                            </span>
                            <button
                                type="button"
                                className={`bk-icon-button ${codicon('arrow-up')}`}
                                title={t('Move up')}
                                aria-label={t('Move {0} up', name)}
                                disabled={index === 0}
                                onClick={() => move(index, -1)}
                            />
                            <button
                                type="button"
                                className={`bk-icon-button ${codicon('arrow-down')}`}
                                title={t('Move down')}
                                aria-label={t('Move {0} down', name)}
                                disabled={index === form.skills.length - 1}
                                onClick={() => move(index, 1)}
                            />
                            <button
                                type="button"
                                className={`bk-icon-button ${codicon('close')}`}
                                title={t('Remove')}
                                aria-label={t('Remove {0}', name)}
                                onClick={() => onChange((was) => ({ skills: was.skills.filter((skill) => skill !== name) }))}
                            />
                        </li>
                    ))}
                </ol>
            )}
            <label className="bk-ag-inline" htmlFor="bk-ag-add-skill">
                <span className="bk-sr-only">{t('Add a Quick Skill')}</span>
            </label>
            <select
                id="bk-ag-add-skill"
                className="theia-select"
                value={form.pick}
                disabled={available.length === 0 || form.skills.length >= MAX_SKILLS}
                onChange={(event) => add(event.target.value)}
            >
                <option value="">
                    {available.length === 0 && skills.length === 0 ? t('No Quick Skills here') : t('Add a Quick Skill…')}
                </option>
                {available.map((skill) => (
                    <option key={skill.name} value={skill.name}>
                        {skill.name}
                    </option>
                ))}
            </select>
            <label className="bk-ag-field" htmlFor="bk-ag-model">
                <span>{t('Model')}</span>
            </label>
            <select
                id="bk-ag-model"
                className="theia-select"
                value={form.provider}
                onChange={(event) => onChange({ provider: event.target.value })}
            >
                <option value="">{t('Default ({0})', view?.defaultProvider ?? '')}</option>
                {(view?.providers ?? []).map((name) => (
                    <option key={name} value={name}>
                        {name}
                    </option>
                ))}
            </select>
            {form.error && (
                <div className="bk-ag-error" role="alert">
                    <span className={codicon('error')} aria-hidden="true" />
                    <span>{form.error}</span>
                </div>
            )}
            <div className="bk-buttons">
                <button type="submit" className="theia-button" disabled={!ready}>
                    <span className={codicon('play')} aria-hidden="true" /> {form.starting ? t('Starting…') : t('Start')}
                </button>
                <button type="button" className="theia-button secondary" onClick={onCancel}>
                    {t('Cancel')}
                </button>
            </div>
        </form>
    );
}
