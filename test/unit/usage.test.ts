// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { parseEvent, tokenUsage } from '../../src/core/brok';
import {
    bars,
    budgetState,
    costOf,
    type DayUsage,
    formatCost,
    formatTokens,
    isUsageReport,
    localDay,
    type ModelUsage,
    modelRows,
    parsePrices,
    priceFor,
    summarize,
    type UsageReport,
    viewOf,
} from '../../src/core/usage';

const model = (over: Partial<ModelUsage>): ModelUsage => ({
    provider: 'claude',
    model: 'sonnet',
    answers: 1,
    reported: 1,
    input_tokens: 1_000_000,
    output_tokens: 100_000,
    cli: false,
    ms_total: 2_000,
    ...over,
});

const prices = parsePrices({ 'claude/sonnet': { input: 3, output: 15 } });

describe('prices', () => {
    it('keeps only a name with two non-negative numbers', () => {
        const table = parsePrices({
            'a/b': { input: 1, output: 2 },
            c: { input: -1, output: 2 },
            d: { input: 1 },
            e: 'cheap',
            f: null,
            ' g ': { input: 0, output: 0 },
        });
        assert.deepEqual(Object.keys(table).sort(), ['a/b', 'g']);
        assert.deepEqual(Object.keys(parsePrices(undefined)), []);
        assert.deepEqual(Object.keys(parsePrices([1, 2])), []);
    });

    it('finds the provider/model entry first, then the model', () => {
        const table = parsePrices({ sonnet: { input: 1, output: 1 }, 'claude/sonnet': { input: 3, output: 15 } });
        assert.equal(priceFor(table, 'claude', 'sonnet')?.input, 3);
        assert.equal(priceFor(table, 'other', 'sonnet')?.input, 1);
        assert.equal(priceFor(table, 'claude', 'haiku'), undefined);
        assert.equal(priceFor(parsePrices({ __proto__: { input: 1, output: 1 } }), 'x', 'toString'), undefined);
    });

    it('prices per million tokens', () => {
        assert.equal(costOf(1_000_000, 100_000, { input: 3, output: 15 }), 4.5);
    });
});

describe('formatting', () => {
    it('writes counts and costs as estimates', () => {
        assert.equal(formatTokens(950), '950');
        assert.equal(formatTokens(1_234), '1.2k');
        assert.equal(formatTokens(18_400), '18k');
        assert.equal(formatTokens(1_000), '1k');
        assert.equal(formatTokens(3_400_000), '3.4M');
        assert.equal(formatCost(0.42), '~$0.42');
        assert.equal(formatCost(0.004), '<$0.01');
        assert.equal(formatCost(12.5, 'BRL'), '~R$12.50');
        assert.match(formatCost(1, 'NOPE!'), /^~?NOPE! 1\.00$|^~?NOPE!/);
    });
});

describe('summaries', () => {
    it('leaves a model without a price out of the cost and says so', () => {
        const total = summarize([model({}), model({ provider: 'x', model: 'y', input_tokens: 10, output_tokens: 1 })], prices);
        assert.equal(total.cost, 4.5);
        assert.equal(total.partial, true);
        assert.equal(total.input, 1_000_010);
    });

    it('has no cost when no model has a price, and never turns "not reported" into zero tokens of cost', () => {
        assert.equal(summarize([model({})], {}).cost, undefined);
        const cli = summarize(
            [model({ provider: 'codex', model: 'cli', reported: 0, input_tokens: 0, output_tokens: 0, cli: true })],
            prices,
        );
        assert.equal(cli.cost, undefined);
        assert.equal(cli.notReported, 1);
        assert.equal(cli.partial, false);
        const rows = modelRows([model({ reported: 0, input_tokens: 0, output_tokens: 0 })], prices);
        assert.equal(rows[0]?.notReported, true);
        assert.equal(rows[0]?.cost, undefined);
    });
});

describe('days', () => {
    it('lists the last days ending today, empty where brok had nothing', () => {
        const today = new Date(2026, 11, 10, 15, 0);
        const daily: DayUsage[] = [
            {
                day: '2026-12-09',
                answers: 1,
                failed: 0,
                reported: 1,
                input_tokens: 5,
                output_tokens: 1,
                models: [model({ input_tokens: 5, output_tokens: 1 })],
            },
        ];
        const result = bars(daily, 3, today, {});
        assert.deepEqual(
            result.map((bar) => bar.day),
            ['2026-12-08', '2026-12-09', '2026-12-10'],
        );
        assert.deepEqual(
            result.map((bar) => bar.input),
            [0, 5, 0],
        );
        assert.equal(localDay(new Date(2026, 0, 5)), '2026-01-05');
    });

    it('crosses a month and a year', () => {
        const result = bars([], 3, new Date(2027, 0, 1), {});
        assert.deepEqual(
            result.map((bar) => bar.day),
            ['2026-12-30', '2026-12-31', '2027-01-01'],
        );
    });
});

describe('limits', () => {
    const today = { answers: 1, notReported: 0, input: 600, output: 500, cost: 2, partial: false };
    it('is off at 0 and warns at the limit', () => {
        assert.equal(budgetState(today, { tokens: 0, cost: 0 }), undefined);
        assert.equal(budgetState(today, { tokens: 1_000, cost: 0 })?.over, true);
        assert.equal(budgetState(today, { tokens: 2_000, cost: 0 })?.over, false);
        assert.equal(budgetState(today, { tokens: 0, cost: 1 })?.kind, 'cost');
    });
    it('does not guess a cost it cannot know', () => {
        assert.equal(budgetState({ ...today, cost: undefined }, { tokens: 0, cost: 1 }), undefined);
    });
});

describe('the view', () => {
    const report: UsageReport = {
        schema: 1,
        enabled: true,
        days: 7,
        totals: { answers: 2, failed: 0, reported: 1, input_tokens: 1_000_000, output_tokens: 100_000 },
        models: [model({}), model({ provider: 'codex', model: 'cli', reported: 0, input_tokens: 0, output_tokens: 0, cli: true })],
        daily: [
            { day: '2026-12-10', answers: 2, failed: 0, reported: 1, input_tokens: 1_000_000, output_tokens: 100_000, models: [model({})] },
        ],
        recent: [
            { at: '2026-12-10T10:00:00Z', ok: true, provider: 'codex', model: 'cli', ms: 5 },
            { at: '2026-12-10T09:00:00Z', ok: true, provider: 'claude', model: 'sonnet', input_tokens: 1_000_000, output_tokens: 100_000 },
        ],
        since: {
            at: '2026-12-10T08:00:00Z',
            totals: { answers: 1, failed: 0, reported: 1, input_tokens: 10, output_tokens: 1 },
            models: [model({ input_tokens: 10, output_tokens: 1 })],
        },
    };
    const options = { period: 7, prices, budget: { tokens: 0, cost: 0 }, currency: 'USD', now: new Date(2026, 11, 10, 12) };

    it('prices only what has a price', () => {
        const view = viewOf(report, options);
        assert.equal(view.status, 'ready');
        assert.equal(view.today?.cost, 4.5);
        assert.equal(view.bars.length, 7);
        assert.equal(view.recent[0]?.cost, undefined, 'an answer without counts has no cost');
        assert.equal(view.recent[1]?.cost, 4.5);
        assert.equal(view.models[1]?.notReported, true);
        assert.equal(view.priced, true);
    });

    it('says metrics are off', () => {
        assert.equal(viewOf({ ...report, enabled: false }, options).status, 'off');
    });

    it('reads only a report it understands', () => {
        assert.equal(isUsageReport(report), true);
        assert.equal(isUsageReport({ ...report, schema: 2 }), false);
        assert.equal(isUsageReport(undefined), false);
        assert.equal(isUsageReport({ hello: 1 }), false);
    });
});

describe('what brok says at the end of an answer', () => {
    it('carries counts only when the provider reported them', () => {
        const done = parseEvent('{"type":"done","provider":"p","model":"m","sources":[],"usage":{"input_tokens":1200,"output_tokens":80}}');
        assert.deepEqual(tokenUsage(done?.usage), { input: 1200, output: 80 });
        assert.equal(tokenUsage(undefined), undefined);
        assert.equal(tokenUsage({}), undefined);
        assert.equal(tokenUsage({ input_tokens: -1, output_tokens: 'x' }), undefined);
        assert.deepEqual(tokenUsage({ output_tokens: 5 }), { input: 0, output: 5 });
    });
});

describe('the manifest', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../package.json'), 'utf8'));
    const nls = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../package.nls.json'), 'utf8'));
    it('has no limit on and no price by default, and every string is defined', () => {
        const properties = manifest.contributes.configuration.properties;
        assert.equal(properties['brokspace.usage.dailyTokenLimit'].default, 0);
        assert.equal(properties['brokspace.usage.dailyCostLimit'].default, 0);
        assert.deepEqual(properties['brokspace.usage.prices'].default, {});
        for (const key of ['view.usage', 'cmd.openUsage', 'cmd.usageSettings', 'config.usagePrices', 'config.usageTokenLimit']) {
            assert.ok(nls[key], key);
        }
    });
    it('puts the Usage view before Quick Skills, in both containers', () => {
        for (const [container, suffix] of [
            ['brokspace', ''],
            ['brokspace-fallback', '.fallback'],
        ] as const) {
            const ids: string[] = manifest.contributes.views[container].map((view: { id: string }) => view.id);
            assert.ok(ids.indexOf(`brokspace.usage${suffix}`) > ids.indexOf(`brokspace.agents${suffix}`));
            assert.ok(ids.indexOf(`brokspace.usage${suffix}`) < ids.indexOf(`brokspace.skills${suffix}`));
        }
    });
});
