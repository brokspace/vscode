// Brokspace for VS Code. SPDX-License-Identifier: MIT

import { execFile } from 'node:child_process';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { message } from './core/brok';
import {
    type CodeReviewReport,
    commentArgs,
    findingRange,
    githubRepository,
    nextOpen,
    PR_FIELDS,
    type PullRequest,
    parsePullRequest,
    parseReviewReport,
    type ReviewFinding,
    type ReviewView,
    reviewReportArgs,
    reviewView,
    type Severity,
} from './core/review';
import type { BrokspaceModel } from './model';
import { showErrorMessage, showInformationMessage, showWarningMessage } from './notify';

const t = vscode.l10n.t;

/** The scheme of the base side of a diff: `git show <rev>:<path>`, read only. */
export const BASE_SCHEME = 'brokspace-review';

interface Run {
    code: number;
    stdout: string;
    stderr: string;
}

function run(program: string, args: string[], cwd: string, timeout = 30_000): Promise<Run> {
    return new Promise((resolve) => {
        execFile(program, args, { cwd, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
            const code = error ? (typeof error.code === 'number' ? error.code : 127) : 0;
            resolve({ code, stdout: String(stdout), stderr: String(stderr || (error && !stdout ? error.message : '')) });
        });
    });
}

/**
 * Review findings in the editor (#248): decorations on the lines, a hover with what to do, a diff of the change
 * behind a finding, and the state of the step-by-step review the Assistant draws.
 */
export class ReviewFindings implements vscode.Disposable, vscode.HoverProvider {
    private report?: CodeReviewReport;
    private pr?: PullRequest;
    private repository?: string;
    /** The revision the diff compares with: the merge base of the pull request, or HEAD for local changes. */
    private base = 'HEAD';
    private canComment = false;
    private current?: string;
    private readonly dismissed = new Set<string>();
    private readonly commented = new Set<string>();
    private readonly changed = new vscode.EventEmitter<ReviewView | undefined>();
    /** The view changed: the Assistant draws it again. Undefined when the review was cleared. */
    readonly onDidChange = this.changed.event;
    private readonly decorations: Record<Severity, vscode.TextEditorDecorationType>;
    private readonly disposables: vscode.Disposable[] = [];

    constructor(private readonly model: BrokspaceModel) {
        const kind = (color: string, ruler: string): vscode.TextEditorDecorationType =>
            vscode.window.createTextEditorDecorationType({
                isWholeLine: true,
                backgroundColor: new vscode.ThemeColor(color),
                overviewRulerColor: new vscode.ThemeColor(ruler),
                overviewRulerLane: vscode.OverviewRulerLane.Right,
                borderWidth: '0 0 0 2px',
                borderStyle: 'solid',
                borderColor: new vscode.ThemeColor(ruler),
            });
        this.decorations = {
            error: kind('diffEditor.removedLineBackground', 'editorError.foreground'),
            warning: kind('editor.findMatchHighlightBackground', 'editorWarning.foreground'),
            note: kind('editor.wordHighlightBackground', 'editorInfo.foreground'),
        };
        this.disposables.push(
            this.changed,
            ...Object.values(this.decorations),
            vscode.workspace.registerTextDocumentContentProvider(BASE_SCHEME, {
                provideTextDocumentContent: (uri) => this.provideTextDocumentContent(uri),
            }),
            vscode.languages.registerHoverProvider({ scheme: 'file' }, this),
            vscode.window.onDidChangeVisibleTextEditors(() => this.decorate()),
        );
    }

    dispose(): void {
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
    }

    /** The view the Assistant draws, while there is a review. */
    view(): ReviewView | undefined {
        if (!this.report) {
            return undefined;
        }
        return reviewView(this.report, {
            dismissed: this.dismissed,
            commented: this.commented,
            current: this.current,
            pr: this.pr,
            canComment: this.canComment,
        });
    }

    private open(): ReviewFinding[] {
        return (this.report?.findings ?? []).filter((finding) => !finding.suppressed && !this.dismissed.has(finding.fingerprint));
    }

    private find(fingerprint: unknown): ReviewFinding | undefined {
        const key = typeof fingerprint === 'string' ? fingerprint : this.current;
        return this.report?.findings.find((finding) => finding.fingerprint === key);
    }

    private fire(): void {
        this.decorate();
        const view = this.view();
        if (view && !this.current) {
            this.current = view.findings[view.current]?.fingerprint;
        }
        this.changed.fire(this.view());
    }

    /** Draws the open findings in every visible editor of a file they name. */
    private decorate(): void {
        const root = this.model.root;
        const open = this.open();
        for (const editor of vscode.window.visibleTextEditors) {
            if (editor.document.uri.scheme !== 'file' || !root) {
                continue;
            }
            const relative = path.relative(root, editor.document.uri.fsPath).split(path.sep).join('/');
            for (const severity of Object.keys(this.decorations) as Severity[]) {
                const ranges = open
                    .filter((finding) => finding.severity === severity && finding.location.path === relative)
                    .map((finding) => {
                        const { start, end } = findingRange(finding);
                        return new vscode.Range(start, 0, end, 0);
                    });
                editor.setDecorations(this.decorations[severity], ranges);
            }
        }
    }

    /** The hover on a line with findings: what was found and what to do, with command links. */
    provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
        const root = this.model.root;
        if (!root || !this.report) {
            return undefined;
        }
        const relative = path.relative(root, document.uri.fsPath).split(path.sep).join('/');
        const here = this.open().filter((finding) => {
            const { start, end } = findingRange(finding);
            return finding.location.path === relative && position.line >= start && position.line <= end;
        });
        if (!here.length) {
            return undefined;
        }
        const parts = here.map((finding) => {
            const md = new vscode.MarkdownString(undefined, true);
            const link = (command: string, label: string) =>
                `[${label}](command:${command}?${encodeURIComponent(JSON.stringify([finding.fingerprint]))} "${label}")`;
            md.isTrusted = {
                enabledCommands: [
                    'brokspace.review.compare',
                    'brokspace.review.dismiss',
                    'brokspace.review.askFix',
                    'brokspace.review.comment',
                ],
            };
            md.appendMarkdown(`**$(${icon(finding.severity)}) ${escapeMarkdown(finding.title)}**  \n`);
            md.appendMarkdown(`\`${escapeMarkdown(finding.rule_id)}\`${finding.kind === 'hypothesis' ? ` · ${t('hypothesis')}` : ''}\n\n`);
            if (finding.explanation) {
                md.appendMarkdown(`${escapeMarkdown(finding.explanation)}\n\n`);
            }
            if (finding.remediation) {
                md.appendMarkdown(`${t('Suggested')}: ${escapeMarkdown(finding.remediation)}\n\n`);
            }
            const actions = [
                link('brokspace.review.compare', t('Compare with diff')),
                link('brokspace.review.askFix', t('Ask for a fix')),
                link('brokspace.review.dismiss', t('Dismiss')),
            ];
            if (this.canComment && this.pr) {
                actions.push(link('brokspace.review.comment', t('Comment on the PR')));
            }
            md.appendMarkdown(actions.join(' · '));
            return md;
        });
        return new vscode.Hover(parts);
    }

    /** The base side of a diff. */
    async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
        const root = this.model.root;
        const query = new URLSearchParams(uri.query);
        const rev = query.get('rev') ?? 'HEAD';
        const file = query.get('path') ?? '';
        if (!root || !file) {
            return '';
        }
        const result = await run('git', ['show', `${rev}:${file}`], root);
        // A file the change adds has no base: the diff shows it all as new.
        return result.code === 0 ? result.stdout : '';
    }

    /** Reviews the uncommitted changes (no `base`) or this branch against `base`, with brok's deterministic report. */
    async review(options: { base?: string; pr?: PullRequest; repository?: string } = {}): Promise<ReviewView | undefined> {
        const root = this.model.root;
        if (!root || !this.model.ready) {
            throw new Error(t('Set up this folder first, with the command "Brokspace: Set Up Workspace".'));
        }
        const result = await this.model.brok.run(root, reviewReportArgs(options.base));
        let report: CodeReviewReport;
        try {
            report = parseReviewReport(result.stdout);
        } catch {
            throw new Error(
                result.stderr.trim() || t('brok did not write a review report. Upgrade brok with "brok upgrade" to review in the editor.'),
            );
        }
        this.report = report;
        this.pr = options.pr;
        this.repository = options.repository;
        this.canComment = !!options.pr && !!options.repository && (await this.ghReady(root));
        this.base = options.base ? await this.mergeBase(root, options.base) : 'HEAD';
        this.dismissed.clear();
        this.commented.clear();
        this.current = undefined;
        this.fire();
        return this.view();
    }

    private async mergeBase(root: string, base: string): Promise<string> {
        const result = await run('git', ['merge-base', base, 'HEAD'], root);
        return result.code === 0 && result.stdout.trim() ? result.stdout.trim() : base;
    }

    private async ghReady(root: string): Promise<boolean> {
        return (await run('gh', ['auth', 'status'], root, 10_000)).code === 0;
    }

    /**
     * The pull request of the checked-out branch: `gh pr view`, else GitHub's API for a public repository
     * of the `origin` remote. Undefined when the branch has none.
     */
    async detectPullRequest(number?: number): Promise<{ pr: PullRequest; repository: string } | undefined> {
        const root = this.model.root;
        if (!root) {
            return undefined;
        }
        const remote = await run('git', ['remote', 'get-url', 'origin'], root);
        const repository = githubRepository(remote.stdout);
        const gh = await run('gh', ['pr', 'view', ...(number ? [String(number)] : []), '--json', PR_FIELDS], root);
        const fromGh = gh.code === 0 ? parsePullRequest(gh.stdout) : undefined;
        if (fromGh) {
            return { pr: fromGh, repository: repository ?? githubRepository(fromGh.url.replace(/\/pull\/\d+$/, '')) ?? '' };
        }
        if (!repository) {
            return undefined;
        }
        const branch = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root)).stdout.trim();
        const [owner] = repository.split('/');
        const url = number
            ? `https://api.github.com/repos/${repository}/pulls/${number}`
            : `https://api.github.com/repos/${repository}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`;
        try {
            const response = await fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'brokspace-vscode' } });
            if (!response.ok) {
                return undefined;
            }
            const body = (await response.json()) as unknown;
            const item = (Array.isArray(body) ? body[0] : body) as Record<string, unknown> | undefined;
            if (!item) {
                return undefined;
            }
            const base = item.base as { ref?: string } | undefined;
            const head = item.head as { ref?: string; sha?: string } | undefined;
            const pr = parsePullRequest(
                JSON.stringify({
                    number: item.number,
                    title: item.title,
                    url: item.html_url,
                    baseRefName: base?.ref,
                    headRefName: head?.ref,
                    headRefOid: head?.sha,
                    state: item.state,
                    isDraft: item.draft,
                    author: item.user,
                }),
            );
            return pr ? { pr, repository } : undefined;
        } catch {
            return undefined;
        }
    }

    /** Reviews the pull request of this branch (or `number`) against its base on `origin`. */
    async reviewPullRequest(number?: number): Promise<ReviewView | undefined> {
        const root = this.model.root;
        if (!root) {
            return undefined;
        }
        const found = await this.detectPullRequest(number);
        if (!found) {
            throw new Error(t('No pull request was found for this branch. Push it and open one, or name it: `/pr 123`.'));
        }
        const branch = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root)).stdout.trim();
        if (found.pr.headRefName && branch !== found.pr.headRefName) {
            // The findings are placed on the files on disk: they must be the ones of the pull request.
            throw new Error(
                t(
                    'Pull request #{0} is on the branch {1}, and {2} is checked out. Check it out first: gh pr checkout {0}',
                    found.pr.number,
                    found.pr.headRefName,
                    branch,
                ),
            );
        }
        await run('git', ['fetch', '--quiet', 'origin', found.pr.baseRefName], root, 60_000);
        const remoteBase = `origin/${found.pr.baseRefName}`;
        const known = await run('git', ['rev-parse', '--verify', '--quiet', remoteBase], root);
        return this.review({ base: known.code === 0 ? remoteBase : found.pr.baseRefName, pr: found.pr, repository: found.repository });
    }

    clear(): void {
        this.report = undefined;
        this.pr = undefined;
        this.current = undefined;
        this.dismissed.clear();
        this.commented.clear();
        this.decorate();
        this.changed.fire(undefined);
    }

    /** Opens the file of a finding at its lines, and makes it the one in focus. */
    async reveal(fingerprint?: unknown): Promise<void> {
        const finding = this.find(fingerprint);
        const root = this.model.root;
        if (!finding || !root) {
            return;
        }
        this.current = finding.fingerprint;
        const { start, end } = findingRange(finding);
        await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, finding.location.path)), {
            selection: new vscode.Range(start, 0, end, 0),
            preview: true,
        });
        this.fire();
    }

    /** A diff of the file of a finding: the base of the review on the left, the file on disk on the right. */
    async compare(fingerprint?: unknown): Promise<void> {
        const finding = this.find(fingerprint);
        const root = this.model.root;
        if (!finding || !root) {
            return;
        }
        this.current = finding.fingerprint;
        const file = finding.location.path;
        const left = vscode.Uri.from({
            scheme: BASE_SCHEME,
            path: `/${file}`,
            query: new URLSearchParams({ rev: this.base, path: file }).toString(),
        });
        const right = vscode.Uri.file(path.join(root, file));
        const { start, end } = findingRange(finding);
        const base = this.base === 'HEAD' ? 'HEAD' : this.base.slice(0, 8);
        await vscode.commands.executeCommand(
            'vscode.diff',
            left,
            right,
            t('{0} ({1} ↔ working tree): {2}', path.basename(file), base, finding.title),
            {
                selection: new vscode.Range(start, 0, end, 0),
                preview: true,
            } satisfies vscode.TextDocumentShowOptions,
        );
        this.fire();
    }

    dismiss(fingerprint?: unknown): void {
        const finding = this.find(fingerprint);
        if (!finding) {
            return;
        }
        this.dismissed.add(finding.fingerprint);
        this.step(finding.fingerprint, 1);
    }

    restore(fingerprint?: unknown): void {
        const finding = this.find(fingerprint);
        if (finding) {
            this.dismissed.delete(finding.fingerprint);
            this.current = finding.fingerprint;
            this.fire();
        }
    }

    /** Moves the focus to the next (or previous) open finding and opens it. */
    step(from: string | undefined, direction: 1 | -1): void {
        const view = this.view();
        if (!view) {
            return;
        }
        const next = nextOpen(view, from ?? this.current, direction);
        this.current = next ?? '';
        this.fire();
        if (next) {
            void this.reveal(next);
        }
    }

    /** The question the Assistant is asked to fix a finding: the finding and where, quoted as data. */
    fixPrompt(fingerprint?: unknown): string | undefined {
        const finding = this.find(fingerprint);
        if (!finding) {
            return undefined;
        }
        const where = finding.location.start_line ? `${finding.location.path}:${finding.location.start_line}` : finding.location.path;
        return [
            t('Propose a fix for this review finding in {0}. Show the change as a diff; do not apply it.', where),
            '',
            '```text',
            `${finding.severity}: ${finding.title} (${finding.rule_id})`,
            ...(finding.explanation ? [finding.explanation] : []),
            ...(finding.remediation ? [`Suggested: ${finding.remediation}`] : []),
            '```',
        ].join('\n');
    }

    /** Posts a finding on the pull request with `gh`, after the person confirms. */
    async comment(fingerprint?: unknown): Promise<void> {
        const finding = this.find(fingerprint);
        const root = this.model.root;
        if (!finding || !root || !this.pr || !this.repository) {
            return;
        }
        if (!this.canComment) {
            void showWarningMessage(t('Posting needs the GitHub CLI, signed in: run "gh auth login" in a terminal.'));
            return;
        }
        const post = t('Post Comment');
        const choice = await showInformationMessage(
            t('Post this finding as a comment on pull request #{0}? Everyone who can see the pull request will read it.', this.pr.number),
            { modal: true, detail: `${finding.location.path}: ${finding.title}` },
            post,
        );
        if (choice !== post) {
            return;
        }
        const result = await run('gh', commentArgs(this.pr, this.repository, finding), root, 60_000);
        if (result.code !== 0) {
            void showErrorMessage(t('GitHub did not take the comment: {0}', result.stderr.trim() || String(result.code)));
            return;
        }
        this.commented.add(finding.fingerprint);
        void showInformationMessage(t('Commented on pull request #{0}.', this.pr.number));
        this.step(finding.fingerprint, 1);
    }
}

function icon(severity: Severity): string {
    return severity === 'error' ? 'error' : severity === 'warning' ? 'warning' : 'info';
}

/** Text of a report is data: no Markdown links or HTML from it. */
function escapeMarkdown(text: string): string {
    return text.replace(/[\\`*_{}[\]()#+!<>|$]/g, (char) => `\\${char}`);
}

/** Registers the commands of the findings. `ask` sends a question to the Assistant. */
export function registerReviewCommands(
    findings: ReviewFindings,
    register: (id: string, run: (...args: unknown[]) => unknown) => void,
    assistant: { show(prompt?: string, route?: 'ask'): void },
): void {
    const failed = (error: unknown) => void showErrorMessage(message(error));
    register('brokspace.review.showFindings', () =>
        findings
            .review()
            .then(
                (view) =>
                    view &&
                    (view.findings.length
                        ? findings.step(undefined, 1)
                        : void showInformationMessage(t('brok found nothing to flag in your changes.'))),
                failed,
            ),
    );
    register('brokspace.reviewPullRequest', () => assistant.show('/pr'));
    register('brokspace.review.compare', (fingerprint) => findings.compare(fingerprint));
    register('brokspace.review.open', (fingerprint) => findings.reveal(fingerprint));
    register('brokspace.review.dismiss', (fingerprint) => findings.dismiss(fingerprint));
    register('brokspace.review.restore', (fingerprint) => findings.restore(fingerprint));
    register('brokspace.review.next', (fingerprint) => findings.step(typeof fingerprint === 'string' ? fingerprint : undefined, 1));
    register('brokspace.review.previous', (fingerprint) => findings.step(typeof fingerprint === 'string' ? fingerprint : undefined, -1));
    register('brokspace.review.comment', (fingerprint) => findings.comment(fingerprint).catch(failed));
    register('brokspace.review.askFix', (fingerprint) => {
        const prompt = findings.fixPrompt(fingerprint);
        if (prompt) {
            assistant.show(prompt, 'ask');
        }
    });
    register('brokspace.review.clear', () => findings.clear());
}
