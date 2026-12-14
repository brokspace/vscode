// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * What an install asks for and whether this window may start it: the typed source (from a link, or typed in the
 * "Install from the Hub..." command), the pre-flight decisions with no side effects, and the one-at-a-time gate.
 * No `vscode` import: the editor side only looks things up and shows the outcome (`src/install.ts`).
 */

import { type InstallLinkType, type InstallRequest, isPackagePart, isSemver } from './install-link';

/** The first brok release with `brok shard install --consent-stdio` (ADR 0041). */
export const CONSENT_STDIO_BROK_VERSION = '0.29.0';

/** Where a shard comes from. Typed, so the argv is built from parts and never from joined text. */
export type InstallSource =
    | { kind: 'hub'; namespace: string; name: string; version?: string; digest?: string; type?: InstallLinkType }
    | { kind: 'git'; url: string }
    | { kind: 'path'; path: string };

export const sourceOfRequest = (request: InstallRequest): InstallSource => ({ kind: 'hub', ...request });

export type InputResult = { ok: true; source: InstallSource } | { ok: false; reason: 'empty' | 'option' | 'package' | 'version' };

/**
 * What a person types for "Install from the Hub...", or hands `brokspace.installShard`: `namespace/name[@X.Y.Z]`, a
 * git URL or a folder. A name that looks like `namespace/name` is a Hub package, as in brok (a folder is written as a
 * path: `./folder`, an absolute path or `~/folder`). Nothing that could be read as an option gets through.
 */
export function parseInstallInput(input: string): InputResult {
    const text = input.trim();
    if (!text) {
        return { ok: false, reason: 'empty' };
    }
    if (text.startsWith('-')) {
        return { ok: false, reason: 'option' };
    }
    if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text) || /^[\w.-]+@[\w.-]+:/.test(text)) {
        return { ok: true, source: { kind: 'git', url: text } };
    }
    if (/^[a-z0-9-]+\/[a-z0-9-]+(@.*)?$/.test(text)) {
        const [coordinate, version, ...extra] = text.split('@');
        const [namespace, name] = coordinate.split('/');
        if (!isPackagePart(namespace) || !isPackagePart(name)) {
            return { ok: false, reason: 'package' };
        }
        if (extra.length > 0 || (version !== undefined && !isSemver(version))) {
            return { ok: false, reason: 'version' };
        }
        return { ok: true, source: { kind: 'hub', namespace, name, ...(version ? { version } : {}) } };
    }
    return { ok: true, source: { kind: 'path', path: text } };
}

/** The name of the thing to show before brok answers: `namespace/name`, `namespace/name 1.2.0`, a URL or a folder. */
export function describeSource(source: InstallSource): string {
    switch (source.kind) {
        case 'hub':
            return `${source.namespace}/${source.name}${source.version ? ` ${source.version}` : ''}`;
        case 'git':
            return source.url;
        case 'path':
            return source.path;
    }
}

/**
 * Whether this brok has `brok shard install --consent-stdio`: its own `--help` is the proof (a development build of
 * staging has the flag before the release that ships it), and the version only decides when the help could not be read.
 * An older brok answers a flag it does not know with exit code 2, so a client must never try it and fall back to `--yes`.
 */
export function supportsConsentStdio(
    version: string | undefined,
    help: string | undefined,
    atLeast: (v: string | undefined, min: string) => boolean,
): boolean {
    if (help !== undefined && help.trim() !== '') {
        return help.includes('--consent-stdio');
    }
    return version !== undefined && atLeast(version, CONSENT_STDIO_BROK_VERSION);
}

/** What the editor knows before it starts anything. */
export interface Preflight {
    /** The workspace is trusted (not Restricted Mode). */
    trusted: boolean;
    /** The folders open in this window that are on disk. */
    folders: number;
    /** `BrokspaceState['kind']`. */
    brok: string;
    consentStdio: boolean;
    /** `integration` links are not installed from links yet. */
    type?: InstallLinkType;
}

export type Refusal =
    | 'untrusted'
    | 'no_folder'
    | 'no_brok'
    | 'outdated'
    | 'no_consent_stdio'
    | 'not_initialized'
    | 'brok_error'
    | 'integration';

/** The first reason the install must not start, or `undefined`. The order is the order a person can fix them in. */
export function preflight(input: Preflight): Refusal | undefined {
    if (input.type === 'integration') {
        return 'integration';
    }
    if (!input.trusted) {
        return 'untrusted';
    }
    if (input.folders === 0) {
        return 'no_folder';
    }
    if (input.brok === 'no-brok') {
        return 'no_brok';
    }
    if (input.brok === 'outdated') {
        return 'outdated';
    }
    if (input.brok === 'error' || input.brok === 'loading') {
        return 'brok_error';
    }
    if (!input.consentStdio) {
        return 'no_consent_stdio';
    }
    if (input.brok === 'not-initialized') {
        return 'not_initialized';
    }
    return undefined;
}

/**
 * One request at a time, so a page that fires links in a loop cannot stack dialogs. Nothing is remembered: the
 * gate is open again as soon as the request ended, however it ended.
 */
export class InstallGate {
    private open = true;

    /** The way to leave, or `undefined` when a request is already pending (that link is dropped). */
    enter(): (() => void) | undefined {
        if (!this.open) {
            return undefined;
        }
        this.open = false;
        let left = false;
        return () => {
            if (!left) {
                left = true;
                this.open = true;
            }
        };
    }

    get busy(): boolean {
        return !this.open;
    }
}
