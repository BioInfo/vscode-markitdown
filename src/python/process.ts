// Child-process runner with real timeouts, cancellation and process-tree kill.
// No vscode import, so plain-Node tests exercise it directly.
import { spawn } from 'child_process';
import * as path from 'path';

export interface ProcessResult {
    /** Exit code; -1 when the process was killed by a signal (crash, OOM). */
    exitCode: number;
    signal: string | null;
    stdout: string;
    stderr: string;
}

export interface RunOptions {
    timeoutMs: number;
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    /** Called with each chunk of stdout/stderr as it arrives. */
    onOutput?: (chunk: string) => void;
    signal?: AbortSignal;
}

export class ProcessTimeoutError extends Error {
    constructor(public readonly command: string, timeoutMs: number) {
        super(`${command} did not finish within ${Math.round(timeoutMs / 1000)}s`);
        this.name = 'ProcessTimeoutError';
    }
}

export class ProcessCancelledError extends Error {
    constructor() {
        super('Cancelled');
        this.name = 'ProcessCancelledError';
    }
}

const MAX_OUTPUT = 10 * 1024 * 1024; // per stream

/** The longest delay a Node timer can hold; a larger limit is no limit at all. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** Children still running, so deactivate can stop them (they run in their own process group). */
const active = new Set<number>();

/** Runs still in flight, each with the way to answer it when the module closes. */
const waiting = new Set<() => void>();

/** Set by killAllChildren(): nothing runs until allowChildren() opens the module again. */
let closed = false;

/**
 * Kill every child this module started that is still running and answer each
 * one with ProcessCancelledError. Call on extension deactivate: after this,
 * runProcess answers with ProcessCancelledError without starting anything.
 */
export function killAllChildren(): void {
    closed = true;
    for (const pid of active) {
        killTree(pid, true);
    }
    active.clear();
    const answers = [...waiting];
    waiting.clear();
    for (const answer of answers) {
        answer();
    }
}

/** Open the module again after killAllChildren(): activate() calls this first. */
export function allowChildren(): void {
    closed = false;
}

const KILL_GRACE_MS = 5000; // the hard kill comes after this
const ANSWER_MS = 6000; // and the answer comes in any case after this

/** Kill the process and everything it started (pip spawns its own children). */
function killTree(pid: number | undefined, hard: boolean): void {
    if (pid === undefined) { return; }
    if (process.platform === 'win32') {
        // taskkill /T walks the tree; /F forces. When it cannot be started
        // (a missing SystemRoot, say), the process itself is signalled.
        const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
        const killer = spawn(taskkill, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        killer.on('error', () => {
            try { process.kill(pid, hard ? 'SIGKILL' : 'SIGTERM'); } catch { /* already gone */ }
        });
        return;
    }
    try {
        process.kill(-pid, hard ? 'SIGKILL' : 'SIGTERM'); // negative pid = the process group
    } catch {
        try { process.kill(pid, hard ? 'SIGKILL' : 'SIGTERM'); } catch { /* already gone */ }
    }
}

export function runProcess(command: string, args: string[], opts: RunOptions): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
        if (closed || opts.signal?.aborted) {
            reject(new ProcessCancelledError());
            return;
        }
        const child = spawn(command, args, {
            stdio: ['ignore', 'pipe', 'pipe'],
            env: opts.env,
            cwd: opts.cwd,
            windowsHide: true,
            // Own process group on POSIX so killTree can take the children too.
            detached: process.platform !== 'win32',
        });

        if (child.pid !== undefined) { active.add(child.pid); }
        let stdout = '';
        let stderr = '';
        let exited = false;
        let settled = false;
        /** Why the run was asked to stop; the answer comes when it HAS stopped. */
        let stopError: Error | null = null;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const stdoutDecoder = new TextDecoder('utf-8');
        const stderrDecoder = new TextDecoder('utf-8');

        const finish = (fn: () => void) => {
            if (settled) { return; }
            settled = true;
            for (const t of timers) { clearTimeout(t); }
            waiting.delete(onClosed);
            opts.signal?.removeEventListener('abort', onAbort);
            fn();
        };

        /** The answer when the module closes: killAllChildren() calls this. */
        const onClosed = () => finish(() => reject(new ProcessCancelledError()));
        waiting.add(onClosed);

        /** Remember why, ask the program to end, and answer when it has ended. */
        const stop = (error: Error) => {
            if (stopError) { return; }
            stopError = error;
            killTree(child.pid, false);
            timers.push(setTimeout(() => { if (!exited) { killTree(child.pid, true); } }, KILL_GRACE_MS));
            timers.push(setTimeout(() => { finish(() => reject(error)); }, ANSWER_MS));
        };

        const timeoutMs = Math.min(opts.timeoutMs, MAX_TIMEOUT_MS);
        const timer = setTimeout(() => {
            stop(new ProcessTimeoutError([command, ...args.slice(0, 2)].join(' '), timeoutMs));
        }, timeoutMs);
        timers.push(timer);

        const onAbort = () => stop(new ProcessCancelledError());
        opts.signal?.addEventListener('abort', onAbort);

        const collect = (decoder: TextDecoder, append: (s: string) => void) => (data: Buffer) => {
            const text = decoder.decode(data, { stream: true });
            append(text);
            opts.onOutput?.(text);
        };
        child.stdout?.on('data', collect(stdoutDecoder, s => {
            if (stdout.length + s.length > MAX_OUTPUT) { stop(new Error('Process output exceeded 10MB')); return; }
            stdout += s;
        }));
        child.stderr?.on('data', collect(stderrDecoder, s => {
            if (stderr.length + s.length > MAX_OUTPUT) { stop(new Error('Process output exceeded 10MB')); return; }
            stderr += s;
        }));

        const forget = () => { if (child.pid !== undefined) { active.delete(child.pid); } };
        child.on('error', (err) => {
            exited = true;
            forget();
            finish(() => reject(stopError ?? err));
        });
        child.on('close', (code, signal) => {
            exited = true;
            forget();
            finish(() => {
                if (stopError) { reject(stopError); return; }
                resolve({ exitCode: code ?? -1, signal: signal ?? null, stdout, stderr });
            });
        });
    });
}
