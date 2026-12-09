// Brokspace for VS Code. SPDX-License-Identifier: MIT

import type * as React from 'react';
import { checklist, indexingUnfinished, type Progress, type Step, type StepId } from '../src/core/onboarding';
import { embeddedPercent } from '../src/core/readiness';
import type { Busy, SettingsSection, TaskDetail } from '../src/webview-protocol';
import { codicon, type Host, t } from './host';

const ICON: Record<Step['status'], string> = {
    done: 'pass-filled',
    current: 'arrow-circle-right',
    todo: 'circle-large-outline',
    skipped: 'debug-step-over',
};

/** The one-line installers, for who prefers a terminal. */
function installCommand(platform: string | undefined): string {
    switch (platform) {
        case 'win32':
            return 'irm https://raw.githubusercontent.com/brokspace/brok/main/scripts/install.ps1 | iex';
        case 'darwin':
            return 'brew install brokspace/brok/brok';
        default:
            return 'curl -fsSL https://raw.githubusercontent.com/brokspace/brok/main/scripts/install.sh | sh';
    }
}

const VC_RUNTIME_URL = 'https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist';

export function title(id: StepId): string {
    switch (id) {
        case 'local':
            return t('How your data is handled');
        case 'brok':
            return t('Install brok');
        case 'folder':
            return t('Open a project folder');
        case 'workspace':
            return t('Set up this folder');
        case 'model':
            return t('Choose a model');
        case 'first':
            return t('Ask your first question');
        case 'memory':
            return t('Keep a memory');
        case 'mcp':
            return t('Share it with your coding agents');
        case 'links':
            return t('Link another repository');
    }
}

/**
 * The guided first run: a checklist with what is done, what is next and what
 * is optional. Required steps follow the real state of brok and the folder;
 * optional ones can be skipped and resumed.
 */
export function Onboarding({
    host,
    progress,
    mcpEnabled,
    busy,
    task,
    onOpenSettings,
    onSuggest,
}: {
    host: Host;
    progress: Progress;
    mcpEnabled: boolean;
    busy?: Busy;
    task?: TaskDetail;
    onOpenSettings: (section?: SettingsSection) => void;
    onSuggest: (text: string) => void;
}): React.ReactElement {
    const state = host.state;
    const steps = checklist(state, progress, mcpEnabled);
    const required = steps.filter((step) => !step.optional);
    const finished = required.filter((step) => step.status === 'done').length;
    const command =
        (name: string, ...args: unknown[]) =>
        () =>
            host.command(name, ...args);
    const button = (label: string, onClick: () => void, primary = true) => (
        <button type="button" key={label} className={primary ? 'bk-button' : 'bk-button bk-button-secondary'} onClick={onClick}>
            {label}
        </button>
    );
    const skip = (id: StepId) => button(t('Skip for now'), () => host.post({ type: 'onboarding/skip', step: id }), false);

    const working = (text: string) => (
        <p className="bk-progress" role="status">
            <span className={`${codicon('loading')} codicon-modifier-spin`} aria-hidden="true" /> {text}
        </p>
    );
    /** A task under way: its latest line, a bar when brok says which step it is on, and Cancel. */
    const running = (info: TaskDetail) => {
        const known = info.percent === undefined && info.step !== undefined && info.total !== undefined;
        const barValue = info.percent ?? info.step;
        const barMax = info.percent === undefined ? info.total : 100;
        return (
            <div className="bk-task">
                <p className="bk-progress">
                    <span className={`${codicon('loading')} codicon-modifier-spin`} aria-hidden="true" /> {info.title}
                    {known ? ` ${t('(step {0} of {1})', info.step ?? 0, info.total ?? 0)}` : ''}
                </p>
                {barValue !== undefined && barMax !== undefined && (
                    <progress className="bk-task-bar" aria-label={info.title} value={barValue} max={barMax} />
                )}
                <p className="bk-onboarding-hint" role="status" aria-live="polite">
                    {info.text || t('Starting…')}
                </p>
                {info.cancellable && (
                    <div className="bk-buttons">{button(t('Cancel'), () => host.post({ type: 'task/cancel' }), false)}</div>
                )}
            </div>
        );
    };
    const checkAgain = () => button(t('Check again'), command('brokspace.checkBrok'), false);

    const brokStep = (): React.ReactNode => {
        if (task) {
            return running(task);
        }
        if (busy === 'install') {
            return working(t('Installing brok. Answer the dialog, then the progress shows here.'));
        }
        const info = state.kind === 'no-brok' || state.kind === 'outdated' ? state.info : undefined;
        if (info?.broken) {
            return (
                <>
                    <p role="alert">
                        {info.missingRuntime
                            ? t(
                                  'brok is here, but Windows cannot start it: the Microsoft Visual C++ Redistributable (x64) is missing. Install it, then check again.',
                              )
                            : t('brok is here, but it does not start: {0}', info.error ?? '')}
                    </p>
                    <p className="bk-onboarding-hint">
                        <code>{info.path}</code>
                    </p>
                    <div className="bk-buttons">
                        {info.missingRuntime && button(t('Get the Runtime'), () => host.openExternal(VC_RUNTIME_URL))}
                        {button(t('Check again'), command('brokspace.checkBrok'), !info.missingRuntime)}
                        {button(t('Download again'), command('brokspace.installBrok'), false)}
                        {button(t('Install guide'), command('brokspace.installHelp'), false)}
                    </div>
                </>
            );
        }
        if (state.kind === 'outdated') {
            return (
                <>
                    <p>
                        {t(
                            'The brok found here is too old for this extension. Installing downloads a compatible brok and brok-agent, only after you confirm.',
                        )}
                    </p>
                    <div className="bk-buttons">
                        {button(t('Install brok'), command('brokspace.installBrok'))}
                        {checkAgain()}
                        {button(t('Install guide'), command('brokspace.installHelp'), false)}
                    </div>
                </>
            );
        }
        const line = installCommand(info?.platform);
        return (
            <>
                <p>{t('Brokspace runs through brok and brok-agent, which were not found on this machine. Choose one way:')}</p>
                <ol className="bk-substeps">
                    <li>
                        <p>
                            {t(
                                'Let Brokspace do it: it downloads both from GitHub after you confirm, checks them and keeps them in the extension folder.',
                            )}
                        </p>
                        <div className="bk-buttons">{button(t('Install brok'), command('brokspace.installBrok'))}</div>
                    </li>
                    <li>
                        <p>{t('Or run this in a terminal, wait for it to finish, then check again:')}</p>
                        <code className="bk-command">{line}</code>
                        <div className="bk-buttons">
                            {button(t('Copy command'), () => void host.rpc('copy', line), false)}
                            {checkAgain()}
                            {button(t('Install guide'), command('brokspace.installHelp'), false)}
                        </div>
                    </li>
                </ol>
            </>
        );
    };

    const body = (step: Step): React.ReactNode => {
        switch (step.id) {
            case 'local':
                return (
                    <>
                        <p>
                            {t(
                                'Search, memory and the index stay on this machine. A question goes only to the model you choose, which can run locally, and only with the files you attach.',
                            )}
                        </p>
                        <div className="bk-buttons">{button(t('Got it'), () => host.post({ type: 'onboarding/acknowledge' }))}</div>
                    </>
                );
            case 'brok':
                return brokStep();
            case 'folder':
                return (
                    <>
                        <p>{t('Brokspace works on a folder: open the project, or the folder that holds several repositories.')}</p>
                        <div className="bk-buttons">{button(t('Open a folder'), command('workbench.action.files.openFolder'))}</div>
                    </>
                );
            case 'workspace': {
                if (task) {
                    return running(task);
                }
                if (busy === 'setup') {
                    return working(t('Setting up this folder. Answer the dialog, then the progress shows here.'));
                }
                const readiness = state.kind === 'ready' ? state.status.readiness : undefined;
                if (indexingUnfinished(readiness)) {
                    const percent = embeddedPercent(readiness);
                    return (
                        <>
                            <p>
                                {percent === undefined
                                    ? t('Indexing did not finish.')
                                    : t('Indexing did not finish. Search by words works; search by meaning covers {0}% so far.', percent)}
                            </p>
                            <div className="bk-buttons">{button(t('Finish indexing'), command('brokspace.nextStep'))}</div>
                        </>
                    );
                }
                return (
                    <>
                        {state.kind === 'error' ? (
                            <p role="alert">{t('Brokspace could not read this folder: {0}', state.message)}</p>
                        ) : (
                            <p>
                                {t(
                                    'Creates .brokspace/ and indexes the folder, with progress you can cancel. Before writing anything else into your project, such as files for coding agents, it asks. An existing setup is kept.',
                                )}
                            </p>
                        )}
                        <div className="bk-buttons">
                            {button(state.kind === 'error' ? t('Try again') : t('Set up this folder'), command('brokspace.setup'))}
                            {state.kind === 'error' && button(t('Run the doctor'), command('brokspace.doctor'), false)}
                        </div>
                    </>
                );
            }
            case 'model':
                return (
                    <>
                        <p>
                            {t(
                                'Optional. A model writes the answers: Ollama or LM Studio on this machine, a hosted API, or an agent CLI such as Claude Code. Without one, search and answers from the index still work.',
                            )}
                        </p>
                        <div className="bk-buttons">
                            {button(t('Choose a model'), () => onOpenSettings('model'))}
                            {button(t('Check the connection'), command('brokspace.doctor'), false)}
                            {skip(step.id)}
                        </div>
                    </>
                );
            case 'first':
                return (
                    <>
                        <p>{t('Ready. Ask something about this folder: the answer cites the code it comes from.')}</p>
                        <div className="bk-buttons">
                            {button(t('How is this project structured?'), () => onSuggest(t('How is this project structured?')))}
                            {button(t('Search the code'), command('brokspace.search'), false)}
                        </div>
                    </>
                );
            case 'memory':
                return (
                    <>
                        <p>{t('Optional. Save a decision or a convention once and it comes back in later answers and in your agents.')}</p>
                        <div className="bk-buttons">
                            {button(t('Open Memory'), () => onOpenSettings('memory'))}
                            {skip(step.id)}
                        </div>
                    </>
                );
            case 'mcp':
                return (
                    <>
                        <p>
                            {t(
                                'Optional. Registers Brokspace with Copilot agent mode and other MCP clients so they can search and remember.',
                            )}
                        </p>
                        <div className="bk-buttons">
                            {button(t('Turn it on'), command('workbench.action.openSettings', 'brokspace.mcp.enabled'))}
                            {skip(step.id)}
                        </div>
                    </>
                );
            case 'links':
                return (
                    <>
                        <p>{t('Optional. Link a folder or a Git repository (for example a service you call) and search both.')}</p>
                        <div className="bk-buttons">
                            {button(t('Link a repository'), () => onOpenSettings('links'))}
                            {skip(step.id)}
                        </div>
                    </>
                );
        }
    };

    const row = (step: Step) => (
        <li key={step.id} className={`bk-guide bk-guide-${step.status}`} aria-current={step.status === 'current' ? 'step' : undefined}>
            <div className="bk-guide-head">
                <span className={codicon(ICON[step.status])} aria-hidden="true" />
                <span className="bk-guide-title">{title(step.id)}</span>
                <span className="bk-guide-state">
                    {step.status === 'done' && t('Done')}
                    {step.status === 'skipped' && t('Skipped')}
                    {step.optional && step.status !== 'done' && step.status !== 'skipped' && t('Optional')}
                </span>
                {step.status === 'skipped' && (
                    <button
                        type="button"
                        className="bk-link-button"
                        onClick={() => host.post({ type: 'onboarding/resume', step: step.id })}
                    >
                        {t('Resume')}
                    </button>
                )}
            </div>
            {step.id === 'brok' && step.status === 'done' && state.kind !== 'loading' && 'info' in state && state.info?.version && (
                <p className="bk-guide-detail">{t('brok {0} found at {1}.', state.info.version, state.info.path)}</p>
            )}
            {(step.status === 'current' || (step.optional && step.status === 'todo')) && <div className="bk-guide-body">{body(step)}</div>}
        </li>
    );

    return (
        <section className="bk-onboarding" aria-label={t('Getting started')}>
            <header className="bk-onboarding-head">
                <h2>{t('Getting started')}</h2>
                <span className="bk-onboarding-count">{t('{0} of {1} done', String(finished), String(required.length))}</span>
                <button
                    type="button"
                    className={`bk-icon-button ${codicon('close')}`}
                    title={t('Hide the checklist')}
                    aria-label={t('Hide the checklist')}
                    onClick={() => host.post({ type: 'onboarding/dismiss' })}
                />
            </header>
            <progress className="bk-onboarding-bar" max={required.length} value={finished} aria-label={t('Getting started')} />
            <ol className="bk-guides">{steps.filter((step) => !step.optional).map(row)}</ol>
            {state.kind === 'ready' && (
                <>
                    <h3 className="bk-onboarding-sub">{t('Optional next steps')}</h3>
                    <ol className="bk-guides">{steps.filter((step) => step.optional).map(row)}</ol>
                </>
            )}
            <p className="bk-onboarding-hint">{t('Run Brokspace: Get Started to see this again.')}</p>
        </section>
    );
}
