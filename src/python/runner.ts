// How python/markitdown_runner.py is called and how its answer is read, the same for an installed Python and for ours.
// `vscode` only as a type, so plain-Node tests reach it.
import type * as vscode from 'vscode';
import { ConversionError } from '../utils/errorCategory';
import { ProcessResult } from './process';

export interface ConversionOptions {
    keepDataUris: boolean;
    transcribeAudio: boolean;
    pdfWithMarkitdown: boolean;
    pdfHeaders: boolean;
    /** Fail instead of replacing an existing output file. */
    noClobber: boolean;
    timeoutMs: number;
    token?: vscode.CancellationToken;
    /** The name of the unfinished file beside the output, so that it can be removed when the runner was killed. */
    part?: string;
    /** A word for the notification about what takes time. */
    note?: (message: string) => void;
}

export interface ConversionResult {
    /** Number of (trimmed) characters written to the output file. */
    chars: number;
    /** Finished sentences about what is missing or was guessed. */
    warnings: string[];
    /** What Python and its libraries printed beside the result. */
    stderr: string;
}

export function convertArgs(inputPath: string, outputPath: string, opts: ConversionOptions): string[] {
    const args = ['convert'];
    if (opts.keepDataUris) { args.push('--keep-data-uris'); }
    if (opts.transcribeAudio) { args.push('--transcribe'); }
    if (opts.pdfWithMarkitdown) { args.push('--pdf-markitdown'); }
    if (!opts.pdfHeaders) { args.push('--pdf-drop-headers'); }
    if (opts.noClobber) { args.push('--no-clobber'); }
    if (opts.part) { args.push(`--part=${opts.part}`); }
    // Paths go as argv to a process (no shell): no injection surface.
    return [...args, inputPath, outputPath];
}

export function resultLine(result: ProcessResult): string | undefined {
    return result.stdout.split(/\r?\n/).reverse().find(l => l.startsWith('RESULT:'));
}

/** What the result line says. A failure is thrown as a ConversionError. */
export function readLine(line: string, stderr: string): ConversionResult {
    const parsed = JSON.parse(line.slice('RESULT:'.length)) as
        { ok: boolean; chars?: number; warnings?: string[]; error_type?: string; error?: string };
    if (!parsed.ok) { throw new ConversionError(parsed.error ?? 'Conversion failed', parsed.error_type ?? 'error'); }
    return { chars: parsed.chars ?? 0, warnings: parsed.warnings ?? [], stderr };
}

export function howItEnded(result: ProcessResult): string {
    return result.exitCode === -1 ? `it was killed (${result.signal ?? 'signal'})` : `exit code ${result.exitCode}`;
}

export function withoutResult(result: ProcessResult): Error {
    return new Error(`The converter stopped without a result (${howItEnded(result)}). See the MarkItDown output channel.`);
}

export function stoppedAfter(timeoutMs: number): Error {
    return new Error(`Stopped after ${Math.round(timeoutMs / 1000)}s. ` +
        'For very large files, raise "markitdown.conversionTimeoutSeconds".');
}

/** Bridge a VS Code cancellation token to an AbortSignal. Call dispose() when done. */
export function toAbortSignal(token?: vscode.CancellationToken): { signal?: AbortSignal; dispose: () => void } {
    if (!token) { return { dispose: () => undefined }; }
    const controller = new AbortController();
    if (token.isCancellationRequested) {
        controller.abort();
        return { signal: controller.signal, dispose: () => undefined };
    }
    const listener = token.onCancellationRequested(() => controller.abort());
    return { signal: controller.signal, dispose: () => listener.dispose() };
}
