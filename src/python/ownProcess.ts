// The process of our own that converts, kept between files. One process starts with the
// first file and stays for the next ones; it never outlives VS Code, never grows without
// end, and Cancel ends it at once. No vscode import, so the tests in plain Node reach it.
import { fork, ChildProcess } from 'child_process';
import * as os from 'os';
import { ProcessResult, ProcessCancelledError, ProcessTimeoutError } from './process';

/** It ended, or said nothing, before it could take a job. */
export class StartError extends Error {}

export interface OwnProcessOptions {
    /** The .mjs file the process runs. */
    entry: string;
    /** Added to the new environment the process gets. */
    env?: Record<string, string>;
    /** Without work for so long, the process ends. */
    idleMs: number;
    /** After a file with more memory than this, the process ends; the next file starts a new one. */
    restartAboveBytes: number;
}

/** A call of run(): waits for its turn, then for the answer. */
interface Job {
    id: number;
    args: string[];
    timeoutMs: number;
    signal?: AbortSignal;
    onSent?: () => void;
    onAbort: () => void;
    done: boolean;
    resolve: (result: ProcessResult) => void;
    reject: (error: Error) => void;
}

/** The longest delay a Node timer can hold; a larger limit is no limit at all. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** The start of the process has a limit of its own. */
const START_TIMEOUT_MS = 120000;

/** A killed process can hang on a network drive that is gone. After this we answer without its end, as runProcess does. */
const END_LIMIT_MS = 6000;

/** What we keep of what it wrote to stderr: at most the last this many characters. */
const STDERR_LIMIT = 10000;

export class OwnProcess {
    private readonly options: OwnProcessOptions;

    /** The process now, or null when none is up. It starts with the first run, never before. */
    private child: ChildProcess | null = null;
    /** True once the process has sent { ready: true } and can take a job. */
    private ready = false;
    /** The job the process runs now; one job at a time, in the order of the calls. */
    private current: Job | null = null;
    /** Jobs waiting for the process. */
    private queue: Job[] = [];

    /** What it wrote since the start, before { ready: true }; only then does it end with a reason. */
    private earlyStderr = '';
    /** What it wrote to stdout and stderr during the current job. */
    private jobStdout = '';
    private jobStderr = '';

    /** Why we asked the process to end; the answer comes when it HAS ended. */
    private stopError: Error | null = null;

    private jobTimer: ReturnType<typeof setTimeout> | null = null;
    private startTimer: ReturnType<typeof setTimeout> | null = null;
    private idleTimer: ReturnType<typeof setTimeout> | null = null;

    private disposed = false;
    private nextId = 1;

    constructor(options: OwnProcessOptions) {
        this.options = options;
    }

    /** A process is there and takes jobs. */
    get isUp(): boolean { return this.ready; }

    /** One conversion: the args of the job, its time limit, and a way to cancel it. */
    run(args: string[], options: { timeoutMs: number; signal?: AbortSignal; onSent?: () => void }): Promise<ProcessResult> {
        if (this.disposed || options.signal?.aborted) {
            return Promise.reject(new ProcessCancelledError());
        }
        return new Promise<ProcessResult>((resolve, reject) => {
            const job: Job = {
                id: this.nextId++,
                args,
                timeoutMs: options.timeoutMs,
                signal: options.signal,
                onSent: options.onSent,
                onAbort: () => this.onAbort(job),
                done: false,
                resolve,
                reject,
            };
            options.signal?.addEventListener('abort', job.onAbort);
            this.queue.push(job);
            this.pump();
        });
    }

    /** Ends the process and every job; after this, each later run answers with ProcessCancelledError. */
    dispose(): void {
        this.disposed = true;
        this.clearTimers();
        const jobs = this.current ? [this.current, ...this.queue] : [...this.queue];
        this.current = null;
        this.queue = [];
        const child = this.child;
        this.child = null;
        this.ready = false;
        for (const job of jobs) {
            this.settle(job, new ProcessCancelledError());
        }
        if (child) {
            try { child.kill('SIGKILL'); } catch { /* already gone */ }
        }
    }

    /** Gives the process the next job, or starts one when none is up. */
    private pump(): void {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
        if (this.disposed) { return; }
        if (!this.child && this.queue.length > 0) {
            this.start();
        }
        if (this.child && this.ready && !this.current && this.queue.length > 0) {
            this.dispatch(this.queue.shift()!);
        } else if (!this.current && this.child && this.queue.length === 0) {
            this.armIdle();
        }
    }

    /** Forks process.execPath — VS Code's own program — with a new environment. */
    private start(): void {
        // Our number, because the process can't ask for it in time: when VS Code has just ended, its parent is another one.
        const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1', MARKITDOWN_PARENT: String(process.pid) };
        for (const name of ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) {
            const value = process.env[name];
            if (value !== undefined) { env[name] = value; }
        }
        Object.assign(env, this.options.env);

        this.earlyStderr = '';
        this.jobStdout = '';
        this.jobStderr = '';
        this.stopError = null;

        // stdout and stderr are ours to read (the last words of stderr answer a job that ends);
        // the ipc channel carries the jobs and the answers.
        const child = fork(this.options.entry, [], { env, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
        this.child = child;
        this.ready = false;

        // The editor goes first on a computer with few cores. When the system refuses, it goes on without.
        if (child.pid !== undefined) {
            try {
                os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
            } catch { /* the system refuses; we go on without */ }
        }

        // Only the events of the child now count: a late event of a child we already ended must not touch the new one.
        const mine = () => this.child === child;
        child.on('message', (msg) => { if (mine()) { this.onMessage(msg); } });
        child.on('error', (err) => { if (mine()) { this.onExit(null, null, err); } });
        // The answer comes on close, after stdio has drained, so the last words of stderr are there.
        child.on('close', (code, signal) => { if (mine()) { this.onExit(code, signal, null); } });

        // It writes to stderr from the first moment; we keep the last STDERR_LIMIT characters.
        child.stderr?.on('data', (data: Buffer) => {
            if (!mine()) { return; }
            const text = data.toString();
            this.earlyStderr += text;
            if (this.earlyStderr.length > STDERR_LIMIT) {
                this.earlyStderr = this.earlyStderr.slice(-STDERR_LIMIT);
            }
            if (this.current) {
                this.jobStderr += text;
                if (this.jobStderr.length > STDERR_LIMIT) {
                    this.jobStderr = this.jobStderr.slice(-STDERR_LIMIT);
                }
            }
        });
        child.stdout?.on('data', (data: Buffer) => {
            if (mine() && this.current) { this.jobStdout += data.toString(); }
        });

        this.startTimer = setTimeout(() => {
            this.stop(new StartError(`The converter did not start within ${START_TIMEOUT_MS / 1000}s`));
        }, START_TIMEOUT_MS);
    }

    /** Sends the job; its time limit counts from this moment, not from the call. */
    private dispatch(job: Job): void {
        this.current = job;
        this.jobStdout = '';
        this.jobStderr = '';
        this.jobTimer = setTimeout(() => {
            this.stop(new ProcessTimeoutError([this.options.entry, ...job.args.slice(0, 2)].join(' '), job.timeoutMs));
        }, Math.min(job.timeoutMs, MAX_TIMEOUT_MS));
        this.child!.send({ id: job.id, args: job.args });
        job.onSent?.();
    }

    private onMessage(msg: any): void {
        // A process we have killed can have answered just before: its end is the answer, and the next job waits for a new one.
        if (!this.child || this.stopError) { return; }
        if (msg && msg.ready === true && !this.ready) {
            this.ready = true;
            if (this.startTimer) {
                clearTimeout(this.startTimer);
                this.startTimer = null;
            }
            this.pump();
            return;
        }
        const job = this.current;
        if (job && msg && msg.id === job.id) {
            const result: ProcessResult = {
                exitCode: typeof msg.exitCode === 'number' ? msg.exitCode : 0,
                signal: typeof msg.signal === 'string' ? msg.signal : null,
                stdout: typeof msg.stdout === 'string' ? msg.stdout : '',
                stderr: typeof msg.stderr === 'string' ? msg.stderr : '',
            };
            this.settle(job, null, result);
            this.current = null;
            // With more memory than the mark, the process ends; only the next job starts a new one.
            if (typeof msg.memory === 'number' && msg.memory > this.options.restartAboveBytes) {
                this.endProcess();
            }
            this.pump();
        }
    }

    /** Remember why, and kill it with SIGKILL, because it is blocked while it converts and hears nothing. */
    private stop(error: Error): void {
        if (this.stopError) { return; }
        this.stopError = error;
        const child = this.child;
        if (child) {
            try { child.kill('SIGKILL'); } catch { /* already gone */ }
            setTimeout(() => { if (this.child === child) { this.onExit(null, null, null); } }, END_LIMIT_MS).unref();
        }
    }

    /** A cancelled job that still waits only leaves the queue; the running one goes on. */
    private onAbort(job: Job): void {
        if (job.done) { return; }
        if (job === this.current) {
            this.stop(new ProcessCancelledError());
            return;
        }
        const at = this.queue.indexOf(job);
        if (at >= 0) { this.queue.splice(at, 1); }
        this.settle(job, new ProcessCancelledError());
    }

    /** The process ended: answer, then let the queued jobs get a new one. */
    private onExit(code: number | null, signal: NodeJS.Signals | null, err: Error | null): void {
        if (!this.child) { return; } // already answered or disposed
        if (err) { try { this.child.kill('SIGKILL'); } catch { /* already gone */ } } // an error is not always its end
        const wasReady = this.ready;
        this.child = null;
        this.ready = false;
        this.clearTimers();

        const job = this.current ?? (wasReady ? null : this.queue.shift() ?? null);
        this.current = null;
        if (job) {
            if (this.stopError) {
                // Cancel and the time limit: the answer comes when it HAS ended.
                this.settle(job, this.stopError);
            } else if (wasReady) {
                // It ended during a job: answer as runProcess does, with what it had written to stderr.
                this.settle(job, null, {
                    exitCode: err ? -1 : (code ?? -1),
                    signal: err ? null : (signal ?? null),
                    stdout: this.jobStdout,
                    stderr: this.jobStderr || this.earlyStderr,
                });
            } else {
                // It ended before { ready: true }: reject with an Error that holds what it wrote.
                this.settle(job, new StartError(this.earlyStderr || err?.message || `The process ended before it was ready (code ${code ?? 'unknown'}, signal ${signal ?? 'none'})`));
            }
        } else if (err) {
            // It could not start and no job was on it: the queued jobs say why.
            const waiting = this.queue;
            this.queue = [];
            for (const waitingJob of waiting) {
                this.settle(waitingJob, err);
            }
        }
        this.pump();
    }

    /** Ends the process without a job on it (idle, or too much memory); the next job starts a new one. */
    private endProcess(): void {
        const child = this.child;
        this.child = null;
        this.ready = false;
        this.clearTimers();
        if (child) {
            try { child.kill('SIGKILL'); } catch { /* already gone */ }
        }
    }

    /** Without work for idleMs it ends; the timer must not keep a program alive. */
    private armIdle(): void {
        if (this.disposed || !this.child) { return; }
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            this.endProcess();
        }, this.options.idleMs);
        this.idleTimer.unref();
    }

    private settle(job: Job, error: Error | null, result?: ProcessResult): void {
        if (job.done) { return; }
        job.done = true;
        job.signal?.removeEventListener('abort', job.onAbort);
        if (job === this.current && this.jobTimer) {
            clearTimeout(this.jobTimer);
            this.jobTimer = null;
        }
        if (error) { job.reject(error); } else { job.resolve(result!); }
    }

    private clearTimers(): void {
        if (this.jobTimer) { clearTimeout(this.jobTimer); this.jobTimer = null; }
        if (this.startTimer) { clearTimeout(this.startTimer); this.startTimer = null; }
        if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    }
}