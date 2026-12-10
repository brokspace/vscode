// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * Live token usage: reads `brok usage --json` (the counts brok recorded, never a prompt or an
 * answer), draws a status bar item and the Usage view of the side bar, and, only when the user
 * set a limit, warns once a day. Local only: nothing is sent anywhere.
 */

import * as vscode from 'vscode';
import { message } from './core/brok';
import { EMPTY_VIEW, formatCost, formatTokens, parsePrices, statusText, type UsageView, utcOffsetMinutes, viewOf } from './core/usage';
import type { BrokspaceModel } from './model';
import { showWarningMessage } from './notify';
import type { HostMessage, WebviewMessage } from './webview-protocol';
import { html } from './webviews';

const t = vscode.l10n.t;

/** While the Usage view is on screen, or an answer just ended. */
const FAST_MS = 5_000;
/** Only the status bar needs it. */
const SLOW_MS = 30_000;
/** Answers write their metrics just before they end: a short wait bundles a burst into one read. */
const SOON_MS = 400;
const WARNED_KEY = 'brokspace.usage.warned';
const PERIODS = [7, 30];

function settings() {
    const config = vscode.workspace.getConfiguration('brokspace.usage');
    return {
        statusBar: config.get<boolean>('statusBar', true),
        prices: parsePrices(config.get<unknown>('prices', {})),
        currency: config.get<string>('currency', 'USD') || 'USD',
        budget: {
            tokens: Math.max(0, config.get<number>('dailyTokenLimit', 0)),
            cost: Math.max(0, config.get<number>('dailyCostLimit', 0)),
        },
    };
}

/** Reads usage on a timer and after answers, and tells whoever draws it. */
export class UsageMonitor implements vscode.Disposable {
    private readonly emitter = new vscode.EventEmitter<UsageView>();
    readonly onDidChange = this.emitter.event;
    private readonly disposables: vscode.Disposable[] = [this.emitter];
    private current: UsageView = EMPTY_VIEW;
    /** When this editor session began: what "session" sums from (brok reads RFC 3339 with seconds). */
    private readonly sessionStart = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    private period = PERIODS[0] as number;
    private visible = false;
    private timer: NodeJS.Timeout | undefined;
    private soon: NodeJS.Timeout | undefined;
    private reading = false;
    private again = false;
    /** The brok version that has no `brok usage`: not asked again until brok changes. */
    private unsupportedFor: string | undefined;

    constructor(
        private readonly model: BrokspaceModel,
        private readonly state: vscode.Memento,
    ) {
        this.disposables.push(
            model.onDidChange(() => this.schedule()),
            model.onDidAnswer(() => this.refreshSoon()),
            vscode.workspace.onDidChangeConfiguration((e) => {
                if (e.affectsConfiguration('brokspace.usage')) {
                    this.schedule();
                    this.refreshSoon();
                }
            }),
            vscode.window.onDidChangeWindowState((window) => window.focused && this.refreshSoon()),
        );
        this.schedule();
    }

    dispose(): void {
        clearTimeout(this.timer);
        clearTimeout(this.soon);
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
    }

    get view(): UsageView {
        return this.current;
    }

    get statusBarEnabled(): boolean {
        return settings().statusBar;
    }

    setVisible(visible: boolean): void {
        this.visible = visible;
        this.schedule();
        if (visible) {
            this.refreshSoon();
        }
    }

    setPeriod(days: number): void {
        if (PERIODS.includes(days) && days !== this.period) {
            this.period = days;
            this.refreshSoon();
        }
    }

    /** Reads again in a moment (an answer ended, a setting changed). */
    refreshSoon(): void {
        clearTimeout(this.soon);
        this.soon = setTimeout(() => void this.read(), SOON_MS);
    }

    /** One timer, at the pace the screen needs; none while nothing shows usage. */
    private schedule(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        if (!this.model.ready || (!this.visible && !settings().statusBar)) {
            return;
        }
        this.timer = setTimeout(
            async () => {
                if (vscode.window.state.focused) {
                    await this.read();
                }
                this.schedule();
            },
            this.visible ? FAST_MS : SLOW_MS,
        );
    }

    private publish(view: UsageView): void {
        this.current = view;
        this.emitter.fire(view);
    }

    async read(): Promise<void> {
        const ready = this.model.ready;
        const root = this.model.root;
        if (!ready || !root) {
            this.publish({ ...EMPTY_VIEW, period: this.period });
            return;
        }
        const version = ready.info.version ?? '';
        const { prices, currency, budget } = settings();
        if (this.unsupportedFor === version) {
            return;
        }
        if (this.reading) {
            this.again = true;
            return;
        }
        this.reading = true;
        try {
            const now = new Date();
            const report = await this.model.brok.usage(root, Math.max(this.period, 2), this.sessionStart, utcOffsetMinutes(now));
            this.publish(viewOf(report, { period: this.period, prices, budget, currency, now }));
            this.unsupportedFor = undefined;
            void this.warn();
        } catch (error) {
            const text = message(error);
            if (/unrecognized subcommand/.test(text)) {
                this.unsupportedFor = version;
                this.publish({ ...EMPTY_VIEW, status: 'unsupported', period: this.period, currency });
            } else {
                // Keep what was drawn; say why it is stale.
                this.publish({ ...this.current, status: 'error', message: text, period: this.period });
            }
        } finally {
            this.reading = false;
            if (this.again) {
                this.again = false;
                this.refreshSoon();
            }
        }
    }

    /** The limit the user set was reached: say so once a day, and never block anything. */
    private async warn(): Promise<void> {
        const state = this.current.budget;
        if (!state?.over) {
            return;
        }
        const { currency } = settings();
        const day = new Date().toDateString();
        if (this.state.get<string>(WARNED_KEY) === day) {
            return;
        }
        await this.state.update(WARNED_KEY, day);
        const used = state.kind === 'tokens' ? t('{0} tokens', formatTokens(state.used)) : formatCost(state.used, currency);
        const limit = state.kind === 'tokens' ? t('{0} tokens', formatTokens(state.limit)) : formatCost(state.limit, currency);
        const open = t('Show Token Usage');
        const choice = await showWarningMessage(
            t('You have used {0} today, which reaches the limit of {1} you set for Brokspace.', used, limit),
            open,
        );
        if (choice === open) {
            void vscode.commands.executeCommand('brokspace.openUsage');
        }
    }
}

/** A short text of what was used, for the status bar tooltip. */
function tooltip(view: UsageView): vscode.MarkdownString {
    const text = new vscode.MarkdownString();
    const line = (label: string, summary: NonNullable<UsageView['today']>) => {
        const cost = summary.cost !== undefined ? ` · ${formatCost(summary.cost, view.currency)}${summary.partial ? '+' : ''}` : '';
        return `${label}: ${t('{0} in · {1} out', formatTokens(summary.input), formatTokens(summary.output))}${cost}`;
    };
    if (view.today) {
        text.appendText(line(t('Today'), view.today));
    }
    if (view.session) {
        text.appendMarkdown('\n\n');
        text.appendText(line(t('This session'), view.session));
    }
    const top = view.models.find((model) => !model.notReported);
    if (top) {
        text.appendMarkdown('\n\n');
        text.appendText(t('Most used: {0}', top.name));
    }
    if (view.today && view.today.notReported > 0) {
        text.appendMarkdown('\n\n');
        text.appendText(t('{0} answers today did not report tokens (agent CLIs do not).', view.today.notReported));
    }
    text.appendMarkdown('\n\n');
    text.appendText(t('Counts the providers reported, kept on this machine. Costs are estimates from the prices you set. Click to open.'));
    return text;
}

/** Today's tokens, in the status bar, once a model reported some. */
export function usageStatusBar(monitor: UsageMonitor): vscode.Disposable {
    const item = vscode.window.createStatusBarItem('brokspace.usage', vscode.StatusBarAlignment.Left, 99);
    item.name = t('Brokspace token usage');
    item.command = 'brokspace.openUsage';
    const update = (view: UsageView) => {
        const today = view.today;
        if (view.status !== 'ready' || !monitor.statusBarEnabled || !today || today.input + today.output === 0) {
            item.hide();
            return;
        }
        item.text = `$(graph) ${statusText(today)}`;
        item.accessibilityInformation = { label: t('Tokens used today: {0}', formatTokens(today.input + today.output)), role: 'button' };
        item.backgroundColor = view.budget?.over ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
        item.tooltip = tooltip(view);
        item.show();
    };
    const listener = monitor.onDidChange(update);
    const config = vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('brokspace.usage') && update(monitor.view));
    update(monitor.view);
    return vscode.Disposable.from(item, listener, config);
}

/** The Usage view of the side bar. */
export class UsageViewProvider implements vscode.WebviewViewProvider {
    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly monitor: UsageMonitor,
    ) {}

    resolveWebviewView(view: vscode.WebviewView): void {
        const webview = view.webview;
        webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this.context.extensionUri, 'dist'),
                vscode.Uri.joinPath(this.context.extensionUri, 'media'),
            ],
        };
        webview.html = html(webview, this.context.extensionUri, 'usage');
        const post = (msg: HostMessage) => void webview.postMessage(msg);
        const disposables: vscode.Disposable[] = [
            this.monitor.onDidChange((usage) => post({ type: 'usage/state', view: usage })),
            webview.onDidReceiveMessage((msg: WebviewMessage) => {
                switch (msg.type) {
                    case 'ready':
                        post({ type: 'usage/state', view: this.monitor.view });
                        this.monitor.refreshSoon();
                        break;
                    case 'usage/period':
                        this.monitor.setPeriod(msg.days);
                        break;
                    case 'usage/refresh':
                        void this.monitor.read();
                        break;
                }
            }),
            view.onDidChangeVisibility(() => this.monitor.setVisible(view.visible)),
        ];
        this.monitor.setVisible(view.visible);
        view.onDidDispose(() => {
            this.monitor.setVisible(false);
            for (const disposable of disposables) {
                disposable.dispose();
            }
        });
    }
}
