// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * The strict parser for the Hub's install link (ADR 0041 of brokspace/brok, section 3). A pure function from text to a
 * typed request or an error: no I/O, no `vscode` import. A link is data that opens a consent screen and nothing else,
 * so everything unusual is refused, never repaired or ignored.
 *
 * The typed request feeds an argv array (see `install-protocol.ts`); nothing downstream joins strings into a command.
 */

/** The longest link accepted, in bytes. A valid link is far shorter. */
export const MAX_LINK_BYTES = 512;
const MAX_VERSION_LENGTH = 64;

export type InstallLinkType = 'shard' | 'skill' | 'agent' | 'context' | 'integration';

/** What a valid link asks for: one published version, pinned by the Hub's version digest. */
export interface InstallRequest {
    namespace: string;
    name: string;
    /** Exact SemVer, never `latest` or a range. */
    version: string;
    /** `sha256:` and 64 lower case hex digits. */
    digest: string;
    /** A hint for wording only: nothing may be trusted from it. */
    type?: InstallLinkType;
}

/** `malformed`: not a link this contract allows. `unsupported_version`: a valid `v` other than 1 ("needs a newer Brokspace"). */
export type InstallLinkErrorCode = 'malformed' | 'unsupported_version';

export interface InstallLinkError {
    code: InstallLinkErrorCode;
    /** A fixed word for tests and logs. It never contains any part of the link. */
    reason: string;
}

export type InstallLinkResult = { ok: true; request: InstallRequest } | { ok: false; error: InstallLinkError };

const KEYS = ['v', 'package', 'version', 'digest', 'type'] as const;
const REQUIRED = ['package', 'version', 'digest'] as const;
const TYPES: readonly string[] = ['shard', 'skill', 'agent', 'context', 'integration'];
/** The schemes of the editors that route by extension id. The Hub adds one only after it was checked in that editor. */
// `windsurf` is Devin Desktop (formerly Windsurf), which kept the scheme of the Windsurf app.
const EDITOR_SCHEMES = ['vscode', 'vscode-insiders', 'vscodium', 'cursor', 'windsurf'];
export const EXTENSION_ID = 'brokspace.brokspace';

const PART = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NUMERIC = '(?:0|[1-9][0-9]*)';
const IDENTIFIER = `(?:${NUMERIC}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const SEMVER = new RegExp(`^${NUMERIC}\\.${NUMERIC}\\.${NUMERIC}(?:-${IDENTIFIER}(?:\\.${IDENTIFIER})*)?$`);
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const VERSION_NUMBER = /^[1-9][0-9]*$/;

const fail = (code: InstallLinkErrorCode, reason: string): InstallLinkResult => ({ ok: false, error: { code, reason } });
const malformed = (reason: string): InstallLinkResult => fail('malformed', reason);

/** The one percent-decoding: `undefined` for an invalid escape or a byte outside printable ASCII. */
function decodeOnce(value: string): string | undefined {
    let out = '';
    for (let i = 0; i < value.length; i++) {
        let code = value.charCodeAt(i);
        if (value[i] === '%') {
            const hex = value.slice(i + 1, i + 3);
            if (!/^[0-9A-Fa-f]{2}$/.test(hex)) {
                return undefined;
            }
            code = Number.parseInt(hex, 16);
            i += 2;
        }
        if (code < 0x20 || code > 0x7e) {
            return undefined;
        }
        out += String.fromCharCode(code);
    }
    return out;
}

/**
 * The query of a link that has not been decoded yet, or of one a runtime already decoded once (`vscode.Uri` does:
 * its `query` holds `%2F` as `/` and `%252F` as `%2F`). Both end in the same checks: a decoded value that still holds
 * a `%` can only have been double encoded, and the grammars below accept no `%`.
 */
function parseQuery(query: string, decode: (value: string) => string | undefined): InstallLinkResult {
    const pairs = new Map<string, string[]>();
    for (const pair of query === '' ? [] : query.split('&')) {
        const parts = pair.split('=');
        if (parts.length !== 2 || parts[0] === '' || parts[1] === '') {
            return malformed('pair');
        }
        const key = decode(parts[0]);
        const value = decode(parts[1]);
        if (key === undefined || value === undefined) {
            return malformed('encoding');
        }
        pairs.set(key, [...(pairs.get(key) ?? []), value]);
    }
    // `v` first: a link of a future version is not misread as garbage because of its other keys.
    const versions = pairs.get('v') ?? [];
    if (versions.length !== 1) {
        return malformed(versions.length ? 'duplicate_key' : 'missing_key');
    }
    if (!VERSION_NUMBER.test(versions[0])) {
        return malformed('value');
    }
    if (versions[0] !== '1') {
        return fail('unsupported_version', 'version');
    }
    for (const [key, values] of pairs) {
        if (!(KEYS as readonly string[]).includes(key)) {
            return malformed('unknown_key');
        }
        if (values.length > 1) {
            return malformed('duplicate_key');
        }
    }
    for (const key of REQUIRED) {
        if (!pairs.has(key)) {
            return malformed('missing_key');
        }
    }
    const value = (key: string): string => pairs.get(key)?.[0] ?? '';
    const [namespace, name, ...extra] = value('package').split('/');
    if (extra.length > 0 || !isPackagePart(namespace) || !isPackagePart(name)) {
        return malformed('package');
    }
    const version = value('version');
    if (!isSemver(version)) {
        return malformed('version');
    }
    if (!DIGEST.test(value('digest'))) {
        return malformed('digest');
    }
    const type = pairs.get('type')?.[0];
    if (type !== undefined && !TYPES.includes(type)) {
        return malformed('type');
    }
    return { ok: true, request: { namespace, name, version, digest: value('digest'), ...(type ? { type: type as InstallLinkType } : {}) } };
}

/** One half of `namespace/name`: 2 to 39 characters, lower case words joined by single dashes (brok-shard's `Coordinate`). */
export function isPackagePart(part: string | undefined): part is string {
    return part !== undefined && part.length >= 2 && part.length <= 39 && PART.test(part);
}

/** Exact SemVer 2.0.0 without build metadata, at most 64 characters. */
export function isSemver(version: string): boolean {
    return version.length <= MAX_VERSION_LENGTH && SEMVER.test(version);
}

/**
 * Parses a link given as text: `vscode://brokspace.brokspace/install?...` (and the schemes of the other editors) or the
 * canonical `brokspace://install?...`. Never throws.
 */
export function parseInstallLink(text: string): InstallLinkResult {
    if (typeof text !== 'string' || text.length > MAX_LINK_BYTES) {
        return malformed('length');
    }
    // Printable ASCII only, so a character is a byte and no whitespace or control character gets in.
    if (!/^[\x21-\x7e]*$/.test(text)) {
        return malformed('characters');
    }
    if (text.includes('#')) {
        return malformed('fragment');
    }
    const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?]*)([^?]*)(?:\?(.*))?$/.exec(text);
    if (!match) {
        return malformed('structure');
    }
    const [, scheme, authority, path, query = ''] = match;
    if (authority.includes('@')) {
        return malformed('userinfo');
    }
    if (authority.includes(':')) {
        return malformed('port');
    }
    const lower = scheme.toLowerCase();
    const host = authority.toLowerCase();
    const canonical = lower === 'brokspace' && host === 'install' && (path === '' || path === '/');
    const editor = EDITOR_SCHEMES.includes(lower) && host === EXTENSION_ID && path === '/install';
    if (!canonical && !editor) {
        return malformed('target');
    }
    return parseQuery(query, decodeOnce);
}

/**
 * Parses a link that an editor already took apart. VS Code decodes a link once before the extension sees it, so the
 * query is taken as that one decoding; a value that still holds `%` was double encoded and is refused. The editor
 * routed on the authority and the scheme, and both are checked again.
 */
export function parseInstallUri(uri: { authority: string; path: string; query: string; fragment: string }): InstallLinkResult {
    if (uri.fragment !== '') {
        return malformed('fragment');
    }
    if (uri.authority.toLowerCase() !== EXTENSION_ID || uri.path !== '/install') {
        return malformed('target');
    }
    if (uri.query.length > MAX_LINK_BYTES || !/^[\x21-\x7e]*$/.test(uri.query)) {
        return malformed('characters');
    }
    return parseQuery(uri.query, (value) => value);
}

/**
 * The canonical text of a request: keys in the order `v`, `package`, `version`, `digest`, `type`, every byte except
 * `A-Z a-z 0-9 - . _ ~ :` percent encoded in upper case. Parsing it and building it again gives the same text.
 */
export function buildInstallLink(request: InstallRequest, form: 'editor' | 'canonical' = 'editor', scheme = 'vscode'): string {
    const encode = (value: string): string =>
        [...Buffer.from(value, 'utf8')]
            .map((byte) => {
                const char = String.fromCharCode(byte);
                return /[A-Za-z0-9\-._~:]/.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
            })
            .join('');
    const query = [
        ['v', '1'],
        ['package', `${request.namespace}/${request.name}`],
        ['version', request.version],
        ['digest', request.digest],
        ...(request.type ? [['type', request.type]] : []),
    ]
        .map(([key, value]) => `${key}=${encode(value)}`)
        .join('&');
    return form === 'canonical' ? `brokspace://install?${query}` : `${scheme}://${EXTENSION_ID}/install?${query}`;
}
