// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECK_INTERVAL_MS, checkDue, EXTENSION_RELEASES_API, latestExtensionRelease, newerRelease } from '../../src/core/updates';

const answer =
    (body: unknown, status = 200) =>
    async () =>
        new Response(JSON.stringify(body), { status });

test('a check is made once a day, and again when the clock went back', () => {
    assert.equal(checkDue(undefined, 1000), true);
    assert.equal(checkDue(1000, 1000 + CHECK_INTERVAL_MS - 1), false);
    assert.equal(checkDue(1000, 1000 + CHECK_INTERVAL_MS), true);
    assert.equal(checkDue(5000, 1000), true);
});

test('only a newer release is offered', async () => {
    const release = await latestExtensionRelease(
        answer({ tag_name: 'v0.9.0', html_url: 'https://github.com/brokspace/vscode/releases/tag/v0.9.0' }),
    );
    assert.deepEqual(release, { version: '0.9.0', url: 'https://github.com/brokspace/vscode/releases/tag/v0.9.0' });
    assert.equal(newerRelease('0.8.0', release), release);
    assert.equal(newerRelease('0.9.0', release), undefined);
    assert.equal(newerRelease('1.0.0', release), undefined);
    assert.equal(newerRelease('dev', release), undefined);
});

test('it asks one address, sends nothing about the user, and refuses an answer that is not a release of this repository', async () => {
    let asked: { url: string; headers?: Record<string, string> } | undefined;
    await latestExtensionRelease(async (url, init) => {
        asked = { url, headers: init?.headers };
        return new Response(JSON.stringify({ tag_name: 'v0.8.0', html_url: 'https://github.com/brokspace/vscode/releases/tag/v0.8.0' }));
    });
    assert.equal(asked?.url, EXTENSION_RELEASES_API);
    assert.deepEqual(Object.keys(asked?.headers ?? {}).sort(), ['Accept', 'User-Agent']);

    await assert.rejects(latestExtensionRelease(answer({ tag_name: 'v0.9.0', html_url: 'https://evil.example/x' })));
    await assert.rejects(
        latestExtensionRelease(answer({ tag_name: 'latest', html_url: 'https://github.com/brokspace/vscode/releases/x' })),
    );
    await assert.rejects(latestExtensionRelease(answer({}, 403)));
});
