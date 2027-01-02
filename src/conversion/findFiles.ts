// What a folder run looks at, and what it says about what was left out. No
// vscode import, so plain-Node tests cover it (scripts/find-files-test.mjs).

import * as fs from 'fs';
import * as path from 'path';
import { SUPPORTED_EXTENSIONS } from '../formats';
import { claimKey } from './outputPath';

/** Folders a search never enters, whatever is inside them. */
export const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.vscode-test']);

const SUPPORTED = new Set(SUPPORTED_EXTENSIONS.map(e => `.${e}`));

function isSupportedFile(filePath: string): boolean {
    return SUPPORTED.has(path.extname(filePath).toLowerCase());
}

export interface LeftOut {
    path: string;
    reason: string;
}

export interface FindResult {
    /** The supported files to convert, each one once. */
    files: string[];
    /** What was left out, and why. */
    left: LeftOut[];
    /** True when a target was a folder. */
    folder: boolean;
    /** True when the search was cancelled. */
    cancelled: boolean;
}

const UNREADABLE_FOLDER = 'This folder could not be read.';
const LINK_TO_FOLDER = 'This is a link to a folder. Select that folder itself to convert it.';
const UNREADABLE_FILE = 'This file could not be read.';
const UNSUPPORTED_FILE = 'This file type is not supported.';

/**
 * Expand targets to the files to convert. A folder gives its supported files;
 * Word's lock files (`~$plan.docx`) and the Mac's `._plan.pdf` are no documents
 * and are passed over without a word. Links to files are followed; links to
 * folders inside a folder are named, so no loop can start. A target that is
 * itself a link to a folder is followed, as the person selected it.
 */
export async function findFiles(targets: string[], isCancelled: () => boolean): Promise<FindResult> {
    const files: string[] = [];
    const left: LeftOut[] = [];
    const seen = new Map<string, string[]>();
    let folder = false;
    let cancelled = false;

    // Two names with the same key are one file only when they have the same path
    // or the disk says so: on a Mac disk that tells case apart, report.pdf and
    // Report.pdf are two.
    const claim = async (p: string): Promise<boolean> => {
        const key = claimKey(p);
        const paths = seen.get(key);
        if (!paths) { seen.set(key, [p]); return true; }
        if (paths.includes(p)) { return false; }
        const stat = await fs.promises.stat(p, { bigint: true }).catch(() => null);
        for (const other of paths) {
            const theirs = stat && await fs.promises.stat(other, { bigint: true }).catch(() => null);
            if (stat && theirs && stat.dev === theirs.dev && stat.ino === theirs.ino) { return false; }
        }
        paths.push(p);
        return true;
    };

    const leave = async (p: string, reason: string): Promise<void> => {
        if (await claim(p)) { left.push({ path: p, reason }); }
    };

    /** Walk one folder. Returns false when the search was cancelled. */
    async function walk(dir: string): Promise<boolean> {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => null);
        if (entries === null) {
            await leave(dir, UNREADABLE_FOLDER);
            return true;
        }
        for (const entry of entries) {
            if (isCancelled()) { cancelled = true; return false; }
            const full = path.join(dir, entry.name);
            if (entry.name.startsWith('~$') || entry.name.startsWith('._')) { continue; }
            let isDir = entry.isDirectory();
            let isFile = entry.isFile();
            if (entry.isSymbolicLink()) {
                const target = await fs.promises.stat(full).catch(() => null);
                if (target === null) {
                    // A link to nothing with a supported ending: named, so the person knows.
                    if (isSupportedFile(full)) { leave(full, UNREADABLE_FILE); }
                    continue;
                }
                isDir = target.isDirectory();
                isFile = target.isFile();
            }
            if (isDir) {
                // Tool folders and hidden ones are passed over without a word, as links too.
                if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) { continue; }
                if (entry.isSymbolicLink()) {
                    await leave(full, LINK_TO_FOLDER);
                } else if (!await walk(full)) {
                    return false;
                }
            } else if (isFile && isSupportedFile(full) && await claim(full)) {
                files.push(full);
            }
            // Unsupported files inside a folder are not named, nor is a pipe: reading one would never end.
        }
        return true;
    }

    for (const target of targets) {
        if (isCancelled()) { cancelled = true; break; }
        const stat = await fs.promises.stat(target).catch(() => null);
        if (stat?.isDirectory()) {
            folder = true;
            if (!await walk(target)) { break; }
        } else if (targets.length === 1) {
            // One selected file is always passed on, so that the conversion gives its own error.
            if (await claim(target)) { files.push(target); }
        } else if (stat === null) {
            await leave(target, UNREADABLE_FILE);
        } else if (isSupportedFile(target)) {
            if (await claim(target)) { files.push(target); }
        } else {
            await leave(target, UNSUPPORTED_FILE);
        }
    }
    // A cancel while the last folder is read counts too.
    if (isCancelled()) { cancelled = true; }
    return { files, left, folder, cancelled };
}
