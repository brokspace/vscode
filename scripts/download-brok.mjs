// Downloads brok and brok-agent with the extension's own installer, as the
// first-run step of the editor does, and prints the directory they are in.
//
//   node scripts/download-brok.mjs <storage directory>

import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const storageDir = path.resolve(process.argv[2]);
const bundle = path.resolve('out', 'first-run', 'installer.mjs');
await esbuild.build({ entryPoints: ['src/core/installer.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { installBrok } = await import(pathToFileURL(bundle).href);

// Shared CI machines run out of GitHub's anonymous API limit: sign the API
// lookups (only those) when a token is given.
const fetchFn = (url, init = {}) => {
    const token = process.env.GITHUB_TOKEN;
    const signed = token && url.startsWith('https://api.github.com/');
    return fetch(url, signed ? { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } } : init);
};

const installed = await installBrok({ storageDir, fetchFn });
console.error(`installed brok ${installed.tag} and brok-agent ${installed.agent.tag}`);
console.log(path.dirname(installed.path));
