// Brokspace for VS Code. SPDX-License-Identifier: MIT

import { type Fetch, isReleaseTag } from './installer';
import { compareVersions } from './whatsnew';

/** Where releases of this extension are published; the only address the update check asks. */
export const EXTENSION_RELEASES_API = 'https://api.github.com/repos/brokspace/vscode/releases/latest';
const RELEASES_PAGE = 'https://github.com/brokspace/vscode/releases/';

/** How long to wait between two automatic checks. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface ExtensionRelease {
    /** `0.8.1`, without the `v`. */
    version: string;
    /** The release page: a link to open, never something to run. */
    url: string;
}

/** Whether an automatic check is due: never made, or made more than a day ago (or in the future, by a wrong clock). */
export function checkDue(lastCheck: number | undefined, now: number): boolean {
    return lastCheck === undefined || now < lastCheck || now - lastCheck >= CHECK_INTERVAL_MS;
}

/** The newest stable release of this extension. Throws when GitHub's answer is not a release page of this repository. */
export async function latestExtensionRelease(fetchFn: Fetch = fetch, signal?: AbortSignal): Promise<ExtensionRelease> {
    const response = await fetchFn(EXTENSION_RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'brokspace-vscode' },
        signal,
    });
    if (!response.ok) {
        throw new Error(`GitHub answered ${response.status} when looking for the latest extension release`);
    }
    const body = (await response.json()) as { tag_name?: string; html_url?: string };
    const tag = body.tag_name ?? '';
    const url = body.html_url ?? '';
    if (!isReleaseTag(tag) || !url.startsWith(RELEASES_PAGE)) {
        throw new Error('unexpected release answer');
    }
    return { version: tag.slice(1), url };
}

/** The release when it is newer than `current`; nothing for the same version, an older one or a development build. */
export function newerRelease(current: string, release: ExtensionRelease): ExtensionRelease | undefined {
    return compareVersions(current, release.version) < 0 ? release : undefined;
}
