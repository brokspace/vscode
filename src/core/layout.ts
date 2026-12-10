// Where the views are. VS Code 1.106 added the Secondary Side Bar contribution
// point; older editors get the same views in the Activity Bar, under ids of
// their own (package.json, `*.fallback`). No `vscode` imports here.

/** Set when the editor cannot put views in the Secondary Side Bar. */
export const NO_SECONDARY_SIDEBAR = 'brokspace.noSecondarySidebar';

/** `version` is `vscode.version`; forks report the VS Code they are built on. */
export function hasSecondarySidebar(version: string): boolean {
    const [major = 0, minor = 0] = version.split('.').map((part) => Number.parseInt(part, 10));
    return major > 1 || (major === 1 && minor >= 106);
}

/** The id under which `view` is contributed in this editor. */
export function viewId(view: string, secondary: boolean): string {
    return secondary ? view : `${view}.fallback`;
}

/** The command that opens the Brokspace container. */
export function containerCommand(secondary: boolean): string {
    return `workbench.view.extension.${secondary ? 'brokspace' : 'brokspace-fallback'}`;
}

/**
 * `command` as this editor knows it. The webviews name views and the container
 * as if there were a Secondary Side Bar.
 */
export function localCommand(command: string, secondary: boolean): string {
    if (command === containerCommand(true)) {
        return containerCommand(secondary);
    }
    const view = /^(brokspace\.(?:chat|links|members|agents|usage|skills|integrations))\.focus$/.exec(command)?.[1];
    return view ? `${viewId(view, secondary)}.focus` : command;
}

/**
 * The commands that show the chat in this editor, best first: its view, then
 * the whole container. A fork that reports a recent VS Code but lacks one of
 * them makes the next one run.
 */
export function openChatCommands(secondary: boolean): string[] {
    return [`${viewId('brokspace.chat', secondary)}.focus`, containerCommand(secondary)];
}

/** Runs `commands` until one succeeds and returns it; `undefined` when none did. Never throws. */
export async function runFirst(commands: string[], run: (command: string) => PromiseLike<unknown>): Promise<string | undefined> {
    for (const command of commands) {
        try {
            await run(command);
            return command;
        } catch {
            // The editor does not have it: try the next one.
        }
    }
    return undefined;
}
