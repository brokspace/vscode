// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * The consent model (ADR 0041, section 6): what the screen says, which approvals it needs, and the `decision` that
 * only those approvals can produce. No `vscode` import and no UI: `src/install-consent.ts` shows the steps.
 *
 * Everything shown comes from brok's `consent` event, never from the link; every text of it is rendered safely
 * (control and bidirectional characters, length), and publisher text is labelled as the publisher's.
 */

import { isPackagePart, isSemver } from './install-link';
import type { ConsentEvent, Decision } from './install-protocol';
import type { InstallSource } from './install-source';

/** The extension's `vscode.l10n.t`, or any formatter with `{0}` placeholders. */
export type Translate = (message: string, ...args: (string | number)[]) => string;

/** The extra approvals brok may ask for, in the order the screen asks them. */
export type Need = 'allow_unverified' | 'accept_permission_changes';
const NEEDS: Need[] = ['allow_unverified', 'accept_permission_changes'];

/** One confirmation the person gives with a click of its own. */
export interface ConsentStep {
    /** What this click grants. `install` is a plain approval with nothing else to grant. */
    grants: 'install' | Need;
    /** The question. */
    message: string;
    /** The text under it. */
    detail: string;
    /** The one button that says yes. Cancel is never this one, and is the default. */
    button: string;
}

export type BlockedReason =
    | 'deny'
    | 'unknown_verdict'
    | 'no_verdict'
    | 'identity'
    | 'not_pinned'
    | 'hub_not_default'
    | 'unknown_need'
    | 'source'
    | 'too_long';

export type ConsentScreen =
    | {
          kind: 'ask';
          title: string;
          steps: ConsentStep[];
          /** The compact text of the first dialog: all a person needs to decide, short enough for a dialog of VS Code 1.94. */
          text: string;
          /** Everything brok sent, in the same words, for the Brokspace output. */
          full: string;
      }
    /** No install control: brok is told no, and the person is told why. */
    | { kind: 'blocked'; reason: BlockedReason; title: string; text: string };

const MAX_TEXT = 300;
const MAX_ITEMS = 12;
const MAX_REASONS = 10;
const MAX_PERMISSIONS = 24;
/** What a dialog of VS Code 1.94 shows in a window of 900 pixels, at about 56 characters a line. */
const MAX_DIALOG_LINES = 30;
const DIALOG_COLUMNS = 56;

/** How many lines a dialog would use for `text`. */
export function estimateLines(text: string): number {
    return text.split('\n').reduce((sum, row) => sum + Math.max(1, Math.ceil([...row].length / DIALOG_COLUMNS)), 0);
}

/** Whitespace of any kind in a line of text becomes one space. */
const WHITESPACE = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;
/** Control characters, bidirectional overrides and isolates, zero width and other invisible format characters, lone surrogates. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}]/gu;

/** Text from outside, safe to put in a dialog: one line, no control or bidirectional characters, cut at `max` characters. */
export function safeText(value: string, max = MAX_TEXT): string {
    const cleaned = value.replace(WHITESPACE, ' ').replace(UNSAFE, '�').trim();
    const characters = [...cleaned];
    return characters.length > max ? `${characters.slice(0, max - 1).join('')}…` : cleaned;
}

/** What `consent` must say about the request, or why it does not match: brok's answer is the identity, not the link. */
function checkIdentity(consent: ConsentEvent, request: InstallSource): BlockedReason | undefined {
    if (request.kind === 'hub') {
        if (consent.source.kind !== 'hub') {
            return 'source';
        }
        if (
            consent.source.package !== `${request.namespace}/${request.name}` ||
            (request.version !== undefined && consent.source.version !== request.version)
        ) {
            return 'identity';
        }
        if (request.digest !== undefined && !consent.pinned) {
            return 'not_pinned';
        }
        return undefined;
    }
    return consent.source.kind === request.kind ? undefined : 'source';
}

/** The approvals this install needs: what brok lists, and what the screen itself can see (a `warn`, widened permissions). */
export function approvalsNeeded(consent: ConsentEvent): Need[] | 'unknown' {
    const wanted = new Set<Need>();
    for (const need of consent.needs) {
        if (!(NEEDS as string[]).includes(need)) {
            return 'unknown';
        }
        wanted.add(need as Need);
    }
    if (consent.verdict?.decision === 'warn') {
        wanted.add('allow_unverified');
    }
    if (consent.widened.length > 0) {
        wanted.add('accept_permission_changes');
    }
    return NEEDS.filter((need) => wanted.has(need));
}

const label = (map: Record<string, string>, key: string): string => map[key] ?? safeText(key, 40);

/**
 * The screen for one `consent` event of one request. `folder` is where the install goes (the working directory of
 * brok), `request` what was asked for. Pure: the result is the same for the same input.
 */
/** The Pocket Contexts an install brings, one line each with what it applies to: workspace only, read into packs. */
function pocketLines(consent: ConsentEvent, t: Translate): string[] {
    if (!consent.pockets.length) {
        return [];
    }
    const lines = [t('Pocket contexts (this workspace only, read into Context Packs, no process):')];
    for (const pocket of consent.pockets.slice(0, MAX_ITEMS)) {
        const at = pocket.appliesTo;
        const applies = [...at.languages, ...at.files, ...at.paths].slice(0, MAX_ITEMS).map((item) => safeText(item, 60));
        lines.push(
            `- ${safeText(pocket.name, 60)}: ${t('{0} items, ~{1} tokens, budget {2}', pocket.items, pocket.tokens, pocket.budgetTokens)}; ${
                applies.length ? t('applies to {0}', applies.join(', ')) : t('applies to every workspace')
            }${pocket.description ? ` - ${safeText(pocket.description, 120)}` : ''}`,
        );
    }
    if (consent.pockets.length > MAX_ITEMS) {
        lines.push(t('  ... and {0} more', consent.pockets.length - MAX_ITEMS));
    }
    return lines;
}

export function buildConsentScreen(consent: ConsentEvent, request: InstallSource, folder: string, t: Translate): ConsentScreen {
    const hub = consent.source.kind === 'hub';
    const identity = hub ? safeText(consent.source.kind === 'hub' ? consent.source.package : '') : safeText(consent.shard.name);
    const version = safeText(consent.shard.version, 80);
    const title = t('Install {0} {1}', identity, version);

    const blocked = (reason: BlockedReason, text: string): ConsentScreen => ({ kind: 'blocked', reason, title, text });
    const mismatch = checkIdentity(consent, request);
    if (mismatch === 'identity' || mismatch === 'source') {
        return blocked(
            mismatch,
            t('brok answered about {0} {1}, which is not what was asked for. Nothing was installed.', identity, version),
        );
    }
    if (mismatch === 'not_pinned') {
        return blocked(mismatch, t('The link names a digest, and brok did not pin it. Nothing was installed.'));
    }
    if (consent.hub?.urlSource === 'config') {
        return blocked(
            'hub_not_default',
            t(
                'This Hub address comes from brok.yml in the repository, so a link cannot install from it. Use the install command in a terminal. Nothing was installed.',
            ),
        );
    }
    if (hub && consent.verdict === null) {
        return blocked('no_verdict', t('brok sent no verdict for a Hub package, so there is nothing to approve. Nothing was installed.'));
    }
    if (consent.verdict && consent.verdict.decision !== 'allow' && consent.verdict.decision !== 'warn') {
        return consent.verdict.decision === 'deny'
            ? blocked(
                  'deny',
                  t('The verdict is deny: this package cannot be installed, and there is no way around it here. Nothing was installed.'),
              )
            : blocked('unknown_verdict', t('brok sent a verdict this extension does not know. Nothing was installed.'));
    }
    const needs = approvalsNeeded(consent);
    if (needs === 'unknown') {
        return blocked(
            'unknown_need',
            t('brok asks for an approval this extension does not know: update the extension. Nothing was installed.'),
        );
    }

    const lines: string[] = [];
    const add = (...more: string[]): number => lines.push(...more);

    add(t('Into the workspace folder: {0}', safeText(folder, 400)));
    if (consent.source.kind === 'hub') {
        add(t('From the Shard Hub: {0} {1}', identity, version));
    } else if (consent.source.kind === 'git') {
        add(t('From a git repository: {0}', safeText(consent.source.url, 400)));
    } else {
        add(t('From a folder: {0}', safeText(consent.source.path, 400)));
    }
    if (consent.hub && consent.hub.urlSource !== 'default') {
        const from = label({ flag: t('a command option'), env: t('the BROK_HUB_URL environment variable') }, consent.hub.urlSource);
        add(t('Hub address: {0} (not the default Hub; from {1})', safeText(consent.hub.url, 400), from));
    }
    if (consent.installed) {
        add(t('This replaces the version {0} that is installed.', safeText(consent.installed.version, 80)));
    }

    add('');
    if (consent.publisher) {
        const p = consent.publisher;
        const states = [
            p.verified ? t('verified by the Hub') : t('not verified by the Hub'),
            p.trusted ? t('trusted by you') : t('not trusted by you'),
            p.official ? t('official') : t('not official'),
            ...(p.firstInWorkspace ? [t('the first package from this publisher in this workspace')] : []),
        ];
        add(t('Publisher: {0} ({1})', safeText(p.namespace, 80), states.join(', ')));
        add(t('"Verified" and "official" are what the Hub says about a publisher, not a claim that the package is safe.'));
    } else {
        add(t('Publisher: not known. It does not come from the Hub, so no Hub checked it.'));
    }

    add('');
    const verdict = consent.verdict;
    if (verdict) {
        add(
            verdict.decision === 'warn'
                ? t('Verdict: WARN. The policy of the Hub does not verify this package. Installing it needs your separate approval.')
                : t('Verdict: allow. The evidence meets the published rules of the Hub.'),
        );
        const policy = [
            verdict.tier ? t('tier {0}', safeText(verdict.tier, 40)) : '',
            verdict.ruleset ? safeText(verdict.ruleset, 80) : '',
        ].filter(Boolean);
        if (policy.length) {
            add(t('Policy: {0}', policy.join(', ')));
        }
        if (verdict.localDecision && verdict.hubDecision && verdict.localDecision !== verdict.hubDecision) {
            add(
                t(
                    'The Hub said {0}; this computer worked out {1}. The stricter one counts.',
                    safeText(verdict.hubDecision, 20),
                    safeText(verdict.localDecision, 20),
                ),
            );
        }
        if (verdict.reasons.length) {
            add(t('Reasons, in the words of the Hub:'));
            for (const reason of verdict.reasons.slice(0, MAX_REASONS)) {
                add(`  - ${safeText(reason.message)} (${safeText(reason.code, 60)})`);
            }
            if (verdict.reasons.length > MAX_REASONS) {
                add(t('  ... and {0} more', verdict.reasons.length - MAX_REASONS));
            }
        }
    } else {
        add(t('Verdict: none. A git repository or a folder is not checked by the Hub.'));
    }
    if (consent.evidence.length) {
        const kinds = { checker: t('checker'), signature: t('signature'), provenance: t('provenance') };
        const states = {
            passed: t('passed'),
            failed: t('failed'),
            verified: t('verified'),
            not_verified: t('not verified'),
            missing: t('missing'),
        };
        add(t('Evidence: {0}', consent.evidence.map((item) => `${label(kinds, item.kind)} ${label(states, item.status)}`).join('; ')));
    }
    add(t('A verdict says which published rules the evidence meets, not that the package is safe.'));

    add('');
    const widenedKinds = new Set(consent.widened.map((item) => item.split(':')[0].trim()));
    add(t('Permissions it asks for:'));
    for (const permission of consent.permissions.slice(0, MAX_PERMISSIONS)) {
        const items = permission.items.length
            ? permission.items
                  .slice(0, MAX_ITEMS)
                  .map((item) => safeText(item, 120))
                  .join(', ') + (permission.items.length > MAX_ITEMS ? `, ${t('and {0} more', permission.items.length - MAX_ITEMS)}` : '')
            : t('none');
        const more = widenedKinds.has(permission.kind) ? `  <- ${t('MORE than before')}` : '';
        add(`  ${safeText(permission.kind, 60)}: ${items}${more}`);
    }
    if (consent.permissions.length > MAX_PERMISSIONS) {
        add(t('  ... and {0} more', consent.permissions.length - MAX_PERMISSIONS));
    }
    const widened = consent.widened.slice(0, MAX_ITEMS).map((item) => `  + ${safeText(item, 160)}`);
    if (widened.length) {
        add(t('More than the version you approved:'), ...widened);
    }
    const sandbox = consent.sandbox;
    const status = label(
        {
            enforced: t('enforced'),
            partially_enforced: t('partly enforced'),
            not_enforced: t('not enforced'),
            unsupported: t('not supported'),
        },
        sandbox.status,
    );
    add(...pocketLines(consent, t));
    // brok's own words say the status too ("not enforced (off: ...)"): they are shown as they are.
    add(t('Sandbox: {0}', sandbox.detail ? safeText(sandbox.detail, 200) : status));
    if (sandbox.system === 'macos' || sandbox.system === 'windows') {
        add(t('On this system the permissions are shown for your consent and are not enforced.'));
    }

    if (consent.digests) {
        add('');
        add(t('Digest of the version: {0}', safeText(consent.digests.version, 100)));
        add(t('Digest of the files: {0}', safeText(consent.digests.tree, 100)));
    }
    if (hub) {
        add(
            consent.pinned
                ? t(
                      'Pinned: the link named this digest and the Hub still lists it. That shows the version is the one the page showed, not that the package or the Hub is honest.',
                  )
                : t('Not pinned: this installs the version the Hub lists now.'),
        );
    }

    const shard = consent.shard;
    if (shard.description || shard.repository) {
        add('');
        add(t('From the publisher (plain text, not checked):'));
        if (shard.description) {
            add(`  ${safeText(shard.description)}`);
        }
        if (shard.repository) {
            add(`  ${safeText(shard.repository, 200)}`);
        }
    }
    add('');
    add(t('Nothing is installed until you choose below. Cancel and Escape install nothing.'));

    const full = lines.join('\n');

    // The dialog. VS Code 1.94 grows it past the window without a scrollbar, so it must stay short: the permissions are
    // all there (never cut), what is trivial is folded into one line, and the rest of the detail is in the output.
    const brief: string[] = [];
    const put = (...more: string[]): number => brief.push(...more);
    put(t('Workspace folder: {0}', safeText(folder, 400)));
    if (consent.source.kind === 'git') {
        put(t('From a git repository: {0}', safeText(consent.source.url, 400)));
    } else if (consent.source.kind === 'path') {
        put(t('From a folder: {0}', safeText(consent.source.path, 400)));
    }
    if (consent.hub && consent.hub.urlSource !== 'default') {
        const from = label({ flag: t('a command option'), env: t('the BROK_HUB_URL variable') }, consent.hub.urlSource);
        put(t('Hub address: {0} (not the default; from {1})', safeText(consent.hub.url, 400), from));
    }
    if (consent.installed) {
        put(t('Replaces the installed version {0}.', safeText(consent.installed.version, 80)));
    }
    if (consent.publisher) {
        const p = consent.publisher;
        put(
            t(
                'Publisher: {0} ({1})',
                safeText(p.namespace, 80),
                [
                    p.verified ? t('verified by the Hub') : t('not verified by the Hub'),
                    p.trusted ? t('trusted by you') : t('not trusted by you'),
                    p.official ? t('official') : t('not official'),
                    ...(p.firstInWorkspace ? [t('the first from this publisher here')] : []),
                ].join(', '),
            ),
        );
    } else {
        put(t('Publisher: not known. It does not come from the Hub, so no Hub checked it.'));
    }
    if (consent.verdict) {
        const v = consent.verdict;
        const policy = [v.tier ? safeText(v.tier, 40) : '', v.ruleset ? safeText(v.ruleset, 80) : ''].filter(Boolean).join(', ');
        put(
            v.decision === 'warn'
                ? t('Verdict: WARN, not verified by the policy of the Hub. Installing it needs your separate approval.')
                : t('Verdict: allow ({0}). Meets the published rules of the Hub; not a claim that it is safe.', policy),
        );
        for (const reason of v.reasons.slice(0, 3)) {
            put(`- ${safeText(reason.message, 100)}`);
        }
        if (v.reasons.length > 3) {
            put(t('  ... and {0} more', v.reasons.length - 3));
        }
    } else {
        put(t('Verdict: none. A git repository or a folder is not checked by the Hub.'));
    }
    if (consent.evidence.length) {
        const kinds = { checker: t('checker'), signature: t('signature'), provenance: t('provenance') };
        const states = {
            passed: t('passed'),
            failed: t('failed'),
            verified: t('verified'),
            not_verified: t('not verified'),
            missing: t('missing'),
        };
        put(t('Evidence: {0}', consent.evidence.map((item) => `${label(kinds, item.kind)} ${label(states, item.status)}`).join(', ')));
    }
    const trivial = (items: string[]): boolean => items.every((item) => item === 'no' || item === 'none');
    const asked = consent.permissions.filter((permission) => !trivial(permission.items));
    const not = consent.permissions.filter((permission) => trivial(permission.items));
    put(asked.length ? t('It asks for:') : t('It asks for no permissions.'));
    for (const permission of asked) {
        const items = permission.items
            .slice(0, MAX_ITEMS)
            .map((item) => safeText(item, 120))
            .join(', ');
        const rest = permission.items.length > MAX_ITEMS ? `, ${t('and {0} more', permission.items.length - MAX_ITEMS)}` : '';
        const more = widenedKinds.has(permission.kind) && needs[0] !== 'accept_permission_changes' ? `  <- ${t('MORE than before')}` : '';
        put(`- ${safeText(permission.kind, 60)}: ${items}${rest}${more}`);
    }
    if (asked.length && not.length) {
        put(t('Not asked for: {0}', not.map((permission) => safeText(permission.kind, 60)).join(', ')));
    }
    if (consent.widened.length > 0) {
        // Listed here when this is the screen that asks for it, and on its own screen when another approval comes first.
        put(
            ...(needs[0] === 'accept_permission_changes'
                ? [t('More than the version you approved:'), ...widened]
                : [t('It asks for more than the version you approved: the next screen lists it.')]),
        );
    }
    put(...pocketLines(consent, t));
    put(t('Sandbox: {0}', sandbox.detail ? safeText(sandbox.detail, 200) : status));
    if (sandbox.system === 'macos' || sandbox.system === 'windows') {
        put(t('On this system the permissions are shown for your consent and are not enforced.'));
    }
    if (hub) {
        const digest = consent.digests?.version ?? '';
        const hex = digest.replace(/^sha256:/, '');
        const short = hex.length > 24 ? `sha256:${hex.slice(0, 12)}…${hex.slice(-8)}` : safeText(digest, 100);
        put(
            consent.pinned
                ? t('Pinned to {0}: the Hub still lists what the page showed. That does not prove the package or the Hub is honest.', short)
                : t('Not pinned: installs what the Hub lists now ({0}).', short),
        );
    }
    if (shard.description) {
        put(t('Text from the publisher, not checked: {0}', safeText(shard.description, 200)));
    }
    put(t('Nothing installs until you choose. Full details: Brokspace output.'));
    const text = brief.join('\n');
    if (estimateLines(text) > MAX_DIALOG_LINES) {
        return blocked(
            'too_long',
            t('This package asks for more than a dialog can show safely, so nothing was installed. Read it with brok in a terminal.'),
        );
    }
    const steps: ConsentStep[] = [];
    const sequence: ('install' | Need)[] = needs.length ? needs : ['install'];
    sequence.forEach((grants, index) => {
        const last = index === sequence.length - 1;
        if (grants === 'install') {
            steps.push({ grants, message: title, detail: text, button: t('Install') });
        } else if (grants === 'allow_unverified') {
            steps.push({
                grants,
                message: title,
                detail: text,
                button: last ? t('Install unverified') : t('Accept unverified and continue'),
            });
        } else {
            const first = index === 0;
            steps.push({
                grants,
                message: first ? title : t('{0} asks for more permissions', identity),
                detail: first
                    ? text
                    : [
                          t('{0} {1} asks for more than the version you approved:', identity, version),
                          ...(widened.length ? widened : [`  + ${t('more permissions')}`]),
                          '',
                          t('Nothing is installed until you choose below. Cancel and Escape install nothing.'),
                      ].join('\n'),
                button: last ? t('Accept more permissions and install') : t('Accept more permissions and continue'),
            });
        }
    });
    return { kind: 'ask', title, steps, text, full };
}

/**
 * Asks the steps one after the other, each with its own click. Returns the `decision` to send: `approve: true` only
 * when every step said yes, and each flag only for the step that granted it. `undefined` for any no.
 */
export async function runApprovals(
    steps: ConsentStep[],
    ask: (step: ConsentStep, index: number, total: number) => Promise<boolean>,
): Promise<Decision | undefined> {
    const granted = new Set<string>();
    for (const [index, step] of steps.entries()) {
        if (!(await ask(step, index, steps.length))) {
            return undefined;
        }
        granted.add(step.grants);
    }
    if (steps.length === 0) {
        return undefined;
    }
    return {
        approve: true,
        allowUnverified: granted.has('allow_unverified'),
        acceptPermissionChanges: granted.has('accept_permission_changes'),
    };
}

/** What to say for the terminal event of a run, apart from the success: the code decides the extra words. */
export type ErrorAdvice = 'terminal' | 'package-page' | 'none';

/** `already_installed` and `other_source`: only a terminal replaces what is installed. `deny` and `moderated`: the page says why. */
export function errorAdvice(code: string): ErrorAdvice {
    if (code === 'already_installed' || code === 'other_source') {
        return 'terminal';
    }
    if (code === 'deny' || code === 'moderated') {
        return 'package-page';
    }
    return 'none';
}

/** The package page on the default Hub, for a `namespace/name` that is a valid coordinate; `undefined` otherwise. */
export function packagePageUrl(pkg: string): string | undefined {
    return /^[a-z0-9]+(-[a-z0-9]+)*\/[a-z0-9]+(-[a-z0-9]+)*$/.test(pkg) ? `https://hub.brokspace.org/packages/${pkg}` : undefined;
}

/** Where brok explains quarantine and its one opt-in (docs/shards.md of brokspace/brok, ADR 0042). */
export const QUARANTINE_DOCS_URL = 'https://github.com/brokspace/brok/blob/main/docs/shards.md#quarantined-packages';

/** A version the Hub's moderators are reviewing, which brok refuses in this flow and the editor cannot open. */
export interface QuarantineNotice {
    /** `namespace/name`. */
    pkg: string;
    version: string;
    /** What is under review: the whole package or this version. */
    scope: 'package' | 'version';
    /** The command for a terminal, built from the validated parts only. */
    command: string;
}

const REFUSED_QUARANTINED = /^([^\s/@]+)\/([^\s/@]+)@(\S+) is refused: (the package|this version) is quarantined on the Hub\./;

/**
 * Whether a `moderated` error is a quarantine, and of what. brok has one code for every moderation state (quarantined,
 * blocked, suspended, delisted) and says which in the message of the refusal (`gate` in brok-shard: `<ns>/<name>@<version> is
 * refused: this version is quarantined on the Hub.`). Only that exact sentence counts, and only for the package that was asked
 * for (a version too, when one was asked for), so the command shown is never built from text brok was not asked about.
 * A moderation word this does not recognise stays a plain refusal.
 */
export function quarantineNotice(code: string, message: string, source: InstallSource): QuarantineNotice | undefined {
    if (code !== 'moderated' || source.kind !== 'hub') {
        return undefined;
    }
    const match = REFUSED_QUARANTINED.exec(message);
    if (!match) {
        return undefined;
    }
    const [, namespace, name, version, what] = match;
    if (!isPackagePart(namespace) || !isPackagePart(name) || !isSemver(version)) {
        return undefined;
    }
    if (namespace !== source.namespace || name !== source.name || (source.version !== undefined && version !== source.version)) {
        return undefined;
    }
    const pkg = `${namespace}/${name}`;
    return {
        pkg,
        version,
        scope: what === 'the package' ? 'package' : 'version',
        command: `brok shard install ${pkg}@${version} --allow-quarantined`,
    };
}

/** The words of the quarantine notice: no acknowledgement happens here, only an explanation and the command to copy. */
export interface QuarantineScreen {
    title: string;
    detail: string;
    command: string;
    copy: string;
    docs: string;
}

export function buildQuarantineScreen(notice: QuarantineNotice, t: Translate): QuarantineScreen {
    const identity = `${notice.pkg} ${notice.version}`;
    return {
        title:
            notice.scope === 'package'
                ? t('{0} is under moderator review, so the editor cannot install it', notice.pkg)
                : t('{0} is under moderator review, so the editor cannot install it', identity),
        detail: [
            notice.scope === 'package'
                ? t('The Hub quarantined this package while its moderators review it. They have not found it safe. Nothing was installed.')
                : t('The Hub quarantined this version while its moderators review it. They have not found it safe. Nothing was installed.'),
            '',
            t(
                'Brokspace never installs a quarantined version, and you cannot accept the risk here. That choice is made in a terminal, where brok asks you to type the package name.',
            ),
            '',
            t('If you have read the reasons on the package page and accept the risk, run this command in a terminal:'),
            '',
            `    ${notice.command}`,
        ].join('\n'),
        command: notice.command,
        copy: t('Copy command'),
        docs: t('Open the Docs'),
    };
}
