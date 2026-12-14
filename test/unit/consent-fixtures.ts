// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The golden files of `brok shard install --consent-stdio`, copied from `crates/brok-cli/tests/fixtures/consent-stdio/`
 * in brokspace/brok (commit d9df3fe). Values that depend on the machine are `<...>`; `<id>` is made a real id here.
 */
export const ID = '3f9c1d5e0a7b4c2e8d6f1a0b9c8d7e6f';
const dir = path.join(__dirname, '../../../test/fixture/consent-stdio');

export const golden = (name: string): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8').replace('"<id>"', `"${ID}"`));
