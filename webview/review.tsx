// Brokspace for VS Code. SPDX-License-Identifier: MIT

import type * as React from 'react';
import type { ReviewView, Severity } from '../src/core/review';
import { codicon, type Host, t } from './host';

const ICON: Record<Severity, string> = { error: 'error', warning: 'warning', note: 'info' };

/**
 * `/pr` in the Assistant (#248): the summary, the finding in focus with what to do with it (open the code, compare
 * with the diff, ask for a fix, dismiss, comment on the pull request), and every finding by file to jump to.
 * Each button runs a command of the extension, which sends the view back.
 */
export function ReviewSteps({ review, host }: { review: ReviewView; host: Host }): React.ReactElement {
    const run = (command: string, fingerprint?: string) => host.post({ type: 'command', command, args: fingerprint ? [fingerprint] : [] });
    const current = review.findings[review.current];
    const open = review.findings.filter((finding) => finding.state === 'open').length;
    const handled = review.findings.length - open;
    const files = new Map<string, ReviewView['findings']>();
    for (const finding of review.findings) {
        files.set(finding.path, [...(files.get(finding.path) ?? []), finding]);
    }
    return (
        <section className="bk-review" aria-label={t('Pull request review')}>
            <div className="bk-review-summary">
                {review.pr && (
                    <div className="bk-review-pr">
                        <span className={codicon('git-pull-request')} aria-hidden="true" />{' '}
                        <button type="button" className="bk-link-button" onClick={() => host.openExternal(review.pr?.url ?? '')}>
                            #{review.pr.number} {review.pr.title}
                        </button>{' '}
                        <span className="bk-muted">
                            {review.pr.head} → {review.pr.base}
                        </span>
                    </div>
                )}
                <div className="bk-review-counts">
                    {(['error', 'warning', 'note'] as Severity[]).map((severity) => (
                        <span key={severity} className="bk-review-count" data-severity={severity}>
                            <span className={codicon(ICON[severity])} aria-hidden="true" /> {review.counts[severity]}{' '}
                            {severity === 'error' ? t('errors') : severity === 'warning' ? t('warnings') : t('notes')}
                        </span>
                    ))}
                    <span className="bk-muted">{t('{0} files', review.files)}</span>
                </div>
                {review.findings.length > 0 && (
                    <div className="bk-review-progress" role="status">
                        {t('{0} of {1} findings handled', handled, review.findings.length)}
                        <progress max={review.findings.length} value={handled} aria-hidden="true" />
                    </div>
                )}
            </div>
            {current ? (
                <div className="bk-review-current" data-severity={current.severity} data-state={current.state}>
                    <div className="bk-review-step">
                        {t('Finding {0} of {1}', review.current + 1, review.findings.length)}
                        {current.state !== 'open' && (
                            <span className="bk-review-state">{current.state === 'dismissed' ? t('dismissed') : t('commented')}</span>
                        )}
                    </div>
                    <div className="bk-review-title">
                        <span className={codicon(ICON[current.severity])} aria-hidden="true" /> {current.title}
                    </div>
                    <div className="bk-muted">
                        <code>
                            {current.path}
                            {current.line ? `:${current.line}` : ''}
                        </code>{' '}
                        · <code>{current.rule}</code>
                        {current.hypothesis ? ` · ${t('hypothesis')}` : ''}
                    </div>
                    {current.explanation && <p>{current.explanation}</p>}
                    {current.remediation && (
                        <p>
                            {t('Suggested')}: {current.remediation}
                        </p>
                    )}
                    <div className="bk-review-actions">
                        <button type="button" onClick={() => run('brokspace.review.open', current.fingerprint)}>
                            <span className={codicon('go-to-file')} aria-hidden="true" /> {t('Go to Code')}
                        </button>
                        <button type="button" onClick={() => run('brokspace.review.compare', current.fingerprint)}>
                            <span className={codicon('diff')} aria-hidden="true" /> {t('Compare with Diff')}
                        </button>
                        <button type="button" onClick={() => run('brokspace.review.askFix', current.fingerprint)}>
                            <span className={codicon('sparkle')} aria-hidden="true" /> {t('Ask for a Fix')}
                        </button>
                        {current.state === 'dismissed' ? (
                            <button type="button" onClick={() => run('brokspace.review.restore', current.fingerprint)}>
                                <span className={codicon('discard')} aria-hidden="true" /> {t('Restore')}
                            </button>
                        ) : (
                            <button type="button" onClick={() => run('brokspace.review.dismiss', current.fingerprint)}>
                                <span className={codicon('close')} aria-hidden="true" /> {t('Dismiss')}
                            </button>
                        )}
                        {review.canComment && current.state === 'open' && (
                            <button type="button" onClick={() => run('brokspace.review.comment', current.fingerprint)}>
                                <span className={codicon('comment')} aria-hidden="true" /> {t('Comment on PR')}
                            </button>
                        )}
                    </div>
                    <div className="bk-review-nav">
                        <button
                            type="button"
                            className="bk-link-button"
                            onClick={() => run('brokspace.review.previous', current.fingerprint)}
                        >
                            <span className={codicon('arrow-left')} aria-hidden="true" /> {t('Previous')}
                        </button>
                        <button type="button" className="bk-link-button" onClick={() => run('brokspace.review.next', current.fingerprint)}>
                            {t('Next')} <span className={codicon('arrow-right')} aria-hidden="true" />
                        </button>
                    </div>
                </div>
            ) : (
                review.findings.length > 0 && (
                    <div className="bk-review-done">
                        <span className={codicon('check-all')} aria-hidden="true" /> {t('Every finding was handled.')}
                    </div>
                )
            )}
            {review.findings.length > 0 && (
                <details className="bk-review-files" open={files.size <= 4}>
                    <summary>{t('Findings by file')}</summary>
                    {[...files.entries()].map(([path, list]) => (
                        <div key={path} className="bk-review-file">
                            <div className="bk-review-file-name">
                                <span className={codicon('file')} aria-hidden="true" /> {path}
                            </div>
                            <ul>
                                {list.map((finding) => (
                                    <li key={finding.fingerprint} data-state={finding.state}>
                                        <button
                                            type="button"
                                            className="bk-link-button"
                                            aria-current={finding === current ? 'step' : undefined}
                                            onClick={() => run('brokspace.review.open', finding.fingerprint)}
                                        >
                                            <span className={codicon(ICON[finding.severity])} aria-hidden="true" />{' '}
                                            {finding.line ? `${finding.line}: ` : ''}
                                            {finding.title}
                                        </button>
                                        {finding.state !== 'open' && (
                                            <span className="bk-review-state">
                                                {finding.state === 'dismissed' ? t('dismissed') : t('commented')}
                                            </span>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
                </details>
            )}
            <div className="bk-review-footer">
                <button type="button" className="bk-link-button" onClick={() => run('brokspace.review.clear')}>
                    {t('Clear the highlights')}
                </button>
            </div>
        </section>
    );
}
