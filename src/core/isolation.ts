// Brokspace for VS Code. SPDX-License-Identifier: MIT OR Apache-2.0

/**
 * Isolated workspaces (brok 0.15 and newer): `status.isolated` says global
 * memories and the Obsidian vault are off. Pure, shared with the webviews.
 */

import type { MemoryScope } from './protocol';

/** The scopes a memory can be saved in, or filtered by. */
export function memoryScopes(isolated: boolean | undefined): MemoryScope[] {
    return isolated ? ['private', 'shared'] : ['private', 'shared', 'global'];
}
