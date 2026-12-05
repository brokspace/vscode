// Brokspace for VS Code. SPDX-License-Identifier: MIT

/**
 * Importing Agent Skills (a folder with a `SKILL.md`). brok does the import
 * (`brok skill import`): it finds the skills, validates them, refuses links and
 * large skills, and copies them into `.brokspace/skills/`. This module only
 * gets a `.zip` or a lone `SKILL.md` into a folder brok can read, and checks a
 * `SKILL.md` the way brok does (crates/brok-skills/src/skill.rs) so a bad one
 * is refused before anything is written. Nothing here runs what it reads.
 * No `vscode` imports here.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

/** brok's limits for one skill (crates/brok-skills/src/import.rs). */
export const MAX_SKILL_FILES = 200;
export const MAX_SKILL_BYTES = 2 * 1024 * 1024;
/** Limits for an archive, which may hold several skills. */
export const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;
export const MAX_ARCHIVE_FILES = 1000;
export const MAX_EXTRACTED_BYTES = 20 * 1024 * 1024;

/** The frontmatter of a valid `SKILL.md`. */
export interface SkillHeader {
    name: string;
    description: string;
    userInvoked: boolean;
}

/** One skill `brok skill import --json` found. */
export interface ImportCandidate {
    name: string;
    description: string;
    user_invoked: boolean;
    /** The folder, relative to the source. */
    location: string;
    files: number;
    bytes: number;
    /** A workspace skill of that name exists. */
    exists: boolean;
}

/** What `brok skill import <source> --json` prints. */
export interface ImportScan {
    skills: ImportCandidate[];
    rejected: { location: string; reason: string }[];
    skill_shard: boolean;
}

/** Whether `name` is lowercase kebab-case of 1 to 64 characters, as brok requires. */
export function isValidSkillName(name: string): boolean {
    return name.length >= 1 && name.length <= 64 && /^[a-z][a-z0-9-]*$/.test(name) && !name.endsWith('-');
}

/**
 * Reads the frontmatter of a `SKILL.md` and checks it as brok does: a `---`
 * block first, a kebab-case `name` (equal to `folder` when given) and a
 * description. Throws with the reason otherwise.
 */
export function parseSkillHeader(text: string, folder?: string): SkillHeader {
    const body = text.replace(/^﻿/, '');
    const rest = body.startsWith('---\n') ? body.slice(4) : body.startsWith('---\r\n') ? body.slice(5) : undefined;
    if (rest === undefined) {
        throw new Error('SKILL.md must start with a `---` YAML frontmatter block');
    }
    const end = rest.indexOf('\n---');
    if (end < 0) {
        throw new Error('unterminated frontmatter (missing closing `---`)');
    }
    const fields = yamlFields(rest.slice(0, end));
    const name = fields.get('name');
    const description = fields.get('description');
    if (name === undefined || description === undefined) {
        throw new Error(`invalid SKILL.md frontmatter: missing field \`${name === undefined ? 'name' : 'description'}\``);
    }
    if (!isValidSkillName(name)) {
        throw new Error(`skill name \`${name}\` must be lowercase kebab-case`);
    }
    if (folder !== undefined && name !== folder) {
        throw new Error(`skill name \`${name}\` must match its folder \`${folder}\``);
    }
    if (!description.trim()) {
        throw new Error(`skill \`${name}\` has an empty description`);
    }
    return { name, description: description.trim(), userInvoked: fields.get('disable-model-invocation') === 'true' };
}

/**
 * The top-level scalar fields of a YAML block: plain, quoted, and `|` or `>`
 * block scalars. Enough for a skill's frontmatter; brok checks the rest.
 */
function yamlFields(yaml: string): Map<string, string> {
    const fields = new Map<string, string>();
    const lines = yaml.split(/\r?\n/).map((line) => line.replace(/\r$/, ''));
    for (let i = 0; i < lines.length; i++) {
        const match = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(lines[i] ?? '');
        if (!match?.[1]) {
            continue;
        }
        const value = (match[2] ?? '').trim();
        // A comment follows a quoted value, or a space in a plain one.
        const raw = (/^"(?:[^"\\]|\\.)*"|^'(?:[^']|'')*'/.exec(value)?.[0] ?? value.replace(/\s+#.*$/, '')).trim();
        if (/^[|>][+-]?$/.test(raw)) {
            const block: string[] = [];
            while (i + 1 < lines.length && /^(\s+|$)/.test(lines[i + 1] ?? '')) {
                block.push((lines[++i] ?? '').trim());
            }
            fields.set(match[1], raw.startsWith('|') ? block.join('\n') : block.filter(Boolean).join(' '));
        } else if (/^"(?:[^"\\]|\\.)*"$/.test(raw)) {
            fields.set(match[1], JSON.parse(raw) as string);
        } else if (/^'(?:[^']|'')*'$/.test(raw)) {
            fields.set(match[1], raw.slice(1, -1).replace(/''/g, "'"));
        } else {
            fields.set(match[1], raw);
        }
    }
    return fields;
}

/**
 * Whether `name`, a path inside an archive, stays inside the folder it is
 * extracted to: relative, `/`-separated, without `..`, drive letters or
 * control characters.
 */
export function isSafeEntryPath(name: string): boolean {
    if (!name || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name) || hasControl(name)) {
        return false;
    }
    const parts = name.replace(/\/$/, '').split('/');
    return parts.every((part) => part !== '' && part !== '.' && part !== '..');
}

function hasControl(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) < 0x20 || text.charCodeAt(i) === 0x7f) {
            return true;
        }
    }
    return false;
}

/** A file of a zip archive. */
export interface ZipFile {
    path: string;
    data: Buffer;
}

/**
 * The files of a zip archive, refused as a whole when one entry would leave the
 * folder it is extracted to, is a link, is encrypted or uses an unknown
 * compression, or when the archive is larger than the limits. Folders and
 * macOS `__MACOSX/` metadata are left out.
 */
export function readZip(archive: Buffer): ZipFile[] {
    if (archive.length > MAX_ARCHIVE_BYTES) {
        throw new Error(`the archive is larger than ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB`);
    }
    const end = findEndOfCentralDirectory(archive);
    const count = archive.readUInt16LE(end + 10);
    const size = archive.readUInt32LE(end + 12);
    let offset = archive.readUInt32LE(end + 16);
    if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
        throw new Error('ZIP64 archives are not supported');
    }
    if (count > MAX_ARCHIVE_FILES) {
        throw new Error(`the archive has more than ${MAX_ARCHIVE_FILES} entries`);
    }
    const files: ZipFile[] = [];
    let total = 0;
    for (let index = 0; index < count; index++) {
        if (offset + 46 > archive.length || archive.readUInt32LE(offset) !== 0x02014b50) {
            throw new Error('not a valid zip archive (central directory)');
        }
        const madeBy = archive.readUInt16LE(offset + 4);
        const flags = archive.readUInt16LE(offset + 8);
        const method = archive.readUInt16LE(offset + 10);
        const compressed = archive.readUInt32LE(offset + 20);
        const uncompressed = archive.readUInt32LE(offset + 24);
        const nameLength = archive.readUInt16LE(offset + 28);
        const extraLength = archive.readUInt16LE(offset + 30);
        const commentLength = archive.readUInt16LE(offset + 32);
        const attributes = archive.readUInt32LE(offset + 38);
        const local = archive.readUInt32LE(offset + 42);
        const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
        offset += 46 + nameLength + extraLength + commentLength;

        if (!isSafeEntryPath(name)) {
            throw new Error(`unsafe path in the archive: ${JSON.stringify(name)}`);
        }
        const mode = attributes >>> 16;
        // Made on Unix (3) or macOS (19) with the file type of a link.
        if ([3, 19].includes(madeBy >>> 8) && (mode & 0o170000) === 0o120000) {
            throw new Error(`the archive contains a link (${name}): links are never followed`);
        }
        if (flags & 0x1) {
            throw new Error(`${name} is encrypted`);
        }
        if (name.endsWith('/') || name === '__MACOSX' || name.startsWith('__MACOSX/')) {
            continue;
        }
        if (method !== 0 && method !== 8) {
            throw new Error(`${name} uses an unsupported compression method (${method})`);
        }
        total += uncompressed;
        if (total > MAX_EXTRACTED_BYTES) {
            throw new Error(`the archive holds more than ${MAX_EXTRACTED_BYTES / 1024 / 1024} MB`);
        }
        if (local + 30 > archive.length || archive.readUInt32LE(local) !== 0x04034b50) {
            throw new Error('not a valid zip archive (local header)');
        }
        const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
        if (start + compressed > archive.length) {
            throw new Error(`${name} is cut short`);
        }
        const raw = archive.subarray(start, start + compressed);
        let data: Buffer;
        try {
            // The declared size bounds the output, so a zip bomb stops there.
            data = method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw, { maxOutputLength: Math.max(uncompressed, 1) });
        } catch {
            throw new Error(`${name} cannot be decompressed`);
        }
        if (data.length !== uncompressed) {
            throw new Error(`${name} does not have the size the archive declares`);
        }
        files.push({ path: name, data });
    }
    return files;
}

function findEndOfCentralDirectory(archive: Buffer): number {
    // The record is 22 bytes, followed by a comment of up to 64 KB.
    for (let at = archive.length - 22; at >= Math.max(0, archive.length - 22 - 0xffff); at--) {
        if (archive.readUInt32LE(at) === 0x06054b50) {
            return at;
        }
    }
    throw new Error('not a zip archive');
}

/**
 * Writes `files` below `folder`, which must be new and empty. Never replaces a
 * file, never sets an executable bit, and checks again that each path stays
 * inside `folder`.
 */
export function writeFiles(folder: string, files: ZipFile[]): void {
    const root = path.resolve(folder);
    for (const file of files) {
        const target = path.resolve(root, ...file.path.split('/'));
        if (!target.startsWith(root + path.sep)) {
            throw new Error(`unsafe path in the archive: ${JSON.stringify(file.path)}`);
        }
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
        fs.writeFileSync(target, file.data, { flag: 'wx', mode: 0o644 });
    }
}

/**
 * Puts a lone `SKILL.md` into `<folder>/<name>/SKILL.md`, the shape brok
 * imports, after checking it. Returns its header. Links and large files are
 * refused.
 */
export function stageSkillFile(file: string, folder: string): SkillHeader {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(`${path.basename(file)} is not a regular file`);
    }
    if (stat.size > MAX_SKILL_BYTES) {
        throw new Error(`${path.basename(file)} is larger than ${MAX_SKILL_BYTES / 1024 / 1024} MB`);
    }
    const header = parseSkillHeader(fs.readFileSync(file, 'utf8'));
    fs.mkdirSync(path.join(folder, header.name), { recursive: true });
    fs.copyFileSync(file, path.join(folder, header.name, 'SKILL.md'), fs.constants.COPYFILE_EXCL);
    return header;
}

/** The kind of source the user gave: a git URL as brok accepts it, a zip, a `SKILL.md`, or a folder. */
export function sourceKind(source: string): 'git' | 'zip' | 'file' | 'folder' {
    if (/^(https:\/\/|ssh:\/\/|git@[^\s:]+:)\S+$/.test(source)) {
        return 'git';
    }
    if (/\.zip$/i.test(source)) {
        return 'zip';
    }
    if (path.basename(source) === 'SKILL.md') {
        return 'file';
    }
    return 'folder';
}

/** The arguments of `brok skill import`: listing what `source` holds, or importing `names`. */
export function importArgs(source: string, names?: string[], replace = false): string[] {
    if (!names) {
        return ['skill', 'import', '--json', '--', source];
    }
    return ['skill', 'import', ...names.map((name) => `--skill=${name}`), '--yes', ...(replace ? ['--force'] : []), '--', source];
}

/** Where brok says it put each skill: its `Imported <name> to <folder>` lines. */
export function importedFolders(stdout: string): Map<string, string> {
    const folders = new Map<string, string>();
    for (const match of stdout.matchAll(/Imported ([a-z0-9-]+) to (.+?)\s*$/gm)) {
        if (match[1] && match[2]) {
            folders.set(match[1], match[2]);
        }
    }
    return folders;
}

/** Why brok did not import `name`: its `warning: <name>: ...` line. */
export function importFailure(stderr: string, name: string): string | undefined {
    const prefix = `${name}: `;
    for (const line of stderr.split(/\r?\n/)) {
        const text = line.replace(/^warning:\s*/, '').trim();
        if (text.startsWith(prefix)) {
            return text.slice(prefix.length);
        }
    }
    return undefined;
}
