// Brokspace for VS Code. SPDX-License-Identifier: MIT

/** What to tell someone who opens the editor with this version of the extension. */
export type Announcement = 'first-install' | 'updated' | 'none';

/** Compares `1.2.3` style versions; anything else counts as equal. */
export function compareVersions(a: string, b: string): number {
    const parts = (version: string) =>
        version
            .split('-')[0]
            ?.split('.')
            .map((part) => Number.parseInt(part, 10)) ?? [];
    const [left, right] = [parts(a), parts(b)];
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const [x, y] = [left[i] ?? 0, right[i] ?? 0];
        if (Number.isNaN(x) || Number.isNaN(y)) {
            return 0;
        }
        if (x !== y) {
            return x < y ? -1 : 1;
        }
    }
    return 0;
}

/** `previous` is the version seen last time on this machine, if any. */
export function announcement(previous: string | undefined, current: string): Announcement {
    if (!previous) {
        return 'first-install';
    }
    return compareVersions(previous, current) < 0 ? 'updated' : 'none';
}

/** The release notes on GitHub, for when the changelog is not in the extension folder. */
export const RELEASE_NOTES_URL = 'https://github.com/brokspace/vscode/releases';

/**
 * The changelog among the files of the extension folder. `vsce package` stores it as
 * `changelog.md`, so a fixed `CHANGELOG.md` is missing on case-sensitive file systems (#246).
 */
export function changelogFile(names: readonly string[]): string | undefined {
    return names.find((name) => name === 'CHANGELOG.md') ?? names.find((name) => name.toLowerCase() === 'changelog.md');
}
