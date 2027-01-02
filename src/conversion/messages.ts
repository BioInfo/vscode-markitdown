// What a person reads after a conversion. No vscode import, so plain-Node tests cover it.

import * as path from 'path';

export interface Announcement {
    text: string;
    /** Something is missing or was guessed. */
    warn: boolean;
    /** The rest is in the output channel. */
    details: boolean;
}

export interface BatchResult {
    /** One entry for each file that was written. */
    converted: Array<{ input: string; output: string; warnings: string[] }>;
    /** Files without text: nothing was written, and that is no failure. */
    nothing: Array<{ input: string; warnings: string[] }>;
    failed: Array<{ input: string; error: string }>;
    /** Files not reached, because the person cancelled or because of `stopped`. */
    skipped: number;
    /** Why the run ended early by itself. */
    stopped?: string;
    /** Paths the search left out, and why: an unreadable folder, a link, a wrong type. */
    left?: Array<{ path: string; reason: string }>;
}

const MAX_IN_NOTIFICATION = 2;

/** The notification after one file. outputName is null when nothing was written. */
export function announce(inputName: string, outputName: string | null, warnings: string[]): Announcement {
    const start = outputName === null ? `No Markdown file was written for ${inputName}` : `Converted to ${outputName}`;
    if (warnings.length === 0) {
        return { text: start, warn: outputName === null, details: false };
    }
    const details = warnings.length > MAX_IN_NOTIFICATION;
    return {
        text: details ? `${start}. There are ${warnings.length} notes about what is missing or was guessed.` : `${start}. ${warnings.join(' ')}`,
        warn: true,
        details,
    };
}

export function summarize(result: BatchResult): Announcement {
    const noted = result.converted.filter(f => f.warnings.length > 0).length;
    const parts = [`${result.converted.length} converted`];
    if (noted) { parts.push(`${noted} of them with notes about what is missing or was guessed`); }
    if (result.nothing.length) { parts.push(`${result.nothing.length} with nothing to convert`); }
    if (result.failed.length) { parts.push(`${result.failed.length} failed`); }
    if (result.skipped) { parts.push(`${result.skipped} skipped${result.stopped ? '' : ' (cancelled)'}`); }
    const left = result.left ?? [];
    if (left.length) { parts.push(`${left.length} left out`); }
    const warn = noted + result.nothing.length + result.failed.length + left.length > 0;
    return { text: `MarkItDown: ${parts.join(', ')}${result.stopped ? `. ${result.stopped}` : ''}`, warn, details: warn };
}

/** Every file of a folder run, for the output channel: input -> output, with its notes under it. */
export function listFiles(result: BatchResult): string {
    const notes = (warnings: string[]) => warnings.map(w => `    ${w}`);
    return [
        ...result.converted.flatMap(f => [`  ${f.input} -> ${f.output}`, ...notes(f.warnings)]),
        ...result.nothing.flatMap(f => [`  ${f.input} -> nothing to convert`, ...notes(f.warnings)]),
        ...result.failed.flatMap(f => [`  ${f.input} -> failed`, ...notes([f.error])]),
        ...(result.left ?? []).flatMap(l => [`  ${l.path} -> left out`, ...notes([l.reason])]),
    ].join('\n');
}

/** The question before a large run: how many files, and how many of each type, the most first. */
export function question(files: string[]): string {
    const counts = new Map<string, number>();
    for (const file of files) {
        const type = path.extname(file).replace(/^\./, '').toUpperCase();
        counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const kinds = sorted.map(([type, count]) => `${count} ${type}`).join(', ');
    return `Convert ${files.length} files to Markdown? ${kinds}.`;
}

/** Python's own messages, cut to the end that matters: some PDFs cause thousands of lines. */
export function trimOutput(stderr: string, maxLines = 20, maxChars = 2000): string {
    const lines = stderr.split(/\r?\n/).map(l => l.trimEnd()).filter(l => l !== '');
    let kept = lines.slice(-maxLines).join('\n');
    if (kept.length > maxChars) { kept = `…${kept.slice(-maxChars)}`; }
    const left = lines.length - maxLines;
    return left > 0 ? `(${left} lines before this are left out)\n${kept}` : kept;
}
