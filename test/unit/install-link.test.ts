// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { buildInstallLink, type InstallRequest, MAX_LINK_BYTES, parseInstallLink, parseInstallUri } from '../../src/core/install-link';

interface Vector {
    name: string;
    link: string;
    result: 'valid' | 'malformed' | 'unsupported_version';
    request?: InstallRequest;
}

// The vectors of ADR 0041 (and more), in one JSON file the Hub's builder and a Desktop parser can reuse.
const vectors: Vector[] = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../test/fixture/install-links.json'), 'utf8')).vectors;
const H = '0123456789abcdef'.repeat(4);

describe('install link vectors', () => {
    it('has the vectors of the ADR table in both forms', () => {
        assert.ok(vectors.length >= 90);
        for (const form of ['editor', 'canonical']) {
            for (const name of [
                'valid with type',
                'version latest',
                'build metadata',
                'double encoded slash',
                'upper case digest',
                'digest twice',
                'hub key',
                'yes key',
                'missing digest',
                'future version',
                'v with leading zero',
                'fragment',
                'longer than 512 bytes',
            ]) {
                assert.ok(
                    vectors.some((vector) => vector.name === `${form}: ${name}`),
                    `${form}: ${name}`,
                );
            }
        }
    });

    for (const vector of vectors) {
        it(vector.name, () => {
            const result = parseInstallLink(vector.link);
            if (vector.result === 'valid') {
                assert.deepEqual(result, { ok: true, request: vector.request });
            } else {
                assert.equal(result.ok, false);
                assert.equal(result.ok ? '' : result.error.code, vector.result);
            }
        });
    }

    it('names the reason with a fixed word, never a part of the link', () => {
        const reasons = new Set<string>();
        for (const vector of vectors) {
            const result = parseInstallLink(vector.link);
            if (!result.ok) {
                reasons.add(result.error.reason);
            }
        }
        assert.deepEqual(
            [...reasons].sort(),
            [
                'characters',
                'digest',
                'duplicate_key',
                'encoding',
                'fragment',
                'length',
                'missing_key',
                'package',
                'pair',
                'port',
                'structure',
                'target',
                'type',
                'unknown_key',
                'userinfo',
                'value',
                'version',
            ].sort(),
        );
    });
});

describe('build and parse', () => {
    const request: InstallRequest = {
        namespace: 'acme',
        name: 'license-check',
        version: '1.2.0-rc.1',
        digest: `sha256:${H}`,
        type: 'shard',
    };

    it('builds the canonical text: key order, upper case escapes, a plain colon', () => {
        assert.equal(
            buildInstallLink(request),
            `vscode://brokspace.brokspace/install?v=1&package=acme%2Flicense-check&version=1.2.0-rc.1&digest=sha256:${H}&type=shard`,
        );
        assert.equal(
            buildInstallLink(request, 'canonical'),
            `brokspace://install?v=1&package=acme%2Flicense-check&version=1.2.0-rc.1&digest=sha256:${H}&type=shard`,
        );
    });

    it('parse then build gives the canonical text, also for %3A', () => {
        const { type: _type, ...untyped } = request;
        for (const form of ['editor', 'canonical'] as const) {
            const canonical = buildInstallLink(untyped, form);
            const result = parseInstallLink(canonical.replace('sha256:', 'sha256%3A'));
            assert.ok(result.ok);
            assert.equal(buildInstallLink(result.request, form), canonical);
        }
    });

    it('fits in the limit with the longest valid request', () => {
        const longest: InstallRequest = {
            namespace: 'a'.repeat(39),
            name: 'b'.repeat(39),
            version: `1.2.3-${'x'.repeat(58)}`,
            digest: `sha256:${H}`,
            type: 'integration',
        };
        const text = buildInstallLink(longest);
        assert.ok(text.length < MAX_LINK_BYTES);
        assert.ok(parseInstallLink(text).ok);
        assert.equal(parseInstallLink(buildInstallLink({ ...longest, version: `1.2.3-${'x'.repeat(59)}` })).ok, false);
    });
});

describe('a link the editor already decoded once', () => {
    const query = `v=1&package=acme/license-check&version=1.2.0&digest=sha256:${H}`;
    const uri = (over: Partial<{ authority: string; path: string; query: string; fragment: string }> = {}) => ({
        authority: 'brokspace.brokspace',
        path: '/install',
        query,
        fragment: '',
        ...over,
    });

    it('accepts what VS Code makes of a canonical link', () => {
        assert.deepEqual(parseInstallUri(uri()), {
            ok: true,
            request: { namespace: 'acme', name: 'license-check', version: '1.2.0', digest: `sha256:${H}` },
        });
    });

    it('refuses what a second decoding would have made of a double encoding', () => {
        // The text `package=acme%252Flicense-check` reaches the extension as `acme%2Flicense-check`.
        assert.equal(parseInstallUri(uri({ query: query.replace('acme/', 'acme%2F') })).ok, false);
    });

    it('refuses a smuggled pair, a plus sign, a fragment and another target', () => {
        assert.equal(parseInstallUri(uri({ query: `${query}&yes=1` })).ok, false);
        assert.equal(parseInstallUri(uri({ query: query.replace('1.2.0', '1.2.0+b') })).ok, false);
        assert.equal(parseInstallUri(uri({ query: query.replace('acme/', 'acme=') })).ok, false);
        assert.equal(parseInstallUri(uri({ fragment: 'x' })).ok, false);
        assert.equal(parseInstallUri(uri({ path: '/install/' })).ok, false);
        assert.equal(parseInstallUri(uri({ path: '/other' })).ok, false);
        assert.equal(parseInstallUri(uri({ authority: 'other.extension' })).ok, false);
        assert.equal(parseInstallUri(uri({ query: 'x'.repeat(600) })).ok, false);
    });

    it('answers a link from the future before it judges the rest', () => {
        const result = parseInstallUri(uri({ query: 'v=2&anything=1' }));
        assert.equal(result.ok ? '' : result.error.code, 'unsupported_version');
    });
});

/** A small deterministic generator, so a failure repeats. */
function random(seed: number): () => number {
    let state = seed;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 2 ** 32;
    };
}

describe('property: any input', () => {
    const next = random(41);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)];
    const alphabet = [
        '%',
        '2',
        'F',
        'f',
        '&',
        '=',
        '+',
        '#',
        '?',
        '/',
        ':',
        '@',
        ' ',
        '\n',
        String.fromCodePoint(0x202e),
        'é',
        '-',
        '.',
        'a',
        'Z',
        '0',
        '1',
        '\\',
        '\0',
        '😀',
    ];
    const valid = vectors.filter((vector) => vector.result === 'valid').map((vector) => vector.link);

    function mutate(link: string): string {
        let text = link;
        for (let round = 1 + Math.floor(next() * 4); round > 0; round--) {
            const at = Math.floor(next() * (text.length + 1));
            const kind = Math.floor(next() * 4);
            if (kind === 0) {
                text = text.slice(0, at) + pick(alphabet) + text.slice(at);
            } else if (kind === 1) {
                text = text.slice(0, at) + text.slice(at + 1);
            } else if (kind === 2) {
                text = text.slice(0, at) + pick(alphabet) + text.slice(at + 1);
            } else {
                text = text.slice(0, at) + text.slice(Math.floor(next() * text.length));
            }
        }
        return text;
    }

    const grammar = (request: InstallRequest): void => {
        for (const part of [request.namespace, request.name]) {
            assert.match(part, /^[a-z0-9]+(-[a-z0-9]+)*$/);
            assert.ok(part.length >= 2 && part.length <= 39);
            assert.ok(!part.startsWith('-') && !part.includes('/'));
        }
        assert.match(request.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/);
        assert.ok(!request.version.startsWith('-') && !request.version.includes('+') && request.version !== 'latest');
        assert.match(request.digest, /^sha256:[0-9a-f]{64}$/);
        assert.ok(request.type === undefined || ['shard', 'skill', 'agent', 'context', 'integration'].includes(request.type));
        assert.deepEqual(
            Object.keys(request).filter((key) => !['namespace', 'name', 'version', 'digest', 'type'].includes(key)),
            [],
        );
    };

    it('never throws, and what it accepts matches the grammars', () => {
        let accepted = 0;
        for (let i = 0; i < 20000; i++) {
            const text = i % 5 === 0 ? Array.from({ length: Math.floor(next() * 80) }, () => pick(alphabet)).join('') : mutate(pick(valid));
            const result = parseInstallLink(text);
            if (result.ok) {
                accepted++;
                grammar(result.request);
                assert.ok(text.length <= MAX_LINK_BYTES);
                assert.ok(!text.includes('#'));
            } else {
                assert.ok(['malformed', 'unsupported_version'].includes(result.error.code));
            }
        }
        assert.ok(accepted > 100, `only ${accepted} mutated links stayed valid`);
    });

    it('never throws on a parsed uri of any shape', () => {
        for (let i = 0; i < 5000; i++) {
            const part = () => Array.from({ length: Math.floor(next() * 20) }, () => pick(alphabet)).join('');
            const result = parseInstallUri({
                authority: next() < 0.5 ? 'brokspace.brokspace' : part(),
                path: next() < 0.5 ? '/install' : part(),
                query: mutate(pick(valid).split('?')[1] ?? ''),
                fragment: next() < 0.9 ? '' : part(),
            });
            if (result.ok) {
                grammar(result.request);
            }
        }
    });

    it('rejects non-string input without throwing', () => {
        for (const input of [undefined, null, 5, {}, []]) {
            assert.equal(parseInstallLink(input as never).ok, false);
        }
    });
});
