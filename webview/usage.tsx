// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as React from 'react';
import {
    type Bar,
    EMPTY_VIEW,
    formatCost,
    formatDuration,
    formatTokens,
    type ModelRow,
    type Summary,
    type UsageView,
} from '../src/core/usage';
import { codicon, type Host, t } from './host';

const PERIODS = [7, 30];

/** `Dec 10` in the language of the editor. */
function dayLabel(day: string, language: string): string {
    const [year, month, date] = day.split('-').map(Number);
    return new Date(year ?? 1970, (month ?? 1) - 1, date ?? 1).toLocaleDateString(language, { month: 'short', day: 'numeric' });
}

/** `1 answer`, `3 answers`. */
function answers(count: number): string {
    return count === 1 ? t('1 answer') : t('{0} answers', count);
}

function inOut(input: number, output: number): string {
    return t('{0} in · {1} out', formatTokens(input), formatTokens(output));
}

/** One total: the tokens, and the cost only when a price makes it known. */
function Total({
    label,
    icon,
    summary,
    currency,
}: {
    label: string;
    icon: string;
    summary: Summary | undefined;
    currency: string;
}): React.ReactElement {
    const tokens = summary ? summary.input + summary.output : 0;
    const silent = summary !== undefined && summary.answers > 0 && tokens === 0;
    return (
        <div className="bk-usage-total">
            <span className={`bk-usage-total-icon ${codicon(icon)}`} aria-hidden="true" />
            <span className="bk-usage-total-label">{label}</span>
            <span className="bk-usage-total-value">
                {summary ? (silent ? t('not reported') : t('{0} tokens', formatTokens(tokens))) : '-'}
            </span>
            {summary && tokens > 0 && (
                <span className="bk-usage-total-detail">
                    {inOut(summary.input, summary.output)}
                    {summary.cost !== undefined && (
                        <>
                            {' · '}
                            <span
                                title={
                                    summary.partial
                                        ? t('An estimate. Models without a price are left out.')
                                        : t('An estimate from the prices you set.')
                                }
                            >
                                {formatCost(summary.cost, currency)}
                                {summary.partial ? '+' : ''}
                            </span>
                        </>
                    )}
                </span>
            )}
            {summary && summary.notReported > 0 && tokens > 0 && (
                <span className="bk-usage-total-detail">
                    {summary.notReported === 1
                        ? t('1 answer without a token count')
                        : t('{0} answers without a token count', summary.notReported)}
                </span>
            )}
        </div>
    );
}

/** Stacked bars, one a day: no chart library, colors from the theme, a table for screen readers. */
function Chart({ bars, language, currency }: { bars: Bar[]; language: string; currency: string }): React.ReactElement {
    const max = Math.max(1, ...bars.map((bar) => bar.input + bar.output));
    const slot = 100 / bars.length;
    const width = slot * 0.7;
    const used = bars.filter((bar) => bar.input + bar.output > 0).length;
    const summary = t(
        'Tokens per day, last {0} days: {1} days with usage, most {2}.',
        bars.length,
        used,
        formatTokens(max === 1 ? 0 : max),
    );
    return (
        <figure className="bk-usage-chart">
            <svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={summary} className="bk-usage-svg">
                <line x1="0" x2="100" y1="39.5" y2="39.5" className="bk-usage-axis" vectorEffect="non-scaling-stroke" />
                {bars.map((bar, index) => {
                    const x = index * slot + (slot - width) / 2;
                    const output = (bar.output / max) * 38;
                    const input = (bar.input / max) * 38;
                    return (
                        <g key={bar.day}>
                            <title>
                                {`${dayLabel(bar.day, language)}: ${inOut(bar.input, bar.output)}${bar.cost !== undefined ? ` · ${formatCost(bar.cost, currency)}` : ''}`}
                            </title>
                            <rect x={x} y={39 - input - output} width={width} height={input} className="bk-usage-in" />
                            <rect x={x} y={39 - output} width={width} height={output} className="bk-usage-out" />
                            {bar.input + bar.output === 0 && <rect x={x} y={38.2} width={width} height={0.8} className="bk-usage-none" />}
                        </g>
                    );
                })}
            </svg>
            <div className="bk-usage-ticks" aria-hidden="true">
                <span>{dayLabel(bars[0]?.day ?? '1970-01-01', language)}</span>
                <span>{dayLabel(bars[bars.length - 1]?.day ?? '1970-01-01', language)}</span>
            </div>
            <figcaption className="bk-usage-legend">
                <span>
                    <i className="bk-usage-swatch bk-usage-in" aria-hidden="true" /> {t('input')}
                </span>
                <span>
                    <i className="bk-usage-swatch bk-usage-out" aria-hidden="true" /> {t('output')}
                </span>
            </figcaption>
            <div className="bk-sr-only">
                <table>
                    <caption>{summary}</caption>
                    <thead>
                        <tr>
                            <th>{t('Day')}</th>
                            <th>{t('Input tokens')}</th>
                            <th>{t('Output tokens')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {bars.map((bar) => (
                            <tr key={bar.day}>
                                <td>{bar.day}</td>
                                <td>{bar.input}</td>
                                <td>{bar.output}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </figure>
    );
}

function ModelList({ rows, currency }: { rows: ModelRow[]; currency: string }): React.ReactElement {
    return (
        <ul className="bk-usage-models">
            {rows.map((row) => (
                <li key={row.name} className="bk-usage-model">
                    <span className="bk-usage-model-name" title={row.name}>
                        {row.name}
                    </span>
                    <span className="bk-usage-model-detail">
                        {row.notReported
                            ? `${answers(row.answers)} · ${row.cli ? t('tokens not reported (agent CLI)') : t('tokens not reported')}`
                            : `${answers(row.answers)} · ${inOut(row.input, row.output)}`}
                        {row.cost !== undefined && ` · ${formatCost(row.cost, currency)}`}
                        {row.averageMs !== undefined && ` · ${t('{0} each', formatDuration(row.averageMs))}`}
                    </span>
                </li>
            ))}
        </ul>
    );
}

export function UsageApp({ host }: { host: Host }): React.ReactElement {
    const [view, setView] = React.useState<UsageView>(EMPTY_VIEW);
    React.useEffect(
        () =>
            host.on((msg) => {
                if (msg.type === 'usage/state') {
                    setView(msg.view);
                }
            }),
        [host],
    );
    const language = host.boot.language;
    const period = (days: number) => {
        setView((was) => ({ ...was, period: days }));
        host.post({ type: 'usage/period', days });
    };
    const ready = view.status === 'ready' || (view.status === 'error' && view.today !== undefined);
    const empty = ready && (view.span?.answers ?? 0) === 0;
    return (
        <div className="bk-usage">
            {(view.status === 'ready' || view.status === 'error') && (
                <div className="bk-usage-head">
                    <div className="bk-choices" role="radiogroup" aria-label={t('Period')}>
                        {PERIODS.map((days) => (
                            <button
                                type="button"
                                key={days}
                                role="radio"
                                aria-checked={view.period === days}
                                className={`bk-choice ${view.period === days ? 'bk-choice-on' : ''}`}
                                onClick={() => period(days)}
                            >
                                {t('{0}d', days)}
                            </button>
                        ))}
                    </div>
                    <span className="bk-spacer" />
                    <button
                        type="button"
                        className="bk-icon-button"
                        title={t('Refresh')}
                        aria-label={t('Refresh')}
                        onClick={() => host.post({ type: 'usage/refresh' })}
                    >
                        <span className={codicon('refresh')} aria-hidden="true" />
                    </button>
                </div>
            )}
            {view.status === 'loading' && <p className="bk-muted">{t('Loading…')}</p>}
            {view.status === 'unsupported' && (
                <p className="bk-muted" role="status">
                    {t('This brok does not report token usage yet. Update brok to see it here.')}
                </p>
            )}
            {view.status === 'off' && (
                <p className="bk-muted" role="status">
                    {t('Metrics are off in this workspace (metrics.enabled in brok.yml), so token usage is not recorded.')}
                </p>
            )}
            {view.status === 'error' && (
                <p className="bk-error" role="alert">
                    {t('Could not read token usage: {0}', view.message ?? '')}
                </p>
            )}
            {view.budget?.over && (
                <p className="bk-usage-warn" role="status">
                    <span className={codicon('warning')} aria-hidden="true" />{' '}
                    {view.budget.kind === 'tokens'
                        ? t('Today reached your limit of {0} tokens.', formatTokens(view.budget.limit))
                        : t('Today reached your limit of {0}.', formatCost(view.budget.limit, view.currency))}
                </p>
            )}
            {empty && (
                <p className="bk-muted">
                    {t(
                        'Nothing yet. Tokens show up here as your models answer, from the Assistant, a terminal or a coding agent. Counts stay on this machine.',
                    )}
                </p>
            )}
            {ready && !empty && (
                <>
                    <div className="bk-usage-totals">
                        <Total label={t('Today')} icon="calendar" summary={view.today} currency={view.currency} />
                        <Total label={t('This session')} icon="clock" summary={view.session} currency={view.currency} />
                    </div>
                    <Chart bars={view.bars} language={language} currency={view.currency} />
                    <h3 className="bk-usage-title">{t('Models, last {0} days', view.period)}</h3>
                    <ModelList rows={view.models} currency={view.currency} />
                    {view.recent.length > 0 && (
                        <details className="bk-usage-recent">
                            <summary>{t('Latest answers')}</summary>
                            <ul>
                                {view.recent.slice(0, 10).map((answer) => (
                                    <li key={`${answer.at}:${answer.name ?? ''}`}>
                                        <span className="bk-usage-model-name">
                                            {answer.ok ? (answer.name ?? t('unknown model')) : t('failed')}
                                            {answer.skill ? ` · ${answer.skill}` : ''}
                                        </span>
                                        <span className="bk-usage-model-detail">
                                            {new Date(answer.at).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })}
                                            {' · '}
                                            {answer.input !== undefined || answer.output !== undefined
                                                ? inOut(answer.input ?? 0, answer.output ?? 0)
                                                : answer.ok
                                                  ? t('tokens not reported')
                                                  : ''}
                                            {answer.cost !== undefined && ` · ${formatCost(answer.cost, view.currency)}`}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                    <p className="bk-muted bk-usage-note">
                        {view.priced
                            ? t('Counts reported by the providers, kept on this machine. Costs are estimates from the prices you set.')
                            : t('Counts reported by the providers, kept on this machine. Set prices to estimate a cost.')}
                    </p>
                </>
            )}
        </div>
    );
}
