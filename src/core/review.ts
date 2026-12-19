// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * Review findings in the editor (#248): the report of `brok review --report`
 * (docs/pr-intelligence/report.md in brokspace/brok), the pull request of the
 * branch (`gh pr view --json`), and the step-by-step review the Assistant
 * draws. No `vscode` here: unit-tested.
 */

export type Severity = 'error' | 'warning' | 'note';

export interface FindingLocation {
    path: string;
    start_line?: number;
    end_line?: number;
}

export interface ReviewFinding {
    fingerprint: string;
    rule_id: string;
    category?: string;
    severity: Severity;
    confidence?: string;
    kind?: 'observed' | 'hypothesis';
    title: string;
    explanation?: string;
    remediation?: string;
    location: FindingLocation;
    evidence?: string[];
    suppressed?: boolean;
}

export interface CodeReviewReport {
    schema_version: number;
    target?: { kind?: string; base?: string; head?: string; repository?: string; pull_request?: number };
    status?: string;
    summary?: { files?: number; findings?: Partial<Record<Severity, number>>; highest_severity?: Severity | null };
    findings: ReviewFinding[];
    files?: { path: string; additions?: number; deletions?: number }[];
}

/** The pull request of a branch, as `gh pr view --json` gives it. */
export interface PullRequest {
    number: number;
    title: string;
    url: string;
    baseRefName: string;
    headRefName: string;
    headRefOid?: string;
    state?: string;
    isDraft?: boolean;
    author?: string;
}

/** The fields asked of `gh pr view`. */
export const PR_FIELDS = 'number,title,url,baseRefName,headRefName,headRefOid,state,isDraft,author';

const SEVERITIES: readonly Severity[] = ['error', 'warning', 'note'];

/** The report on stdout of `brok review --report`; throws when it is not one. */
export function parseReviewReport(text: string): CodeReviewReport {
    const data = JSON.parse(text) as Partial<CodeReviewReport>;
    if (!data || typeof data !== 'object' || typeof data.schema_version !== 'number' || !Array.isArray(data.findings ?? [])) {
        throw new Error('not a review report');
    }
    const findings = (data.findings ?? []).filter(
        (finding): finding is ReviewFinding =>
            !!finding &&
            typeof finding.fingerprint === 'string' &&
            typeof finding.title === 'string' &&
            typeof finding.location?.path === 'string' &&
            SEVERITIES.includes(finding.severity),
    );
    return { ...data, schema_version: data.schema_version, findings };
}

/** `gh pr view --json` output; undefined when it is no pull request. */
export function parsePullRequest(text: string): PullRequest | undefined {
    try {
        const data = JSON.parse(text) as Record<string, unknown>;
        if (typeof data.number !== 'number' || typeof data.url !== 'string') {
            return undefined;
        }
        const author = data.author as { login?: string } | undefined;
        return {
            number: data.number,
            title: String(data.title ?? ''),
            url: data.url,
            baseRefName: String(data.baseRefName ?? ''),
            headRefName: String(data.headRefName ?? ''),
            headRefOid: typeof data.headRefOid === 'string' ? data.headRefOid : undefined,
            state: typeof data.state === 'string' ? data.state : undefined,
            isDraft: data.isDraft === true,
            author: author?.login,
        };
    } catch {
        return undefined;
    }
}

/** `owner/repo` of a GitHub remote URL (https or ssh); undefined for anything else. */
export function githubRepository(remote: string): string | undefined {
    const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
        remote.trim(),
    );
    return match ? `${match[1]}/${match[2]}` : undefined;
}

/** Arguments of `brok review` for the deterministic report: local changes, or a branch against `base`. */
export function reviewReportArgs(base?: string): string[] {
    return ['review', '--report', '--format=json', ...(base ? [`--base=${base}`] : [])];
}

/** Findings that count: suppressed ones (accepted in the baseline) and dismissed ones are left out. */
export function activeFindings(report: CodeReviewReport, dismissed: ReadonlySet<string>): ReviewFinding[] {
    return report.findings.filter((finding) => !finding.suppressed && !dismissed.has(finding.fingerprint));
}

export interface FileFindings {
    path: string;
    findings: ReviewFinding[];
}

/** Findings grouped by file: files with the most severe finding first, then by path; lines in order inside a file. */
export function findingsByFile(findings: readonly ReviewFinding[]): FileFindings[] {
    const groups = new Map<string, ReviewFinding[]>();
    for (const finding of findings) {
        const list = groups.get(finding.location.path) ?? [];
        list.push(finding);
        groups.set(finding.location.path, list);
    }
    const rank = (list: ReviewFinding[]) => Math.min(...list.map((finding) => SEVERITIES.indexOf(finding.severity)));
    return [...groups.entries()]
        .map(([path, list]) => ({
            path,
            findings: [...list].sort((a, b) => (a.location.start_line ?? 0) - (b.location.start_line ?? 0)),
        }))
        .sort((a, b) => rank(a.findings) - rank(b.findings) || a.path.localeCompare(b.path));
}

/** Zero-based lines a finding covers in its file: its whole first line when it names none. */
export function findingRange(finding: ReviewFinding): { start: number; end: number } {
    const start = Math.max(0, (finding.location.start_line ?? 1) - 1);
    const end = Math.max(start, (finding.location.end_line ?? finding.location.start_line ?? 1) - 1);
    return { start, end };
}

/** The text of a pull request comment for a finding. Markdown; the evidence is quoted as code. */
export function commentBody(finding: ReviewFinding): string {
    const lines = [`**${finding.severity}: ${finding.title}** (\`${finding.rule_id}\`)`];
    if (finding.explanation) {
        lines.push('', finding.explanation);
    }
    if (finding.remediation) {
        lines.push('', `Suggested: ${finding.remediation}`);
    }
    if (finding.kind === 'hypothesis') {
        lines.push('', '_A model hypothesis, not a proven issue._');
    }
    lines.push('', '<sub>Found by brok review in Brokspace.</sub>');
    return lines.join('\n');
}

/**
 * `gh` arguments that post a finding on a pull request: an inline comment on the new side when the finding has a
 * line and the head commit is known, a comment on the pull request otherwise.
 */
export function commentArgs(pr: PullRequest, repository: string, finding: ReviewFinding): string[] {
    const body = commentBody(finding);
    const line = finding.location.end_line ?? finding.location.start_line;
    if (line && pr.headRefOid) {
        const start = finding.location.start_line;
        return [
            'api',
            '--method=POST',
            `repos/${repository}/pulls/${pr.number}/comments`,
            '-f',
            `body=${body}`,
            '-f',
            `commit_id=${pr.headRefOid}`,
            '-f',
            `path=${finding.location.path}`,
            '-F',
            `line=${line}`,
            '-f',
            'side=RIGHT',
            ...(start && start < line ? ['-F', `start_line=${start}`, '-f', 'start_side=RIGHT'] : []),
        ];
    }
    return ['pr', 'comment', String(pr.number), '--repo', repository, '--body', `\`${finding.location.path}\`\n\n${body}`];
}

/** `/pr` or `/pr 123`: the interactive review of a pull request in the Assistant. */
export function parsePrCommand(text: string): { number?: number } | undefined {
    const match = /^\/pr(?:\s+#?(\d+))?\s*$/i.exec(text.trim());
    if (!match) {
        return undefined;
    }
    return match[1] ? { number: Number(match[1]) } : {};
}

/** What the Assistant draws for a review: the summary, the finding in focus and the rest by file. */
export interface ReviewView {
    /** The pull request reviewed; absent for local changes. */
    pr?: { number: number; title: string; url: string; base: string; head: string };
    /** `gh` can post comments on it. */
    canComment: boolean;
    counts: Record<Severity, number>;
    files: number;
    status?: string;
    /** Index of the finding in focus within `findings`, -1 when the review is done. */
    current: number;
    findings: {
        fingerprint: string;
        path: string;
        line?: number;
        severity: Severity;
        title: string;
        explanation?: string;
        remediation?: string;
        rule: string;
        hypothesis: boolean;
        state: 'open' | 'dismissed' | 'commented';
    }[];
}

/** The view of a review: findings by file (most severe file first), the dismissed and commented ones marked. */
export function reviewView(
    report: CodeReviewReport,
    options: { dismissed: ReadonlySet<string>; commented: ReadonlySet<string>; current?: string; pr?: PullRequest; canComment: boolean },
): ReviewView {
    const ordered = findingsByFile(report.findings.filter((finding) => !finding.suppressed)).flatMap((group) => group.findings);
    const findings = ordered.map((finding) => ({
        fingerprint: finding.fingerprint,
        path: finding.location.path,
        line: finding.location.start_line,
        severity: finding.severity,
        title: finding.title,
        explanation: finding.explanation,
        remediation: finding.remediation,
        rule: finding.rule_id,
        hypothesis: finding.kind === 'hypothesis',
        state: options.dismissed.has(finding.fingerprint)
            ? ('dismissed' as const)
            : options.commented.has(finding.fingerprint)
              ? ('commented' as const)
              : ('open' as const),
    }));
    const counts: Record<Severity, number> = { error: 0, warning: 0, note: 0 };
    for (const finding of findings) {
        counts[finding.severity]++;
    }
    let current = options.current ? findings.findIndex((finding) => finding.fingerprint === options.current) : -1;
    if (current < 0 && options.current === undefined) {
        current = findings.findIndex((finding) => finding.state === 'open');
    }
    const pr = options.pr;
    return {
        pr: pr ? { number: pr.number, title: pr.title, url: pr.url, base: pr.baseRefName, head: pr.headRefName } : undefined,
        canComment: options.canComment && !!pr,
        counts,
        files: new Set(findings.map((finding) => finding.path)).size,
        status: report.status,
        current,
        findings,
    };
}

/** The finding after `fingerprint` that is still open, wrapping around; undefined when none is open. */
export function nextOpen(view: ReviewView, fingerprint: string | undefined, step: 1 | -1 = 1): string | undefined {
    const all = view.findings;
    if (!all.length) {
        return undefined;
    }
    const from = fingerprint ? all.findIndex((finding) => finding.fingerprint === fingerprint) : -1;
    for (let i = 1; i <= all.length; i++) {
        const finding = all[(((from + step * i) % all.length) + all.length) % all.length];
        if (finding && finding.state === 'open' && finding.fingerprint !== fingerprint) {
            return finding.fingerprint;
        }
    }
    return undefined;
}
