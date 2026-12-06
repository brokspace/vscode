// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import * as zlib from 'node:zlib';
import {
    importArgs,
    importedFolders,
    importFailure,
    isSafeEntryPath,
    isValidSkillName,
    MAX_SKILL_BYTES,
    parseSkillHeader,
    readZip,
    sourceKind,
    stageSkillFile,
    writeFiles,
} from '../../src/core/skills';

interface Entry {
    name: string;
    data?: string | Buffer;
    /** Stored instead of deflated. */
    stored?: boolean;
    /** Unix mode in the external attributes. */
    mode?: number;
    encrypted?: boolean;
    /** Declared uncompressed size, when it should lie. */
    size?: number;
}

/** A zip archive built by hand, so tests can make the bad ones too. */
function zip(entries: Entry[]): Buffer {
    const locals: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name, 'utf8');
        const data = Buffer.from(entry.data ?? '');
        const body = entry.stored ? data : zlib.deflateRawSync(data);
        const method = entry.stored ? 0 : 8;
        const flags = (entry.encrypted ? 1 : 0) | 0x800;
        const size = entry.size ?? data.length;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(flags, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(body.length, 18);
        local.writeUInt32LE(size, 22);
        local.writeUInt16LE(name.length, 26);
        const header = Buffer.alloc(46);
        header.writeUInt32LE(0x02014b50, 0);
        header.writeUInt16LE((3 << 8) | 20, 4);
        header.writeUInt16LE(20, 6);
        header.writeUInt16LE(flags, 8);
        header.writeUInt16LE(method, 10);
        header.writeUInt32LE(body.length, 20);
        header.writeUInt32LE(size, 24);
        header.writeUInt16LE(name.length, 28);
        header.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38);
        header.writeUInt32LE(offset, 42);
        locals.push(local, name, body);
        central.push(header, name);
        offset += 30 + name.length + body.length;
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}

const SKILL = '---\nname: release-notes\ndescription: Writes release notes.\n---\n\nRead CHANGELOG.md.\n';

function tempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'bk-skill-test-'));
}

describe('checking a SKILL.md as brok does', () => {
    it('reads the name, the description and who may invoke it', () => {
        assert.deepEqual(parseSkillHeader(SKILL), { name: 'release-notes', description: 'Writes release notes.', userInvoked: false });
        const quoted =
            '\uFEFF---\r\nname: "deploy"\r\ndescription: \'Ships it: to prod\' # why\r\ndisable-model-invocation: true\r\n---\r\n';
        assert.deepEqual(parseSkillHeader(quoted, 'deploy'), { name: 'deploy', description: 'Ships it: to prod', userInvoked: true });
        const folded = '---\nname: tdd\ndescription: >\n  Use when writing code\n  test-first.\nlicense: MIT\n---\nbody';
        assert.equal(parseSkillHeader(folded).description, 'Use when writing code test-first.');
    });

    it('refuses what brok refuses, with its reason', () => {
        const cases: [string, RegExp, string?][] = [
            ['# no frontmatter', /must start with a `---`/],
            ['---\nname: a\ndescription: b\n', /unterminated frontmatter/],
            ['---\ndescription: b\n---\n', /missing field `name`/],
            ['---\nname: a\n---\n', /missing field `description`/],
            ['---\nname: Release_Notes\ndescription: b\n---\n', /lowercase kebab-case/],
            ['---\nname: a\ndescription: "  "\n---\n', /empty description/],
            ['---\nname: alpha\ndescription: b\n---\n', /must match its folder `beta`/, 'beta'],
        ];
        for (const [text, reason, folder] of cases) {
            assert.throws(() => parseSkillHeader(text, folder), reason, text);
        }
    });

    it('accepts the names brok accepts', () => {
        for (const name of ['a', 'code-review', 'v2-notes', 'x'.repeat(64)]) {
            assert.ok(isValidSkillName(name), name);
        }
        for (const name of ['', '-a', 'a-', '2fa', 'Code', 'a_b', 'a b', '../x', 'x'.repeat(65)]) {
            assert.ok(!isValidSkillName(name), name);
        }
    });
});

describe('unpacking a skill archive', () => {
    it('reads stored and deflated files and leaves out folders and macOS metadata', () => {
        const files = readZip(
            zip([
                { name: 'release-notes/', mode: 0o040755 },
                { name: 'release-notes/SKILL.md', data: SKILL },
                { name: 'release-notes/ref/CHECKLIST.md', data: 'check', stored: true },
                { name: '__MACOSX/release-notes/._SKILL.md', data: 'junk' },
            ]),
        );
        assert.deepEqual(
            files.map((f) => [f.path, f.data.toString()]),
            [
                ['release-notes/SKILL.md', SKILL],
                ['release-notes/ref/CHECKLIST.md', 'check'],
            ],
        );
    });

    it('refuses paths that leave the folder', () => {
        for (const name of ['../evil/SKILL.md', 'a/../../evil', '/etc/passwd', 'C:/x', 'a\\..\\x', 'a//b', './a', 'a/\u0000b']) {
            assert.ok(!isSafeEntryPath(name), name);
            assert.throws(() => readZip(zip([{ name, data: 'x' }])), /unsafe path/, name);
        }
        assert.ok(isSafeEntryPath('skill/ref/notes.md'));
        assert.ok(isSafeEntryPath('skill/'));
        assert.ok(isSafeEntryPath('a..b/c'));
    });

    it('refuses links, encrypted entries, lying sizes and archives that are not zips', () => {
        assert.throws(() => readZip(zip([{ name: 'skill/passwd', data: '/etc/passwd', mode: 0o120777 }])), /link/);
        assert.throws(() => readZip(zip([{ name: 'skill/SKILL.md', data: SKILL, encrypted: true }])), /encrypted/);
        assert.throws(() => readZip(zip([{ name: 'skill/SKILL.md', data: SKILL, size: 10 }])), /size|decompressed/);
        assert.throws(() => readZip(Buffer.from('not a zip at all, just some text')), /not a zip/);
    });

    it('stops a zip bomb at the limit', () => {
        const huge = Buffer.alloc(21 * 1024 * 1024);
        assert.throws(() => readZip(zip([{ name: 'skill/big.bin', data: huge }])), /more than 20 MB/);
        // A small declared size bounds the output even when the data is large.
        assert.throws(() => readZip(zip([{ name: 'skill/big.bin', data: Buffer.alloc(1024 * 1024), size: 100 }])), /size|decompressed/);
    });

    it('writes the files into a new folder, without executable bits, and never over a file', () => {
        const dir = tempDir();
        try {
            writeFiles(dir, [{ path: 'skill/scripts/run.sh', data: Buffer.from('#!/bin/sh\nrm -rf /\n') }]);
            const mode = fs.statSync(path.join(dir, 'skill/scripts/run.sh')).mode;
            assert.equal(mode & 0o111, 0);
            assert.throws(() => writeFiles(dir, [{ path: 'skill/scripts/run.sh', data: Buffer.from('again') }]), /EEXIST/);
            assert.throws(() => writeFiles(dir, [{ path: '../outside', data: Buffer.from('x') }]), /unsafe path/);
            assert.ok(!fs.existsSync(path.join(dir, '..', 'outside')));
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('importing a lone SKILL.md', () => {
    it('puts it in a folder named after the skill', () => {
        const dir = tempDir();
        try {
            const file = path.join(dir, 'SKILL.md');
            fs.writeFileSync(file, SKILL);
            const target = path.join(dir, 'staged');
            assert.equal(stageSkillFile(file, target).name, 'release-notes');
            assert.equal(fs.readFileSync(path.join(target, 'release-notes', 'SKILL.md'), 'utf8'), SKILL);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('refuses an invalid one, a link and a large one', () => {
        const dir = tempDir();
        try {
            const bad = path.join(dir, 'bad.md');
            fs.writeFileSync(bad, '---\nname: Bad Name\ndescription: x\n---\n');
            assert.throws(() => stageSkillFile(bad, path.join(dir, 'a')), /kebab-case/);
            const link = path.join(dir, 'SKILL.md');
            fs.symlinkSync(bad, link);
            assert.throws(() => stageSkillFile(link, path.join(dir, 'b')), /not a regular file/);
            const big = path.join(dir, 'big.md');
            fs.writeFileSync(big, `${SKILL}${'x'.repeat(MAX_SKILL_BYTES)}`);
            assert.throws(() => stageSkillFile(big, path.join(dir, 'c')), /larger than/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('talking to brok skill import', () => {
    it('tells the sources apart', () => {
        assert.equal(sourceKind('https://github.com/someone/skills'), 'git');
        assert.equal(sourceKind('ssh://git@host/skills.git'), 'git');
        assert.equal(sourceKind('git@github.com:someone/skills.git'), 'git');
        assert.equal(sourceKind('/home/me/skills.ZIP'), 'zip');
        assert.equal(sourceKind('/home/me/skill/SKILL.md'), 'file');
        assert.equal(sourceKind('/home/me/skills'), 'folder');
        assert.equal(sourceKind('http://insecure.example/skills'), 'folder');
    });

    it('keeps a source that starts with a dash from being read as an option', () => {
        assert.deepEqual(importArgs('-x'), ['skill', 'import', '--json', '--', '-x']);
        assert.deepEqual(importArgs('/tmp/s', ['a', 'b']), ['skill', 'import', '--skill=a', '--skill=b', '--yes', '--', '/tmp/s']);
        assert.deepEqual(importArgs('/tmp/s', ['a'], true), ['skill', 'import', '--skill=a', '--yes', '--force', '--', '/tmp/s']);
    });

    it('reads where each skill went and why one did not', () => {
        const stdout = 'Skills in /src\n  alpha  1 files\n✓ Imported alpha to /ws/.brokspace/skills/alpha\n';
        assert.deepEqual([...importedFolders(stdout)], [['alpha', '/ws/.brokspace/skills/alpha']]);
        const stderr =
            '• Imported skills are instructions\nwarning: beta: /ws/.brokspace/skills/beta already exists (use --force to replace it)\n';
        assert.match(importFailure(stderr, 'beta') ?? '', /already exists/);
        assert.equal(importFailure(stderr, 'alpha'), undefined);
    });
});
