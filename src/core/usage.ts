// Brokspace for VS Code. SPDX-License-Identifier: MIT

// Token usage of the model providers, from `brok usage --json` (brokspace/brok#521): what the
// providers reported, per model and per day, and what that costs when the user told the extension
// a price. No `vscode` imports (the webview bundles this file): unit-tested with `node:test`.
//
// Honesty rules: a model that reported no tokens (an agent CLI, an older provider) is "not
// reported", never zero; a cost exists only for a model with a price the user entered, and is an
// estimate; nothing here reads a prompt or an answer.

/** Sums of answers (`totals` of `brok usage --json`). */
export interface UsageTotals {
    answers: number;
    failed: number;
    /** Answers whose provider reported token counts: only these add to the tokens. */
    reported: number;
    input_tokens: number;
    output_tokens: number;
}

export interface ModelUsage {
    provider: string;
    model: string;
    answers: number;
    reported: number;
    input_tokens: number;
    output_tokens: number;
    /** An agent CLI answered: it reports no counts. */
    cli: boolean;
    ms_total: number;
}

export interface DayUsage extends UsageTotals {
    /** `YYYY-MM-DD` in the zone brok was asked for. */
    day: string;
    models: ModelUsage[];
}

export interface RecentAnswer {
    at: string;
    provider?: string;
    model?: string;
    skill?: string;
    ms?: number;
    ok: boolean;
    input_tokens?: number;
    output_tokens?: number;
}

/** `brok usage --json`. */
export interface UsageReport {
    schema: number;
    enabled: boolean;
    days: number;
    totals: UsageTotals;
    models: ModelUsage[];
    daily: DayUsage[];
    recent: RecentAnswer[];
    since?: { at: string; totals: UsageTotals; models: ModelUsage[] };
}

/** What a model costs, in the user's currency per million tokens. */
export interface Price {
    input: number;
    output: number;
}

/** `provider/model` (or just `model`) to its price. */
export type PriceTable = Record<string, Price>;

/** The setting `brokspace.usage.prices`: entries that are not a name with two non-negative numbers are ignored. */
export function parsePrices(raw: unknown): PriceTable {
    const table: PriceTable = Object.create(null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return table;
    }
    for (const [name, value] of Object.entries(raw)) {
        const { input, output } = (value ?? {}) as Record<string, unknown>;
        if (name.trim() && isPrice(input) && isPrice(output)) {
            table[name.trim()] = { input, output };
        }
    }
    return table;
}

function isPrice(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** The price of a model: its `provider/model` entry first, then its `model` entry. */
export function priceFor(prices: PriceTable, provider: string, model: string): Price | undefined {
    return prices[`${provider}/${model}`] ?? prices[model];
}

/** What `input` and `output` tokens cost at `price`. */
export function costOf(input: number, output: number, price: Price): number {
    return (input * price.input + output * price.output) / 1_000_000;
}

/** `950`, `1.2k`, `3.4M`. */
export function formatTokens(count: number): string {
    if (count < 1_000) {
        return String(Math.round(count));
    }
    if (count < 1_000_000) {
        return `${trim(count / 1_000)}k`;
    }
    return `${trim(count / 1_000_000)}M`;
}

function trim(value: number): string {
    return (value < 10 ? value.toFixed(1) : value.toFixed(0)).replace(/\.0$/, '');
}

/** `~$0.42`, `<$0.01`: always an estimate. `currency` is an ISO code; an unknown one is written as is. */
export function formatCost(amount: number, currency = 'USD'): string {
    const money = (value: number) => {
        try {
            return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: value < 1 ? 3 : 2 }).format(value);
        } catch {
            return `${currency} ${value.toFixed(2)}`;
        }
    };
    if (amount > 0 && amount < 0.01) {
        return `<${money(0.01)}`;
    }
    return `~${money(amount)}`;
}

/** `1.8 s`, `2.5 min`. */
export function formatDuration(ms: number): string {
    if (ms < 1_000) {
        return `${Math.round(ms)} ms`;
    }
    return ms < 60_000 ? `${(ms / 1_000).toFixed(1)} s` : `${(ms / 60_000).toFixed(1)} min`;
}

/** One total, as the view draws it. */
export interface Summary {
    answers: number;
    /** Answers without token counts (an agent CLI, a provider that reports none). */
    notReported: number;
    input: number;
    output: number;
    /** Estimated cost: absent when no model of the reported ones has a price. */
    cost?: number;
    /** Some reported tokens belong to a model with no price, so `cost` leaves them out. */
    partial: boolean;
}

/** Adds up `models` (of a day, a session or the period) and prices them. */
export function summarize(models: readonly ModelUsage[], prices: PriceTable): Summary {
    const summary: Summary = { answers: 0, notReported: 0, input: 0, output: 0, partial: false };
    for (const model of models) {
        summary.answers += model.answers;
        summary.notReported += model.answers - model.reported;
        summary.input += model.input_tokens;
        summary.output += model.output_tokens;
        if (model.reported === 0) {
            continue;
        }
        const price = priceFor(prices, model.provider, model.model);
        if (price) {
            summary.cost = (summary.cost ?? 0) + costOf(model.input_tokens, model.output_tokens, price);
        } else {
            summary.partial = true;
        }
    }
    return summary;
}

/** The calendar day of `date` in its own time zone, `YYYY-MM-DD`. */
export function localDay(date: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Minutes east of UTC of this machine now: what `brok usage --utc-offset` takes. */
export function utcOffsetMinutes(date: Date): number {
    return -date.getTimezoneOffset() || 0;
}

/** One bar of the chart. */
export interface Bar {
    day: string;
    input: number;
    output: number;
    cost?: number;
    /** Answers that day without token counts. */
    notReported: number;
}

/** The last `count` local days ending today, oldest first, with the days brok had nothing for as empty bars. */
export function bars(daily: readonly DayUsage[], count: number, today: Date, prices: PriceTable): Bar[] {
    const byDay = new Map(daily.map((day) => [day.day, day]));
    const result: Bar[] = [];
    for (let back = count - 1; back >= 0; back--) {
        const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
        const key = localDay(date);
        const entry = byDay.get(key);
        const summary = summarize(entry?.models ?? [], prices);
        result.push({ day: key, input: summary.input, output: summary.output, cost: summary.cost, notReported: summary.notReported });
    }
    return result;
}

/** One model in the breakdown. */
export interface ModelRow {
    name: string;
    answers: number;
    /** No answer of this model carried token counts. */
    notReported: boolean;
    cli: boolean;
    input: number;
    output: number;
    cost?: number;
    /** Average time of an answer, in milliseconds. */
    averageMs?: number;
}

export function modelRows(models: readonly ModelUsage[], prices: PriceTable): ModelRow[] {
    return models.map((model) => {
        const price = model.reported > 0 ? priceFor(prices, model.provider, model.model) : undefined;
        return {
            name: model.provider && model.model ? `${model.provider}/${model.model}` : model.provider || model.model,
            answers: model.answers,
            notReported: model.reported === 0,
            cli: model.cli,
            input: model.input_tokens,
            output: model.output_tokens,
            cost: price ? costOf(model.input_tokens, model.output_tokens, price) : undefined,
            averageMs: model.answers > 0 && model.ms_total > 0 ? model.ms_total / model.answers : undefined,
        };
    });
}

/** The optional daily limit: off when both are 0. */
export interface Budget {
    tokens: number;
    cost: number;
}

export interface BudgetState {
    kind: 'tokens' | 'cost';
    used: number;
    limit: number;
    over: boolean;
}

/** Where today stands against the limit the user set; absent when none is set. The token limit comes first. */
export function budgetState(today: Summary, budget: Budget): BudgetState | undefined {
    if (budget.tokens > 0) {
        const used = today.input + today.output;
        return { kind: 'tokens', used, limit: budget.tokens, over: used >= budget.tokens };
    }
    if (budget.cost > 0 && today.cost !== undefined) {
        return { kind: 'cost', used: today.cost, limit: budget.cost, over: today.cost >= budget.cost };
    }
    return undefined;
}

/** What the extension knows about usage. */
export type UsageStatus =
    /** Nothing asked yet. */
    | 'loading'
    | 'ready'
    /** This brok has no `brok usage`. */
    | 'unsupported'
    /** `metrics.enabled` is false in this workspace. */
    | 'off'
    | 'error';

/** Everything the usage view draws. */
export interface UsageView {
    status: UsageStatus;
    /** Why, for `error` and `unsupported`. */
    message?: string;
    /** Days the chart and the model breakdown cover. */
    period: number;
    session?: Summary;
    today?: Summary;
    span?: Summary;
    bars: Bar[];
    models: ModelRow[];
    recent: { at: string; name?: string; input?: number; output?: number; ms?: number; ok: boolean; skill?: string; cost?: number }[];
    currency: string;
    /** The user entered at least one price. */
    priced: boolean;
    budget?: BudgetState;
    /** When this was read (ISO). */
    updated?: string;
}

export const EMPTY_VIEW: UsageView = { status: 'loading', period: 7, bars: [], models: [], recent: [], currency: 'USD', priced: false };

export interface ViewOptions {
    period: number;
    prices: PriceTable;
    budget: Budget;
    currency: string;
    now: Date;
}

/** The view of a report. */
export function viewOf(report: UsageReport, { period, prices, budget, currency, now }: ViewOptions): UsageView {
    const today = summarize(report.daily.find((day) => day.day === localDay(now))?.models ?? [], prices);
    const view: UsageView = {
        status: report.enabled ? 'ready' : 'off',
        period,
        session: report.since ? summarize(report.since.models, prices) : undefined,
        today,
        span: summarize(report.models, prices),
        bars: bars(report.daily, period, now, prices),
        models: modelRows(report.models, prices),
        recent: report.recent.map((answer) => {
            const price = answer.provider && answer.model ? priceFor(prices, answer.provider, answer.model) : undefined;
            const reported = answer.input_tokens !== undefined || answer.output_tokens !== undefined;
            return {
                at: answer.at,
                name: answer.provider && answer.model ? `${answer.provider}/${answer.model}` : undefined,
                input: answer.input_tokens,
                output: answer.output_tokens,
                ms: answer.ms,
                ok: answer.ok,
                skill: answer.skill,
                cost: price && reported ? costOf(answer.input_tokens ?? 0, answer.output_tokens ?? 0, price) : undefined,
            };
        }),
        currency,
        priced: Object.keys(prices).length > 0,
        budget: budgetState(today, budget),
        updated: now.toISOString(),
    };
    return view;
}

/** Whether `report` is what this extension reads (a newer brok may change the schema). */
export function isUsageReport(value: unknown): value is UsageReport {
    const report = value as Partial<UsageReport> | undefined;
    return (
        !!report &&
        report.schema === 1 &&
        typeof report.enabled === 'boolean' &&
        !!report.totals &&
        Array.isArray(report.models) &&
        Array.isArray(report.daily) &&
        Array.isArray(report.recent)
    );
}

/** The one line of the status bar: tokens of today. */
export function statusText(today: Summary): string {
    return formatTokens(today.input + today.output);
}
