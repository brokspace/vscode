// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * Levels (brok's `brok level`, brokspace/brok#428): how much autonomy the
 * agent gets, from Level 1 Guided to Level 3 Autonomous, or the default with
 * none. The level in effect rides on every `brok ask` and `brok skill run`;
 * the chat can override it for one conversation with `/level`.
 *
 * brok 0.21.0 shipped the older collaboration modes (`brok mode`) instead;
 * against that brok the same UI drives `brok mode`, labelled as the older
 * brok. No Node or VS Code imports: the webviews bundle this file too.
 */

/** The first brok release with `brok level` and `--level`. */
export const LEVEL_BROK_VERSION = '0.22.0';
/** The only release with collaboration modes (`brok mode`), replaced by levels in 0.22.0. */
export const MODE_BROK_VERSION = '0.21.0';

/** Levels when brok has them, the collaboration modes of brok 0.21, or neither. */
export type Flavor = 'levels' | 'modes';
export type Support = Flavor | 'none';

/** The levels, as brok prints them, in order. */
export const LEVELS = ['guided', 'copilot', 'autonomous'] as const;
/** brok 0.21's modes, as it prints them. */
export const MODES = ['junior', 'pleno', 'senior', 'specialist'] as const;
/** The focus domains, as `brok level list --json` printed them when this was written. */
export const FOCUSES = ['security', 'performance', 'distributed-systems', 'databases', 'cloud', 'observability', 'architecture'];

/** Where the level in effect was set. */
export type LevelSource = 'workspace' | 'user' | 'request';

/** A level (or, with brok 0.21, a mode) and an optional focus. */
export interface Collaboration {
    flavor: Flavor;
    /** The level name (`copilot`), or the mode name with brok 0.21. */
    level: string;
    focus?: string;
}

/** `brok level current --json` (or `brok mode current --json`): `undefined` fields when none is set. */
export interface LevelCurrent {
    level?: string;
    number?: number;
    focus?: string;
    source?: LevelSource;
}

/** `brok level list --json` (or `brok mode list --json`). */
export interface LevelList {
    levels: { name: string; number?: number; summary: string; current: boolean }[];
    focuses: string[];
}

/** What the chat shows: what brok supports, the stored level and this conversation's override. */
export interface LevelState {
    support: Support;
    current?: LevelCurrent;
    /** `/level` in this conversation: wins over the stored level until `/level default` or a new chat. */
    override?: Collaboration;
}

/**
 * What a brok of `version` has: `levels` from 0.22.0, `none` before 0.21.0,
 * and `probe` for 0.21.x (a build of staging still prints the last release)
 * or a version brok did not print: then `brok level current --json` decides,
 * and `brok mode` is the fallback.
 */
export function levelGate(version: string | undefined): 'levels' | 'none' | 'probe' {
    const parsed = parseVersion(version);
    if (!parsed) {
        return 'probe';
    }
    if (compare(parsed, parseVersion(LEVEL_BROK_VERSION) as number[]) >= 0) {
        return 'levels';
    }
    return compare(parsed, parseVersion(MODE_BROK_VERSION) as number[]) < 0 ? 'none' : 'probe';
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

function parseObject(stdout: string): Record<string, unknown> | undefined {
    try {
        const value = JSON.parse(stdout) as unknown;
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
    } catch {
        return undefined;
    }
}

/** `brok level current --json` (`key` is `mode` for brok 0.21); `undefined` for output that is not that shape. */
export function parseLevelCurrent(stdout: string, key: 'level' | 'mode' = 'level'): LevelCurrent | undefined {
    const value = parseObject(stdout);
    if (!value || !(key in value)) {
        return undefined;
    }
    const level = text(value[key]);
    if (!level) {
        return {};
    }
    const source = text(value.source);
    return {
        level,
        number: typeof value.number === 'number' ? value.number : undefined,
        focus: text(value.focus),
        source: source === 'workspace' || source === 'user' || source === 'request' ? source : undefined,
    };
}

/** `brok level list --json` (`key` is `modes` for brok 0.21); entries without a name are left out. */
export function parseLevelList(stdout: string, key: 'levels' | 'modes' = 'levels'): LevelList | undefined {
    const value = parseObject(stdout);
    const entries = value?.[key];
    if (!value || !Array.isArray(entries)) {
        return undefined;
    }
    const levels = entries.flatMap((entry: unknown) => {
        const item = entry as { name?: unknown; number?: unknown; summary?: unknown; current?: unknown } | null;
        const name = text(item?.name);
        return name
            ? [
                  {
                      name,
                      number: typeof item?.number === 'number' ? item.number : undefined,
                      summary: text(item?.summary) ?? '',
                      current: item?.current === true,
                  },
              ]
            : [];
    });
    const focuses = Array.isArray(value.focuses) ? value.focuses.map(text).filter((focus): focus is string => !!focus) : [];
    return { levels, focuses: focuses.length ? focuses : FOCUSES };
}

/** The names brok accepts for a level, Portuguese and 0.21's modes too, to the one it prints. */
const LEVEL_ALIASES: Record<string, string> = {
    guided: 'guided',
    '1': 'guided',
    guiado: 'guided',
    copilot: 'copilot',
    '2': 'copilot',
    copiloto: 'copilot',
    autonomous: 'autonomous',
    '3': 'autonomous',
    autonomo: 'autonomous',
    autônomo: 'autonomous',
    junior: 'guided',
    júnior: 'guided',
    pleno: 'copilot',
    senior: 'autonomous',
    sênior: 'autonomous',
    specialist: 'autonomous',
    especialista: 'autonomous',
};

/** The names brok 0.21 accepts for a mode, and the levels that match one. */
const MODE_ALIASES: Record<string, string> = {
    junior: 'junior',
    júnior: 'junior',
    pleno: 'pleno',
    mid: 'pleno',
    'mid-level': 'pleno',
    senior: 'senior',
    sênior: 'senior',
    specialist: 'specialist',
    especialista: 'specialist',
    guided: 'junior',
    '1': 'junior',
    guiado: 'junior',
    copilot: 'pleno',
    '2': 'pleno',
    copiloto: 'pleno',
    autonomous: 'senior',
    '3': 'senior',
    autonomo: 'senior',
    autônomo: 'senior',
};

/** A level (or mode) name as brok prints it, or `undefined` for a name brok does not know. */
export function normalizeLevel(name: string, flavor: Flavor = 'levels'): string | undefined {
    return (flavor === 'levels' ? LEVEL_ALIASES : MODE_ALIASES)[name.trim().toLowerCase()];
}

/** `/level` (or `/mode`) in the chat. */
export type LevelCommand =
    /** `/level`: say which level is in effect. */
    | { kind: 'show' }
    /** `/level default`: back to the stored level. */
    | { kind: 'default' }
    | { kind: 'set'; collaboration: Collaboration }
    | { kind: 'invalid'; problem: 'level' | 'focus' | 'focus-needs-specialist' | 'extra'; word: string };

/**
 * `/level <level> [focus]`, `/level default` or `/level`, the way `brok chat`
 * takes it, with `/mode` as an alias; `undefined` for other text. With brok
 * 0.21 (`modes`) only a specialist takes a focus.
 */
export function parseLevelCommand(
    input: string,
    flavor: Flavor = 'levels',
    focuses: readonly string[] = FOCUSES,
): LevelCommand | undefined {
    const match = /^\/(?:level|mode)(?:\s+([\s\S]*))?$/i.exec(input.trim());
    if (!match) {
        return undefined;
    }
    const [name, focus, ...extra] = (match[1] ?? '').trim().split(/\s+/).filter(Boolean);
    if (!name) {
        return { kind: 'show' };
    }
    if (/^(default|none|off|padrão|padrao)$/i.test(name) && !focus) {
        return { kind: 'default' };
    }
    const level = normalizeLevel(name, flavor);
    if (!level) {
        return { kind: 'invalid', problem: 'level', word: name };
    }
    if (extra.length) {
        return { kind: 'invalid', problem: 'extra', word: extra.join(' ') };
    }
    if (!focus) {
        return { kind: 'set', collaboration: { flavor, level } };
    }
    if (flavor === 'modes' && level !== 'specialist') {
        return { kind: 'invalid', problem: 'focus-needs-specialist', word: focus };
    }
    const known = focuses.find((candidate) => candidate === focus.toLowerCase());
    return known ? { kind: 'set', collaboration: { flavor, level, focus: known } } : { kind: 'invalid', problem: 'focus', word: focus };
}

/** `--level=` (or `--mode=` for brok 0.21) and `--focus=` for `brok ask` and `brok skill run`. */
export function levelArgs(collaboration: Collaboration | undefined): string[] {
    if (!collaboration) {
        return [];
    }
    const flag = collaboration.flavor === 'modes' ? '--mode' : '--level';
    return [`${flag}=${collaboration.level}`, ...(collaboration.focus ? [`--focus=${collaboration.focus}`] : [])];
}

/** `1` for `guided`, and so on; `undefined` for anything else. */
export function levelNumber(name: string): number | undefined {
    const index = (LEVELS as readonly string[]).indexOf(name);
    return index < 0 ? undefined : index + 1;
}

/**
 * `Level 2 Copilot`, `Level 3 Autonomous · security`, or a mode name with
 * brok 0.21: how the chat shows it. `undefined` when none is set.
 */
export function levelLabel(
    collaboration: { level?: string; focus?: string } | undefined,
    flavor: Flavor,
    t: (text: string, ...args: string[]) => string,
): string | undefined {
    if (!collaboration?.level) {
        return undefined;
    }
    const name = flavor === 'levels' ? levelTitle(collaboration.level, t) : collaboration.level;
    return collaboration.focus ? `${name} · ${collaboration.focus}` : name;
}

/** `Level 1 Guided`, in the UI language; the name itself for a level this list does not know. */
export function levelTitle(name: string, t: (text: string, ...args: string[]) => string): string {
    switch (name) {
        case 'guided':
            return t('Level 1 Guided');
        case 'copilot':
            return t('Level 2 Copilot');
        case 'autonomous':
            return t('Level 3 Autonomous');
        default:
            return name;
    }
}

/** `Guided`, in the UI language, or `Default` with no level: the short name the selector shows. */
export function levelName(name: string | undefined, t: (text: string) => string): string {
    switch (name) {
        case undefined:
        case '':
            return t('Default');
        case 'guided':
            return t('Guided');
        case 'copilot':
            return t('Copilot');
        case 'autonomous':
            return t('Autonomous');
        default:
            return name;
    }
}

/**
 * What a level (or a brok 0.21 mode) is for, in the UI language; brok's own
 * summary, in English, for a name this list does not know.
 */
export function levelSummary(name: string, t: (text: string) => string, fallback = ''): string {
    switch (name) {
        case 'guided':
            return t('Beginner: small steps, explains, asks often, waits for your approval before changes');
        case 'copilot':
            return t('Checkpoints: agrees a plan first, pauses after it, before risky or wide changes and before finishing');
        case 'autonomous':
            return t('Full-scale creation: goes end to end within the agreed scope and reports at the end');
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
