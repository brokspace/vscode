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
