// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAtLeast } from '../../src/core/brok';
import {
    CONSENT_STDIO_BROK_VERSION,
    describeSource,
    InstallGate,
    type Preflight,
    parseInstallInput,
    preflight,
    sourceOfRequest,
    supportsConsentStdio,
} from '../../src/core/install-source';

const H = `sha256:${'0123456789abcdef'.repeat(4)}`;

describe('what a person types to install', () => {
    it('reads namespace/name with and without a version as a Hub package', () => {
        assert.deepEqual(parseInstallInput('acme/license-check'), {
            ok: true,
            source: { kind: 'hub', namespace: 'acme', name: 'license-check' },
        });
        assert.deepEqual(parseInstallInput('  acme/license-check@1.2.0-rc.1 '), {
            ok: true,
            source: { kind: 'hub', namespace: 'acme', name: 'license-check', version: '1.2.0-rc.1' },
        });
    });

    it('refuses a version that is not exact, and a name that is not a package', () => {
        for (const text of ['acme/x@latest', 'acme/x@^1.2.0', 'acme/x@1.2', 'acme/x@v1.2.0', 'acme/x@1.2.3+b', 'acme/x@1.2.0@2']) {
            assert.equal(parseInstallInput(text).ok, false, text);
        }
        assert.deepEqual(parseInstallInput('a/license'), { ok: false, reason: 'package' });
    });

    it('reads URLs as git sources and anything else as a folder', () => {
        assert.deepEqual(parseInstallInput('https://github.com/brokspace/brok-agent'), {
            ok: true,
            source: { kind: 'git', url: 'https://github.com/brokspace/brok-agent' },
        });
        assert.deepEqual(parseInstallInput('git@github.com:acme/x.git'), {
            ok: true,
            source: { kind: 'git', url: 'git@github.com:acme/x.git' },
        });
        assert.deepEqual(parseInstallInput('/home/me/shard'), { ok: true, source: { kind: 'path', path: '/home/me/shard' } });
        assert.deepEqual(parseInstallInput('./shard'), { ok: true, source: { kind: 'path', path: './shard' } });
    });

    it('never lets text become an option', () => {
        for (const text of ['--yes', '-f', '--hub=https://evil.example', ' --force']) {
            assert.deepEqual(parseInstallInput(text), { ok: false, reason: 'option' });
        }
        assert.deepEqual(parseInstallInput('   '), { ok: false, reason: 'empty' });
    });

    it('describes a source for the first lines of a screen', () => {
        assert.equal(describeSource(sourceOfRequest({ namespace: 'acme', name: 'x', version: '1.0.0', digest: H })), 'acme/x 1.0.0');
        assert.equal(describeSource({ kind: 'hub', namespace: 'acme', name: 'x' }), 'acme/x');
        assert.equal(describeSource({ kind: 'git', url: 'https://g/x' }), 'https://g/x');
        assert.equal(describeSource({ kind: 'path', path: '/p' }), '/p');
    });
});

describe('the --consent-stdio capability', () => {
    it('trusts the help text over the version', () => {
        assert.equal(supportsConsentStdio('0.28.1', 'Usage ... --consent-stdio  ask the caller', isAtLeast), true);
        assert.equal(supportsConsentStdio('0.30.0', 'Usage: brok shard install --yes', isAtLeast), false);
    });

    it('falls back to the version when the help could not be read', () => {
        assert.equal(CONSENT_STDIO_BROK_VERSION, '0.29.0');
        assert.equal(supportsConsentStdio('0.29.0', undefined, isAtLeast), true);
        assert.equal(supportsConsentStdio('0.28.1', undefined, isAtLeast), false);
        assert.equal(supportsConsentStdio('0.29.0', '  ', isAtLeast), true);
        assert.equal(supportsConsentStdio(undefined, undefined, isAtLeast), false);
    });
});

describe('the pre-flight', () => {
    const ok: Preflight = { trusted: true, folders: 1, brok: 'ready', consentStdio: true };

    it('lets a trusted window with a folder and a new enough brok through', () => {
        assert.equal(preflight(ok), undefined);
        assert.equal(preflight({ ...ok, folders: 3 }), undefined);
        assert.equal(preflight({ ...ok, type: 'skill' }), undefined);
    });

    it('refuses an integration, whatever else is true', () => {
        assert.equal(preflight({ ...ok, type: 'integration' }), 'integration');
    });

    it('refuses Restricted Mode before anything else', () => {
        assert.equal(preflight({ ...ok, trusted: false, folders: 0, brok: 'no-brok' }), 'untrusted');
    });

    it('names the first thing to fix, in the order it can be fixed', () => {
        assert.equal(preflight({ ...ok, folders: 0 }), 'no_folder');
        assert.equal(preflight({ ...ok, brok: 'no-brok' }), 'no_brok');
        assert.equal(preflight({ ...ok, brok: 'outdated' }), 'outdated');
        assert.equal(preflight({ ...ok, brok: 'error' }), 'brok_error');
        assert.equal(preflight({ ...ok, consentStdio: false }), 'no_consent_stdio');
        assert.equal(preflight({ ...ok, brok: 'not-initialized' }), 'not_initialized');
        assert.equal(preflight({ ...ok, brok: 'not-initialized', consentStdio: false }), 'no_consent_stdio');
    });
});

describe('one request at a time', () => {
    it('drops a request while one is pending and opens again when it ends', () => {
        const gate = new InstallGate();
        const leave = gate.enter();
        assert.ok(leave);
        assert.equal(gate.busy, true);
        assert.equal(gate.enter(), undefined);
        assert.equal(gate.enter(), undefined);
        leave();
        assert.equal(gate.busy, false);
        assert.ok(gate.enter());
    });

    it('leaving twice does not open the gate of the next request', () => {
        const gate = new InstallGate();
        const first = gate.enter();
        first?.();
        const second = gate.enter();
        assert.ok(second);
        first?.();
        assert.equal(gate.busy, true);
        second();
        assert.equal(gate.busy, false);
    });
});
