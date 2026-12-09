// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as React from 'react';
import { type RunAgent, SAFE_CLI_BROK_VERSION, type ShardCatalog } from '../src/core/shard-commands';
import { t } from './host';

/** Where a model is, in a few words, for the list. */
function place(agent: RunAgent): string {
    switch (agent.where) {
        case 'cli':
            return t('agent CLI');
        case 'local':
            return t('on this machine');
        case 'cloud':
            return t('cloud');
        default:
            return agent.target;
    }
}

/** Where what the run sends goes, said in full under the list. */
function destination(agent: RunAgent): string {
    switch (agent.where) {
        case 'cli':
            return t('{0} sends the instructions, the context and your task to the provider of that CLI.', agent.name);
        case 'local':
            return t('{0} runs on this machine.', agent.name);
        case 'cloud':
            return t('{0} is a cloud model: what is sent leaves this machine.', agent.name);
        default:
            return t('The instructions, the context and your task go to {0}.', agent.target);
    }
}

/**
 * Above Send, for a `#shard` message: which model runs the Quick Skill, for
 * this run only, and what that model can do with it.
 */
export function ShardRun({
    skill,
    catalog,
    agent,
    onAgent,
    attached,
    onManage,
}: {
    skill: string;
    catalog: ShardCatalog;
    /** The picked entry of `llm.providers`; empty for the default. */
    agent: string;
    onAgent: (name: string) => void;
    /** Context is attached to the message box: a run does not send it. */
    attached: boolean;
    onManage: () => void;
}): React.ReactElement {
    const id = React.useId();
    const label = (item: RunAgent) => [item.name, item.model].filter(Boolean).join(' · ') + ` (${place(item)})`;
    const standard = catalog.agents.find((item) => item.name === catalog.defaultAgent);
    const chosen = agent ? catalog.agents.find((item) => item.name === agent) : standard;
    if (!catalog.agents.length) {
        return (
            <div className="bk-shard-run">
                <span>{t('No model is set up to run it.')}</span>
                <button type="button" className="bk-link-button" onClick={onManage}>
                    {t('Manage models…')}
                </button>
            </div>
        );
    }
    return (
        <div className="bk-shard-run">
            <label htmlFor={id}>{t('Run {0} with', skill)}</label>
            <select
                id={id}
                className="theia-select"
                value={agent}
                aria-describedby={`${id}-note`}
                onChange={(e) => onAgent(e.currentTarget.value)}
            >
                <option value="">{standard ? t('Default: {0}', label(standard)) : t('Default model')}</option>
                {catalog.agents
                    .filter((item) => item !== standard)
                    .map((item) => (
                        <option key={item.name} value={item.name} disabled={item.blocked}>
                            {label(item)}
                        </option>
                    ))}
            </select>
            <p id={`${id}-note`}>
                {chosen?.blocked
                    ? t('Agent CLIs need brok {0} or newer here. Pick another model, or run "brok upgrade".', SAFE_CLI_BROK_VERSION)
                    : chosen && destination(chosen)}{' '}
                {t('It only answers: it does not edit files or run commands. The choice is for this run.')}
                {attached && ` ${t('Attached context is not sent with it; it stays for your next question.')}`}
            </p>
        </div>
    );
}
