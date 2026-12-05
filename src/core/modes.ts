// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * Collaboration modes (brok's `brok mode`, brokspace/brok#408): how much the
 * agent explains, asks and does on its own. The mode in effect rides on
 * every `brok ask` and `brok skill run`; the chat can override it for one
 * conversation with `/mode`. No Node or VS Code imports: the webviews bundle
 * this file too.
 */

/** The first brok release with `brok mode` and `--mode` on `ask` and `skill run`. */
export const MODE_BROK_VERSION = '0.21.0';
/** The last release without it; development builds of the next one still print this version. */
const LAST_WITHOUT_MODE = '0.20.2';

/** The modes brok knows, as it prints them. */
export const MODES = ['junior', 'pleno', 'senior', 'specialist'] as const;
/** The specialist's domains, as `brok mode list --json` printed them when this was written. */
export const FOCUSES = ['security', 'performance', 'distributed-systems', 'databases', 'cloud', 'observability', 'architecture'];

/** Where the mode in effect was set (`brok mode current --json`). */
export type ModeSource = 'workspace' | 'user' | 'request';

/** A mode and, for a specialist, a focus. */
export interface Collaboration {
    mode: string;
    focus?: string;
}

/** `brok mode current --json`: `undefined` fields when no mode is set. */
export interface ModeCurrent {
    mode?: string;
    focus?: string;
    source?: ModeSource;
}

/** `brok mode list --json`. */
export interface ModeList {
    modes: { name: string; summary: string; current: boolean }[];
    focuses: string[];
}

/** What the chat shows: whether brok has modes, the stored mode and this conversation's override. */
export interface ModeState {
    supported: boolean;
    current?: ModeCurrent;
    /** `/mode` in this conversation: wins over the stored mode until `/mode default` or a new chat. */
    override?: Collaboration;
}

/**
 * Whether a brok of `version` has `brok mode`: `yes` from the first release
 * with it, `no` before the last release without it, and `probe` in between
 * (a development build) or for a version brok did not print: then running
 * `brok mode current --json` decides.
 */
export function modeGate(version: string | undefined): 'yes' | 'no' | 'probe' {
    const parsed = parseVersion(version);
    if (!parsed) {
        return 'probe';
    }
    if (compare(parsed, parseVersion(MODE_BROK_VERSION) as number[]) >= 0) {
        return 'yes';
    }
    return compare(parsed, parseVersion(LAST_WITHOUT_MODE) as number[]) < 0 ? 'no' : 'probe';
}

function parseVersion(version: string | undefined): number[] | undefined {
    const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version?.trim() ?? '');
    return match ? match.slice(1, 4).map(Number) : undefined;
}

function compare(a: number[], b: number[]): number {
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) {
            return (a[i] ?? 0) - (b[i] ?? 0);
        }
    }
    return 0;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** `brok mode current --json`; `undefined` for output that is not that shape. */
export function parseModeCurrent(stdout: string): ModeCurrent | undefined {
    const value = parseObject(stdout);
    if (!value || !('mode' in value)) {
        return undefined;
    }
    const mode = text(value.mode);
    if (!mode) {
        return {};
    }
    const source = text(value.source);
    return {
        mode,
        focus: text(value.focus),
        source: source === 'workspace' || source === 'user' || source === 'request' ? source : undefined,
    };
}

/** `brok mode list --json`; entries without a name are left out, and `undefined` for anything else. */
export function parseModeList(stdout: string): ModeList | undefined {
    const value = parseObject(stdout);
    if (!value || !Array.isArray(value.modes)) {
        return undefined;
    }
    const modes = value.modes.flatMap((entry: unknown) => {
        const item = entry as { name?: unknown; summary?: unknown; current?: unknown } | null;
        const name = text(item?.name);
        return name ? [{ name, summary: text(item?.summary) ?? '', current: item?.current === true }] : [];
    });
    const focuses = Array.isArray(value.focuses) ? value.focuses.map(text).filter((focus): focus is string => !!focus) : [];
    return { modes, focuses: focuses.length ? focuses : FOCUSES };
}

function parseObject(stdout: string): Record<string, unknown> | undefined {
    try {
        const value = JSON.parse(stdout) as unknown;
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
    } catch {
        return undefined;
    }
}

/** The names brok accepts (Portuguese ones too), to the one it prints. */
const ALIASES: Record<string, string> = {
    junior: 'junior',
    júnior: 'junior',
    pleno: 'pleno',
    mid: 'pleno',
    'mid-level': 'pleno',
    senior: 'senior',
    sênior: 'senior',
    specialist: 'specialist',
    especialista: 'specialist',
};

/** A mode name as brok prints it, or `undefined` for a name brok does not know. */
export function normalizeMode(name: string): string | undefined {
    return ALIASES[name.trim().toLowerCase()];
}

/** `/mode` in the chat. */
export type ModeCommand =
    /** `/mode`: say which mode is in effect. */
    | { kind: 'show' }
    /** `/mode default`: back to the stored mode. */
    | { kind: 'default' }
    | { kind: 'set'; collaboration: Collaboration }
    | { kind: 'invalid'; problem: 'mode' | 'focus' | 'focus-needs-specialist' | 'extra'; word: string };

/**
 * `/mode <mode> [focus]`, `/mode default` or `/mode`, the way `brok chat`
 * takes it; `undefined` for text that is not `/mode`.
 */
export function parseModeCommand(input: string, focuses: readonly string[] = FOCUSES): ModeCommand | undefined {
    const match = /^\/mode(?:\s+([\s\S]*))?$/i.exec(input.trim());
    if (!match) {
        return undefined;
    }
    const [name, focus, ...extra] = (match[1] ?? '').trim().split(/\s+/).filter(Boolean);
    if (!name) {
        return { kind: 'show' };
    }
    if (/^(default|none|off)$/i.test(name) && !focus) {
        return { kind: 'default' };
    }
    const mode = normalizeMode(name);
    if (!mode) {
        return { kind: 'invalid', problem: 'mode', word: name };
    }
    if (extra.length) {
        return { kind: 'invalid', problem: 'extra', word: extra.join(' ') };
    }
    if (!focus) {
        return { kind: 'set', collaboration: { mode } };
    }
    if (mode !== 'specialist') {
        return { kind: 'invalid', problem: 'focus-needs-specialist', word: focus };
    }
    const known = focuses.find((candidate) => candidate === focus.toLowerCase());
    return known ? { kind: 'set', collaboration: { mode, focus: known } } : { kind: 'invalid', problem: 'focus', word: focus };
}

/** `--mode=` and `--focus=` for `brok ask` and `brok skill run`; nothing without an override. */
export function modeArgs(collaboration: Collaboration | undefined): string[] {
    if (!collaboration) {
        return [];
    }
    return [`--mode=${collaboration.mode}`, ...(collaboration.focus ? [`--focus=${collaboration.focus}`] : [])];
}

/** `senior`, `specialist · security`: a mode as the chat shows it. */
export function modeLabel(collaboration: Collaboration | ModeCurrent | undefined): string | undefined {
    if (!collaboration?.mode) {
        return undefined;
    }
    return collaboration.focus ? `${collaboration.mode} · ${collaboration.focus}` : collaboration.mode;
}

/**
 * What a mode is for, in the UI language (`t` is the caller's translate
 * function); brok's own summary, in English, for a mode this list does not know.
 */
export function modeSummary(name: string, t: (text: string) => string, fallback = ''): string {
    switch (name) {
        case 'junior':
            return t('Learning: explains each step and stops before important changes');
        case 'pleno':
            return t('Balanced: a short plan, the decisions that matter, targeted checks');
        case 'senior':
            return t('Experienced: terse, more autonomous, names trade-offs');
        case 'specialist':
            return t('Depth in one domain: edge cases, failure scenarios, evidence');
        default:
            return fallback;
    }
}
