// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCommand } from '../../src/core/composer';
import {
    type CodeReviewReport,
    commentArgs,
    findingRange,
    findingsByFile,
    githubRepository,
    nextOpen,
    type PullRequest,
    parsePrCommand,
    parsePullRequest,
    parseReviewReport,
    type ReviewFinding,
    reviewReportArgs,
    reviewView,
} from '../../src/core/review';

const finding = (fingerprint: string, path: string, severity: ReviewFinding['severity'], line?: number): ReviewFinding => ({
    fingerprint,
    rule_id: 'tests/source-without-test',
    severity,
    title: `title ${fingerprint}`,
    location: { path, ...(line ? { start_line: line } : {}) },
});

const report: CodeReviewReport = {
    schema_version: 1,
    status: 'complete',
    findings: [
        finding('a', 'src/b.ts', 'note', 9),
        finding('b', 'src/a.ts', 'warning', 3),
        finding('c', 'src/b.ts', 'error', 2),
        { ...finding('d', 'src/c.ts', 'error', 1), suppressed: true },
    ],
};

const pr: PullRequest = {
    number: 42,
    title: 'Fix it',
    url: 'https://github.com/o/r/pull/42',
    baseRefName: 'staging',
    headRefName: 'fix/it',
    headRefOid: 'abc123',
};

test('a report of brok review --report is read, and findings it cannot place are left out', () => {
    const parsed = parseReviewReport(
        JSON.stringify({ schema_version: 1, findings: [finding('a', 'x.ts', 'error', 1), { title: 'no location' }] }),
    );
    assert.equal(parsed.findings.length, 1);
    assert.throws(() => parseReviewReport('{"findings": []}'));
    assert.throws(() => parseReviewReport('not json'));
});

test('the report is asked with --key=value arguments', () => {
    assert.deepEqual(reviewReportArgs(), ['review', '--report', '--format=json']);
    assert.deepEqual(reviewReportArgs('origin/staging'), ['review', '--report', '--format=json', '--base=origin/staging']);
});

test('findings are grouped by file, the file with the most severe finding first, lines in order', () => {
    const groups = findingsByFile(report.findings.filter((item) => !item.suppressed));
    assert.deepEqual(
        groups.map((group) => [group.path, group.findings.map((item) => item.fingerprint)]),
        [
            ['src/b.ts', ['c', 'a']],
            ['src/a.ts', ['b']],
        ],
    );
});

test('a finding without lines covers the first line', () => {
    assert.deepEqual(findingRange(finding('x', 'f', 'note')), { start: 0, end: 0 });
    assert.deepEqual(findingRange({ ...finding('x', 'f', 'note', 4), location: { path: 'f', start_line: 4, end_line: 6 } }), {
        start: 3,
        end: 5,
    });
});

test('the view counts findings, skips suppressed ones, and steps through the open ones', () => {
    const view = reviewView(report, { dismissed: new Set(['c']), commented: new Set(), pr, canComment: true });
    assert.deepEqual(view.counts, { error: 1, warning: 1, note: 1 });
    assert.equal(view.files, 2);
    assert.equal(view.pr?.number, 42);
    assert.equal(view.canComment, true);
    // The first open one is in focus: `c` is dismissed.
    assert.equal(view.findings[view.current]?.fingerprint, 'a');
    assert.equal(nextOpen(view, 'a'), 'b');
    assert.equal(nextOpen(view, 'b'), 'a');
    assert.equal(nextOpen(view, 'a', -1), 'b');
    const done = reviewView(report, { dismissed: new Set(['a', 'b', 'c']), commented: new Set(), canComment: false });
    assert.equal(done.current, -1);
    assert.equal(nextOpen(done, undefined), undefined);
    // No pull request: nothing to comment on.
    assert.equal(done.canComment, false);
});

test('the pull request of gh pr view --json is read', () => {
    const read = parsePullRequest(JSON.stringify({ ...pr, author: { login: 'me' }, isDraft: false }));
    assert.equal(read?.number, 42);
    assert.equal(read?.author, 'me');
    assert.equal(parsePullRequest('no pull requests found'), undefined);
    assert.equal(parsePullRequest('{}'), undefined);
});

test('GitHub remotes give owner/repo, other remotes nothing', () => {
    assert.equal(githubRepository('https://github.com/brokspace/vscode.git\n'), 'brokspace/vscode');
    assert.equal(githubRepository('git@github.com:brokspace/vscode.git'), 'brokspace/vscode');
    assert.equal(githubRepository('ssh://git@github.com/brokspace/vscode'), 'brokspace/vscode');
    assert.equal(githubRepository('https://gitlab.com/a/b.git'), undefined);
});

test('a finding with a line is an inline comment on the head commit, one without is a comment on the pull request', () => {
    const inline = commentArgs(pr, 'o/r', finding('a', 'src/a.ts', 'warning', 3));
    assert.equal(inline[0], 'api');
    assert.ok(inline.includes('repos/o/r/pulls/42/comments'));
    assert.ok(inline.includes('commit_id=abc123'));
    assert.ok(inline.includes('line=3'));
    assert.ok(inline.includes('path=src/a.ts'));
    const general = commentArgs(pr, 'o/r', finding('b', 'src/a.ts', 'warning'));
    assert.deepEqual(general.slice(0, 5), ['pr', 'comment', '42', '--repo', 'o/r']);
    // Without the head commit an inline comment cannot be placed.
    assert.equal(commentArgs({ ...pr, headRefOid: undefined }, 'o/r', finding('a', 'src/a.ts', 'note', 3))[0], 'pr');
});

test('/pr is a command, with or without a number', () => {
    assert.deepEqual(parsePrCommand('/pr'), {});
    assert.deepEqual(parsePrCommand('/pr #12'), { number: 12 });
    assert.deepEqual(parsePrCommand(' /PR 7 '), { number: 7 });
    assert.equal(parsePrCommand('/print this'), undefined);
    assert.equal(parsePrCommand('/pr review it'), undefined);
    assert.equal(isCommand('/pr'), true);
});
