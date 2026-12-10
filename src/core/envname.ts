// Brokspace for VS Code. SPDX-License-Identifier: MIT

// Secrets never reach brok.yml, the settings or a log: a field that stands for
// a secret holds the NAME of an environment variable, and this is where a
// name is told from a pasted key. No `vscode` or Node imports: the forms of the
// webviews bundle it.

/** What an environment variable may be called. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** The start of well-known credentials: no variable is named like this on purpose. */
const SECRET_PREFIXES =
    /^(sk-|sk_|pk_|rk_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|xox[abprs]-|AKIA|ASIA|AGPA|AIDA|AIPA|ANPA|ANVA|AROA|AIza|ya29\.|eyJ|npm_|pypi-|hf_|SG\.)/;

export type EnvProblem = 'empty' | 'looks-like-secret' | 'not-a-name';

/**
 * Whether `text` looks like a credential rather than anything a person would
 * name a variable: a known prefix, a token's characters, or a long mix of
 * upper and lower case letters and digits. A false alarm costs one rename; a
 * miss would put a key into a file that is committed.
 */
export function looksLikeSecret(text: string): boolean {
    const value = text.trim();
    if (!value) {
        return false;
    }
    if (/-----BEGIN /.test(value) || /^bearer\s/i.test(value) || SECRET_PREFIXES.test(value)) {
        return true;
    }
    if (/[\s/+=:]/.test(value) || value.length > 64) {
        return true;
    }
    return value.length >= 20 && /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value);
}

/** Why `text` cannot be the name of an environment variable, or `undefined` when it can. */
export function checkEnvName(text: string): EnvProblem | undefined {
    const value = text.trim();
    if (!value) {
        return 'empty';
    }
    if (looksLikeSecret(value)) {
        return 'looks-like-secret';
    }
    return ENV_NAME.test(value) ? undefined : 'not-a-name';
}

/** `set`: a value is there; `empty`: the variable exists and is empty; `missing`: it does not exist. Never the value. */
export type EnvState = 'set' | 'empty' | 'missing';

export function envState(name: string, env: Record<string, string | undefined>): EnvState {
    if (checkEnvName(name) !== undefined) {
        return 'missing';
    }
    const value = env[name.trim()];
    return value === undefined ? 'missing' : value === '' ? 'empty' : 'set';
}
