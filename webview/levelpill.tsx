// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as React from 'react';
import { type LevelList, type LevelState, levelLabel, levelSummary, levelTitle } from '../src/core/levels';
import { codicon, type Host, t } from './host';
import { type MenuItem, PopMenu } from './menu';

/**
 * The level (`brok level`) next to the model: what is in effect, a menu to
 * store another one for this workspace, and `/level` for this conversation
 * only. With brok 0.21 it drives that brok's collaboration modes instead,
 * labelled as the older brok; with an older brok nothing is shown.
 */
export function LevelPill({
    host,
    state,
    busy,
    onThisChat,
}: {
    host: Host;
    state: LevelState | undefined;
    /** An answer is being written. */
    busy: boolean;
    /** Puts `/level ` in the composer. */
    onThisChat: (text: string) => void;
}): React.ReactElement | null {
    const [list, setList] = React.useState<LevelList | undefined>();
    const [failed, setFailed] = React.useState(false);

    if (!state || state.support === 'none') {
        return null;
    }
    const flavor = state.support;
    const override = state.override;
    const stored = state.current?.level ? state.current : undefined;
    const shown = levelLabel(override, flavor, t) ?? levelLabel(stored, flavor, t);

    const load = () => {
        setFailed(false);
        host.rpc<LevelList>('levelList').then(setList, () => setFailed(true));
    };
    const choose = (level: string | undefined, scope?: 'workspace' | 'user') => {
        void host.rpc('chooseLevel', { level, scope });
    };
    const items: MenuItem[] = [
        ...(list
            ? [
                  {
                      id: 'l-default',
                      label: t('Default'),
                      hint: t('No level: the agent works as it normally would'),
                      checked: !override && !stored,
                      disabled: busy,
                      run: () => choose('', 'workspace'),
                  },
              ]
            : []),
        ...(list?.levels ?? []).map((level) => ({
            id: `l-${level.name}`,
            label: flavor === 'levels' ? levelTitle(level.name, t) : level.name,
            hint: levelSummary(level.name, t, level.summary),
            checked: !override && stored?.level === level.name,
            disabled: busy,
            run: () => choose(level.name, 'workspace'),
        })),
        ...(!list && !failed ? [{ id: 'loading', label: t('Loading…'), disabled: true, run: () => undefined }] : []),
        ...(failed ? [{ id: 'failed', label: t('Could not read the levels'), disabled: true, run: () => undefined }] : []),
        ...(override
            ? [
                  {
                      id: 'default',
                      icon: 'discard',
                      label: t('Back to the stored level'),
                      hint: '/level default',
                      divider: true,
                      run: () => host.post({ type: 'chat/send', text: '/level default' }),
                  },
              ]
            : [
                  {
                      id: 'chat',
                      icon: 'comment',
                      label: t('Only for this conversation…'),
                      hint: '/level',
                      divider: true,
                      run: () => onThisChat('/level '),
                  },
              ]),
        { id: 'more', icon: 'settings-gear', label: t('Focus, your default and more…'), run: () => choose(undefined) },
        ...(flavor === 'modes'
            ? [
                  {
                      id: 'upgrade',
                      icon: 'info',
                      label: t('Older brok: upgrade for levels'),
                      hint: 'brok upgrade',
                      disabled: true,
                      run: () => undefined,
                  },
              ]
            : []),
    ];
    const title = override
        ? t('Level: {0}, for this conversation', shown ?? '')
        : shown
          ? stored?.source === 'user'
              ? t('Level: {0}, your default', shown)
              : t('Level: {0}, for this workspace', shown)
          : t('Default level. Pick how much autonomy the agent has');
    return (
        <PopMenu
            label={flavor === 'modes' ? `${title} (${t('older brok: upgrade for levels')})` : title}
            triggerClassName={`bk-pill bk-level-pill${override ? ' bk-level-override' : ''}`}
            trigger={
                <>
                    <span className={codicon(override ? 'comment' : 'layers')} aria-hidden="true" />
                    {shown && <span className="bk-pill-text">{shown}</span>}
                    <span className={codicon('chevron-down')} aria-hidden="true" />
                </>
            }
            items={items}
            onOpen={load}
            up
            align="right"
        />
    );
}
