// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as React from 'react';
import { type ModeList, type ModeState, modeLabel, modeSummary } from '../src/core/modes';
import { codicon, type Host, t } from './host';
import { type MenuItem, PopMenu } from './menu';

/**
 * The collaboration mode (`brok mode`) next to the model: what is in effect,
 * a menu to store another one for this workspace, and `/mode` for this
 * conversation only. Nothing is shown with a brok that has no modes.
 */
export function ModePill({
    host,
    state,
    busy,
    onThisChat,
}: {
    host: Host;
    state: ModeState | undefined;
    /** An answer is being written. */
    busy: boolean;
    /** Puts `/mode ` in the composer. */
    onThisChat: (text: string) => void;
}): React.ReactElement | null {
    const [list, setList] = React.useState<ModeList | undefined>();
    const [failed, setFailed] = React.useState(false);

    if (!state?.supported) {
        return null;
    }
    const override = state.override;
    const stored = state.current?.mode ? state.current : undefined;
    const shown = modeLabel(override) ?? modeLabel(stored);

    const load = () => {
        setFailed(false);
        host.rpc<ModeList>('modeList').then(setList, () => setFailed(true));
    };
    const choose = (mode: string | undefined, scope?: 'workspace' | 'user') => {
        // A specialist still needs its focus: the editor asks for it.
        void host.rpc('chooseMode', { mode, scope });
    };
    const items: MenuItem[] = [
        ...(list?.modes ?? []).map((mode) => ({
            id: `m-${mode.name}`,
            label: mode.name,
            hint: modeSummary(mode.name, t, mode.summary),
            checked: !override && stored?.mode === mode.name,
            disabled: busy,
            run: () => choose(mode.name, 'workspace'),
        })),
        ...(!list && !failed ? [{ id: 'loading', label: t('Loading…'), disabled: true, run: () => undefined }] : []),
        ...(failed ? [{ id: 'failed', label: t('Could not read the modes'), disabled: true, run: () => undefined }] : []),
        ...(override
            ? [
                  {
                      id: 'default',
                      icon: 'discard',
                      label: t('Back to the stored mode'),
                      hint: '/mode default',
                      divider: true,
                      run: () => host.post({ type: 'chat/send', text: '/mode default' }),
                  },
              ]
            : [
                  {
                      id: 'chat',
                      icon: 'comment',
                      label: t('Only for this conversation…'),
                      hint: '/mode',
                      divider: true,
                      run: () => onThisChat('/mode '),
                  },
              ]),
        ...(stored?.source === 'workspace'
            ? [{ id: 'clear', icon: 'close', label: t('Remove the workspace mode'), run: () => choose('', 'workspace') }]
            : []),
        { id: 'more', icon: 'settings-gear', label: t('Your default and more…'), run: () => choose(undefined) },
    ];
    const title = override
        ? t('Collaboration mode: {0}, for this conversation', shown ?? '')
        : shown
          ? stored?.source === 'user'
              ? t('Collaboration mode: {0}, your default', shown)
              : t('Collaboration mode: {0}, for this workspace', shown)
          : t('No collaboration mode. Pick how the agent works with you');
    return (
        <PopMenu
            label={title}
            triggerClassName={`bk-pill bk-mode-pill${override ? ' bk-mode-override' : ''}`}
            trigger={
                <>
                    <span className={codicon(override ? 'comment' : 'mortar-board')} aria-hidden="true" />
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
