// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    approvalsNeeded,
    buildConsentScreen,
    buildQuarantineScreen,
    type ConsentScreen,
    type ConsentStep,
    errorAdvice,
    estimateLines,
    packagePageUrl,
    QUARANTINE_DOCS_URL,
    quarantineNotice,
    runApprovals,
    safeText,
    type Translate,
} from '../../src/core/install-consent';
import { type ConsentEvent, parseEventLine } from '../../src/core/install-protocol';
import type { InstallSource } from '../../src/core/install-source';
import { golden } from './consent-fixtures';

/** A formatter with the same placeholders as `vscode.l10n.t`. */
const t: Translate = (message, ...args) => message.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)]));

function event(name: string, over: Record<string, unknown> = {}): ConsentEvent {
    const parsed = parseEventLine(JSON.stringify({ ...golden(name), ...over }));
    assert.ok(parsed.kind === 'event' && parsed.event.event === 'consent', `${name} parses`);
    return parsed.event;
}

const demo: InstallSource = { kind: 'hub', namespace: 'acme', name: 'demo-shard', version: '1.0.0' };
const FOLDER = '/home/me/work/app';

function ask(consent: ConsentEvent, request: InstallSource = demo): Extract<ConsentScreen, { kind: 'ask' }> {
    const screen = buildConsentScreen(consent, request, FOLDER, t);
    assert.equal(screen.kind, 'ask', screen.kind === 'blocked' ? screen.reason : '');
    return screen as Extract<ConsentScreen, { kind: 'ask' }>;
}

describe('what the screen shows', () => {
    it('names the package, folder, publisher, verdict, evidence, permissions and sandbox, in few lines', () => {
        const screen = ask(event('consent-allow'));
        assert.equal(screen.title, 'Install acme/demo-shard 1.0.0');
        const text = screen.text;
        assert.match(text, /^Workspace folder: \/home\/me\/work\/app\n/);
        assert.match(
            text,
            /Publisher: acme \(not verified by the Hub, not trusted by you, not official, the first from this publisher here\)/,
        );
        assert.match(
            text,
            /Verdict: allow \(community, hub-policy 1\.0\.0\)\. Meets the published rules of the Hub; not a claim that it is safe\./,
        );
        assert.match(text, /Evidence: checker passed, signature not verified, provenance not verified/);
        assert.match(
            text,
            /It asks for:\n- read files: src\/\n- subscribes to: file:changed\n- publishes to: demo:found\n- runs a process: yes\n/,
        );
        assert.match(text, /Not asked for: write files, network access, run programs, env variables, agent skills/);
        assert.match(text, /Sandbox: <detail>/);
        assert.match(text, /Not pinned: installs what the Hub lists now \(<version-digest>\)\./);
        assert.match(text, /Text from the publisher, not checked: Checks things/);
        assert.match(text, /Nothing installs until you choose\. Full details: Brokspace output\./);
        assert.ok(estimateLines(text) <= 24, `${estimateLines(text)} lines`);
    });

    it('keeps everything brok sent for the output: digests, every permission, the publisher text', () => {
        const full = ask(event('consent-allow')).full;
        assert.match(full, /From the Shard Hub: acme\/demo-shard 1\.0\.0/);
        assert.match(full, /read files: src\//);
        assert.match(full, /network access: no/);
        assert.match(full, /Sandbox: <detail>/);
        assert.match(full, /Digest of the version: <version-digest>/);
        assert.match(full, /Digest of the files: <tree-hash>/);
        assert.match(
            full,
            /From the publisher \(plain text, not checked\):\n {2}Checks things\n {2}https:\/\/github\.com\/acme\/demo-shard/,
        );
    });

    it('says the Hub address and where it came from only when it is not the default', () => {
        assert.match(ask(event('consent-allow')).text, /Hub address: <hub-origin>\/api\/v1 \(not the default; from a command option\)/);
        const env = event('consent-allow', { hub: { url: 'https://hub.example/api/v1', urlSource: 'env' } });
        assert.match(ask(env).text, /Hub address: https:\/\/hub\.example\/api\/v1 \(not the default; from the BROK_HUB_URL variable\)/);
        const plain = event('consent-allow', { hub: { url: 'https://hub.brokspace.org/api/v1', urlSource: 'default' } });
        assert.doesNotMatch(ask(plain).text, /Hub address/);
        assert.doesNotMatch(ask(plain).full, /Hub address/);
    });

    it('shows a pinned install as pinned, with a short digest and what the pin does not prove', () => {
        const hex = '0123456789abcdef'.repeat(4);
        const consent = event('consent-allow', {
            pinned: true,
            digests: { version: `sha256:${hex}`, artifact: `sha256:${hex}`, tree: 'tree-v1:sha256:x' },
        });
        const screen = ask(consent, { ...demo, digest: `sha256:${hex}` });
        assert.match(
            screen.text,
            /Pinned to sha256:0123456789ab…89abcdef: the Hub still lists what the page showed\. That does not prove the package or the Hub is honest\./,
        );
        assert.match(screen.full, new RegExp(`Digest of the version: sha256:${hex}`));
    });

    it('lists the Pocket Contexts a shard brings, and drops malformed ones', () => {
        const pocket = {
            name: 'backend',
            description: 'Conventions of the backend',
            topics: ['api'],
            appliesTo: { languages: ['Rust'], files: [], paths: [] },
            items: 4,
            tokens: 320,
            budgetTokens: 1200,
            sourceDigest: 'tree-v1:sha256:x',
        };
        const consent = event('consent-allow', { pockets: [pocket, { nope: 1 }, { name: 'everywhere' }] });
        assert.deepEqual(
            consent.pockets.map((p) => p.name),
            ['backend', 'everywhere'],
        );
        const screen = ask(consent);
        assert.match(screen.text, /Pocket contexts \(this workspace only, read into Context Packs, no process\):/);
        assert.match(screen.text, /- backend: 4 items, ~320 tokens, budget 1200; applies to Rust - Conventions of the backend/);
        assert.match(screen.full, /- everywhere: 0 items, ~0 tokens, budget 0; applies to every workspace/);
        // An older brok sends no pockets: nothing about them is shown.
        assert.deepEqual(event('consent-allow').pockets, []);
        assert.doesNotMatch(ask(event('consent-allow')).full, /Pocket contexts/);
    });

    it('shows verified, trusted and official publishers', () => {
        const consent = event('consent-allow', {
            publisher: { namespace: 'brokspace', verified: true, trusted: true, official: true, firstInWorkspace: false },
        });
        assert.match(ask(consent).text, /Publisher: brokspace \(verified by the Hub, trusted by you, official\)/);
        assert.match(
            ask(consent).full,
            /"Verified" and "official" are what the Hub says about a publisher, not a claim that the package is safe/,
        );
    });

    it('calls a warn "not verified", never safe, and an allow no more than "meets the rules"', () => {
        const warn = ask(event('consent-warn'));
        assert.match(
            warn.text,
            /Verdict: WARN, not verified by the policy of the Hub\. Installing it needs your separate approval\.\n- No analysis\./,
        );
        assert.match(warn.full, /Reasons, in the words of the Hub:\n {2}- No analysis\. \(no_analysis\)/);
        assert.match(warn.full, /The Hub said warn; this computer worked out allow/);
        for (const text of [warn.text, warn.full, ask(event('consent-allow')).text, ask(event('consent-allow')).full]) {
            // "safe" appears only inside a denial.
            const rows = text.match(/.*\bsafe\b.*/gi) ?? [];
            assert.ok(
                rows.every((row) => /\bnot (that|a claim that) the package is safe\b|\bnot a claim that it is safe\b/.test(row)),
                rows.join('|'),
            );
        }
    });

    it('marks permissions an update widened, and lists what was added on the screen that asks for it', () => {
        const screen = ask(event('consent-update'), { ...demo, version: '1.1.0' });
        assert.match(screen.text, /- read files: src\/, secrets\/ {2}<- MORE than before/);
        assert.match(screen.text, /network access: yes {2}<- MORE than before/);
        assert.match(screen.text, /Not asked for: run programs, env variables, agent skills/);
        assert.match(screen.text, /It asks for more than the version you approved: the next screen lists it\./);
        assert.match(screen.text, /Replaces the installed version 1\.0\.0\./);
        assert.match(
            screen.full,
            /More than the version you approved:\n {2}\+ read files: \+ secrets\/\n {2}\+ write files: \+ out\/\n {2}\+ network access: \+ yes/,
        );
    });

    it('says on macOS and Windows that permissions are not enforced', () => {
        for (const system of ['macos', 'windows']) {
            const consent = event('consent-allow', { sandbox: { status: 'unsupported', system, detail: 'no sandbox here' } });
            assert.match(
                ask(consent).text,
                /Sandbox: no sandbox here\nOn this system the permissions are shown for your consent and are not enforced\./,
            );
            assert.match(ask(consent).full, /Sandbox: no sandbox here\nOn this system/);
        }
        const linux = event('consent-allow', { sandbox: { status: 'enforced', system: 'linux', detail: null } });
        assert.match(ask(linux).text, /Sandbox: enforced/);
        assert.doesNotMatch(ask(linux).text, /not enforced/);
    });

    it('shows a folder shard without a publisher or a verdict, and where it comes from', () => {
        const screen = ask(event('consent-path', { source: { kind: 'path', path: '/home/me/shard' } }), { kind: 'path', path: './shard' });
        assert.equal(screen.title, 'Install local-demo 0.1.0');
        assert.match(screen.text, /From a folder: \/home\/me\/shard/);
        assert.match(screen.text, /Publisher: not known\./);
        assert.match(screen.text, /Verdict: none\. A git repository or a folder is not checked by the Hub\./);
        assert.doesNotMatch(screen.text, /Pinned/);
        const git = ask(event('consent-path', { source: { kind: 'git', url: 'https://github.com/a/b' } }), {
            kind: 'git',
            url: 'https://github.com/a/b',
        });
        assert.match(git.text, /From a git repository: https:\/\/github\.com\/a\/b/);
    });

    it('caps long lists and long texts, and refuses what a dialog cannot show whole', () => {
        const items = Array.from({ length: 40 }, (_, i) => `path/${i}`);
        const reasons = Array.from({ length: 30 }, (_, i) => ({ code: `r${i}`, message: 'm'.repeat(1000) }));
        const consent = event('consent-warn', {
            permissions: [{ kind: 'read files', items }],
            verdict: {
                decision: 'warn',
                hubDecision: 'warn',
                localDecision: 'warn',
                tier: 'community',
                ruleset: 'hub-policy 1.0.0',
                reasons,
            },
        });
        const screen = ask(consent);
        assert.match(screen.text, /path\/11, and 28 more/);
        assert.doesNotMatch(screen.text, /path\/12/);
        assert.match(screen.text, / {2}\.\.\. and 27 more/);
        assert.ok(screen.text.split('\n').every((row) => [...row].length < 420));
        assert.ok(estimateLines(screen.text) <= 28);

        // Every kind asks for something: more than a dialog shows, so there is no install button, not a cut list.
        const many = event('consent-allow', {
            permissions: Array.from({ length: 24 }, (_, i) => ({ kind: `kind ${i}`, items: ['x'.repeat(100), 'y'.repeat(100)] })),
        });
        const refused = buildConsentScreen(many, demo, FOLDER, t);
        assert.equal(refused.kind, 'blocked');
        assert.equal(refused.kind === 'blocked' ? refused.reason : '', 'too_long');
    });

    it('estimates the lines of a dialog', () => {
        assert.equal(estimateLines('a'), 1);
        assert.equal(estimateLines(`${'a'.repeat(57)}\n\nb`), 4);
    });
});

const RLO = String.fromCodePoint(0x202e);
const LRI = String.fromCodePoint(0x2066);
const ZW = String.fromCodePoint(0x200b);

describe('text that came from outside', () => {
    it('removes control and bidirectional characters, and one-lines it', () => {
        assert.equal(safeText(`a${RLO}b${LRI}c${ZW}d\u0000e\u001b[31mf\u007f`), 'a\uFFFDb\uFFFDc\uFFFDd\uFFFDe\uFFFD[31mf\uFFFD');
        assert.equal(safeText(`line one\nline two\r\n\tthree${String.fromCodePoint(0x2028)}four`), 'line one line two three four');
        assert.equal(safeText('x\uD800y'), 'x�y');
        assert.equal(safeText('  padded  '), 'padded');
    });

    it('cuts at a number of characters, not code units', () => {
        assert.equal(safeText('😀'.repeat(10), 5), '😀😀😀😀…');
        assert.equal(safeText('abc', 5), 'abc');
    });

    it('is applied to every field of the screen', () => {
        const evil = `x${RLO}y${LRI}\u0007\nz`;
        const consent = event('consent-warn', {
            shard: { name: 'demo-shard', version: '1.0.0', description: evil, repository: evil },
            publisher: { namespace: evil, verified: false, trusted: false, official: false, firstInWorkspace: true },
            verdict: {
                decision: 'warn',
                hubDecision: 'warn',
                localDecision: null,
                tier: evil,
                ruleset: evil,
                reasons: [{ code: evil, message: evil }],
            },
            evidence: [{ kind: evil, status: evil, detail: evil }],
            permissions: [{ kind: evil, items: [evil] }],
            widened: [evil],
            sandbox: { status: evil, system: 'linux', detail: evil },
            digests: { version: evil, artifact: evil, tree: evil },
            hub: { url: evil, urlSource: evil },
        });
        const screen = ask(consent);
        // Only the line breaks of the screen's own layout are left: no control, format or bidirectional character.
        const unsafe = /[\p{Cc}\p{Cf}]/u;
        for (const step of screen.steps) {
            assert.doesNotMatch(step.detail.replaceAll('\n', ''), unsafe);
            assert.doesNotMatch(step.message + step.button, unsafe);
        }
        assert.doesNotMatch(screen.text.replaceAll('\n', ''), unsafe);
    });

    it('labels the publisher text and never reads it as anything but text', () => {
        const consent = event('consent-allow', {
            shard: { name: 'demo-shard', version: '1.0.0', description: '[Install](command:brokspace.setup) <b>now</b>', repository: null },
        });
        const text = ask(consent).text;
        assert.match(text, /Text from the publisher, not checked: \[Install\]\(command:brokspace\.setup\) <b>now<\/b>/);
    });
});

describe('what the screen refuses to ask', () => {
    const blocked = (consent: ConsentEvent, request: InstallSource = demo) => {
        const screen = buildConsentScreen(consent, request, FOLDER, t);
        assert.equal(screen.kind, 'blocked');
        return screen.kind === 'blocked' ? screen.reason : undefined;
    };

    it('deny has no install control', () => {
        const consent = event('consent-warn', {
            verdict: { decision: 'deny', hubDecision: 'deny', localDecision: null, tier: null, ruleset: null, reasons: [] },
            needs: [],
        });
        assert.equal(blocked(consent), 'deny');
    });

    it('an unknown verdict, an unknown need, no verdict for a Hub package', () => {
        assert.equal(
            blocked(
                event('consent-allow', {
                    verdict: { decision: 'maybe', hubDecision: 'allow', localDecision: null, tier: null, ruleset: null, reasons: [] },
                }),
            ),
            'unknown_verdict',
        );
        assert.equal(blocked(event('consent-allow', { needs: ['allow_build'] })), 'unknown_need');
        assert.equal(blocked(event('consent-allow', { verdict: null })), 'no_verdict');
    });

    it('a Hub address a repository chose', () => {
        assert.equal(blocked(event('consent-allow', { hub: { url: 'https://x/api/v1', urlSource: 'config' } })), 'hub_not_default');
    });

    it('an answer about another package, another version, another kind of source', () => {
        assert.equal(
            blocked(event('consent-allow', { source: { kind: 'hub', package: 'evil/demo-shard', version: '1.0.0' } })),
            'identity',
        );
        assert.equal(
            blocked(event('consent-allow', { source: { kind: 'hub', package: 'acme/demo-shard', version: '1.0.1' } })),
            'identity',
        );
        assert.equal(blocked(event('consent-allow', { source: { kind: 'git', url: 'https://g/x' } })), 'source');
        assert.equal(blocked(event('consent-path'), { kind: 'git', url: 'https://g/x' }), 'source');
    });

    it('a pinned request that brok did not pin', () => {
        assert.equal(blocked(event('consent-allow', { pinned: false }), { ...demo, digest: `sha256:${'a'.repeat(64)}` }), 'not_pinned');
    });

    it('does not take the identity from the link text', () => {
        // The request says one thing, brok another: the screen never shows the request's words.
        const screen = buildConsentScreen(
            event('consent-allow'),
            { kind: 'hub', namespace: 'official', name: 'demo-shard', version: '1.0.0' },
            FOLDER,
            t,
        );
        assert.equal(screen.kind, 'blocked');
        assert.doesNotMatch(screen.text, /official/);
    });
});

describe('the approvals', () => {
    it('are none for an allow, and one each for a warn and a widening, in order', () => {
        assert.deepEqual(approvalsNeeded(event('consent-allow')), []);
        assert.deepEqual(approvalsNeeded(event('consent-warn')), ['allow_unverified']);
        assert.deepEqual(approvalsNeeded(event('consent-update')), ['allow_unverified', 'accept_permission_changes']);
        assert.deepEqual(approvalsNeeded(event('consent-allow', { widened: ['read files: + x'], needs: ['accept_permission_changes'] })), [
            'accept_permission_changes',
        ]);
        assert.equal(approvalsNeeded(event('consent-allow', { needs: ['other'] })), 'unknown');
    });

    it('come from the screen too: a warn or a widening brok did not list is still asked', () => {
        assert.deepEqual(approvalsNeeded(event('consent-warn', { needs: [] })), ['allow_unverified']);
        assert.deepEqual(approvalsNeeded(event('consent-allow', { widened: ['write files: + x'], needs: [] })), [
            'accept_permission_changes',
        ]);
    });

    const steps = (consent: ConsentEvent, request: InstallSource = demo) => ask(consent, request).steps;

    it('an allow has one plain Install step', () => {
        const [only, ...rest] = steps(event('consent-allow'));
        assert.equal(rest.length, 0);
        assert.deepEqual([only.grants, only.button], ['install', 'Install']);
    });

    it('a warn has "Install unverified", and no step is worded as a plain Install', () => {
        const [only, ...rest] = steps(event('consent-warn'));
        assert.equal(rest.length, 0);
        assert.deepEqual([only.grants, only.button], ['allow_unverified', 'Install unverified']);
    });

    it('widened permissions are a separate step with their own text', () => {
        const [first, second, ...rest] = steps(event('consent-update'), { ...demo, version: '1.1.0' });
        assert.equal(rest.length, 0);
        assert.deepEqual([first.grants, first.button], ['allow_unverified', 'Accept unverified and continue']);
        assert.deepEqual([second.grants, second.button], ['accept_permission_changes', 'Accept more permissions and install']);
        assert.match(
            second.detail,
            /acme\/demo-shard 1\.1\.0 asks for more than the version you approved:\n {2}\+ read files: \+ secrets\//,
        );
        assert.notEqual(first.button, second.button);
        assert.match(first.detail, /It asks for:/);
        assert.doesNotMatch(second.detail, /It asks for:/);
    });

    it('a widening alone asks for it on the first screen', () => {
        const [only, ...rest] = steps(event('consent-allow', { widened: ['network access: + yes'], needs: ['accept_permission_changes'] }));
        assert.equal(rest.length, 0);
        assert.deepEqual([only.grants, only.button], ['accept_permission_changes', 'Accept more permissions and install']);
        assert.match(only.detail, /It asks for:/);
        assert.match(only.detail, /More than the version you approved:\n {2}\+ network access: \+ yes/);
    });

    it('send approve only after every step said yes, and each flag only for its own step', async () => {
        const all = steps(event('consent-update'), { ...demo, version: '1.1.0' });
        const asked: string[] = [];
        const grant = (answers: boolean[]) => async (step: ConsentStep) => {
            asked.push(step.grants);
            return answers[asked.length - 1] ?? false;
        };
        assert.deepEqual(await runApprovals(all, grant([true, true])), {
            approve: true,
            allowUnverified: true,
            acceptPermissionChanges: true,
        });
        assert.deepEqual(asked, ['allow_unverified', 'accept_permission_changes']);

        asked.length = 0;
        assert.equal(await runApprovals(all, grant([true, false])), undefined);
        assert.deepEqual(asked, ['allow_unverified', 'accept_permission_changes']);

        asked.length = 0;
        assert.equal(await runApprovals(all, grant([false, true])), undefined);
        assert.deepEqual(asked, ['allow_unverified'], 'the second question is not asked after a no');
    });

    it('grants only what was asked', async () => {
        const warnOnly = steps(event('consent-warn'));
        assert.deepEqual(await runApprovals(warnOnly, async () => true), {
            approve: true,
            allowUnverified: true,
            acceptPermissionChanges: false,
        });
        const plain = steps(event('consent-allow'));
        assert.deepEqual(await runApprovals(plain, async () => true), {
            approve: true,
            allowUnverified: false,
            acceptPermissionChanges: false,
        });
        assert.equal(await runApprovals([], async () => true), undefined);
    });
});

describe('after the run', () => {
    it('a replacement is for a terminal, a refused package points to its page', () => {
        assert.equal(errorAdvice('already_installed'), 'terminal');
        assert.equal(errorAdvice('other_source'), 'terminal');
        assert.equal(errorAdvice('deny'), 'package-page');
        assert.equal(errorAdvice('moderated'), 'package-page');
        assert.equal(errorAdvice('digest_mismatch'), 'none');
        assert.equal(packagePageUrl('acme/license-check'), 'https://hub.brokspace.org/packages/acme/license-check');
        assert.equal(packagePageUrl('acme/../../x'), undefined);
        assert.equal(packagePageUrl('Acme/x'), undefined);
    });
});

describe('a quarantined version', () => {
    const refusal = (what = 'this version', ref = 'acme/demo-shard@1.0.0') =>
        `${ref} is refused: ${what} is quarantined on the Hub. Its moderators are reviewing it and have not found it safe. Nothing was installed. ` +
        `If you have read the reasons on the package page and accept the risk, install it in a terminal with --allow-quarantined (brok asks you to confirm). See ${QUARANTINE_DOCS_URL}`;

    it('is told apart from the other refusals by the sentence brok uses', () => {
        const notice = quarantineNotice('moderated', refusal(), demo);
        assert.deepEqual(notice, {
            pkg: 'acme/demo-shard',
            version: '1.0.0',
            scope: 'version',
            command: 'brok shard install acme/demo-shard@1.0.0 --allow-quarantined',
        });
        assert.equal(quarantineNotice('moderated', refusal('the package'), demo)?.scope, 'package');
        for (const word of ['blocked', 'suspended', 'delisted']) {
            assert.equal(
                quarantineNotice('moderated', `acme/demo-shard@1.0.0 is refused: this version is ${word} on the Hub`, demo),
                undefined,
                word,
            );
        }
        assert.equal(quarantineNotice('deny', refusal(), demo), undefined, 'another code');
        assert.equal(quarantineNotice('failed', refusal(), demo), undefined);
    });

    it('takes the version brok resolved when the request had none', () => {
        const unpinned: InstallSource = { kind: 'hub', namespace: 'acme', name: 'demo-shard' };
        assert.equal(quarantineNotice('moderated', refusal('this version', 'acme/demo-shard@2.1.0-rc.1'), unpinned)?.version, '2.1.0-rc.1');
    });

    it('never builds a command from another package or version, or from text that is not a coordinate', () => {
        assert.equal(quarantineNotice('moderated', refusal('this version', 'acme/other@1.0.0'), demo), undefined);
        assert.equal(quarantineNotice('moderated', refusal('this version', 'evil/demo-shard@1.0.0'), demo), undefined);
        assert.equal(quarantineNotice('moderated', refusal('this version', 'acme/demo-shard@1.0.1'), demo), undefined);
        assert.equal(
            quarantineNotice('moderated', refusal('this version', 'acme/demo-shard@latest'), { ...demo, version: undefined }),
            undefined,
        );
        assert.equal(quarantineNotice('moderated', refusal('this version', 'Acme/Demo-Shard@1.0.0'), demo), undefined);
        assert.equal(
            quarantineNotice('moderated', refusal('this version', 'acme/demo-shard@1.0.0;rm'), { ...demo, version: undefined }),
            undefined,
        );
        assert.equal(quarantineNotice('moderated', `note: ${refusal()}`, demo), undefined, 'the sentence must start the message');
        assert.equal(quarantineNotice('moderated', refusal(), { kind: 'git', url: 'https://example.com/x.git' }), undefined);
        assert.equal(quarantineNotice('moderated', refusal(), { kind: 'path', path: './x' }), undefined);
    });

    it('says why, that the editor cannot do it, and shows the exact terminal command', () => {
        const notice = quarantineNotice('moderated', refusal(), demo);
        assert.ok(notice);
        const screen = buildQuarantineScreen(notice, t);
        assert.match(screen.title, /acme\/demo-shard 1\.0\.0 is under moderator review/);
        assert.match(screen.detail, /quarantined this version/);
        assert.match(screen.detail, /Nothing was installed/);
        assert.match(screen.detail, /never installs a quarantined version/);
        assert.match(screen.detail, /in a terminal/);
        assert.ok(screen.detail.endsWith('brok shard install acme/demo-shard@1.0.0 --allow-quarantined'));
        assert.equal(screen.command, 'brok shard install acme/demo-shard@1.0.0 --allow-quarantined');
        assert.equal(screen.copy, 'Copy command');
        assert.match(QUARANTINE_DOCS_URL, /^https:\/\/github\.com\/brokspace\/brok\/blob\/main\/docs\/shards\.md#quarantined-packages$/);
        const wholePackage = quarantineNotice('moderated', refusal('the package'), demo);
        assert.ok(wholePackage);
        const text = buildQuarantineScreen(wholePackage, t);
        assert.match(text.title, /^acme\/demo-shard is under moderator review/);
        assert.match(text.detail, /quarantined this package/);
    });
});
