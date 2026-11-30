// Brokspace for VS Code. SPDX-License-Identifier: MIT OR Apache-2.0

/**
 * Meta Workspace members as brok reports them. Pure, so it is tested without
 * an editor.
 */

import type { MemberStatus, Relationship } from './protocol';

/** Why a member matters to the developer right now. */
export type MemberCondition = 'searchable' | 'no-brokspace' | 'not-cloned' | 'missing';

/** A clone brok made is searched through brok's own index; a folder needs its own Brokspace. */
export function memberCondition(member: MemberStatus): MemberCondition {
    if (member.state === 'missing') {
        return 'missing';
    }
    if (member.state === 'not_cloned') {
        return 'not-cloned';
    }
    return member.git || member.has_brokspace ? 'searchable' : 'no-brokspace';
}

/** The relationships a member is part of, in either direction, as brok lists them. */
export function relationshipsOf(id: string, relationships: Relationship[]): Relationship[] {
    return relationships.filter((relationship) => relationship.from === id || relationship.to === id);
}
